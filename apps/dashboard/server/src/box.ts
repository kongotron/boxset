import { existsSync } from 'node:fs';
import { GLUETUN, generateCompose, getApp, resolveConfig, validateConfig, type BoxConfig } from '@boxset/catalog';
import { Auth } from './auth.ts';
import { Compose, Docker } from './docker.ts';
import { EventStore } from './events.ts';
import { writeFileAtomic } from './fsx.ts';
import { Monitor } from './monitor.ts';
import { Alerts } from './notify.ts';
import type { Paths } from './paths.ts';
import { prepareFolders, readConfig, saveConfig } from './prepare.ts';
import { readSecrets } from './secrets.ts';
import { StateStore } from './state.ts';
import { readEnvFile, rewriteVpnEnv, validateVpnUpdate, writeVpnEnv, type VpnUpdate } from './vpn.ts';
import { Wiring } from './wiring/runner.ts';
import { createContext } from './wiring/steps.ts';

export const VERSION = process.env.BOXSET_VERSION ?? process.env.BOXSET_BUILD_VERSION ?? 'dev';

/** Everything the API and background jobs share. */
export class Box {
  readonly paths: Paths;
  readonly state: StateStore;
  readonly events: EventStore;
  readonly alerts: Alerts;
  readonly docker: Docker;
  readonly compose: Compose;
  readonly auth: Auth;
  readonly wiring: Wiring;
  readonly monitor: Monitor;
  readonly log: (msg: string) => void;

  constructor(paths: Paths, opts: { docker?: Docker; compose?: Compose; log?: (msg: string) => void } = {}) {
    this.paths = paths;
    this.log = opts.log ?? ((m) => console.log(m));
    this.state = new StateStore(paths.state);
    this.events = new EventStore(paths.eventsDb);
    this.alerts = new Alerts({ events: this.events, settings: () => this.state.data.notifications });
    this.docker = opts.docker ?? new Docker();
    this.compose = opts.compose ?? new Compose(paths);
    this.auth = new Auth(paths.auth);
    this.wiring = new Wiring({
      state: this.state,
      config: () => this.config(),
      context: (config) => createContext(paths, config, readSecrets(paths.secrets)),
      onFinished: (s) => this.setupPassFinished(s),
    });
    this.monitor = new Monitor({
      paths,
      docker: this.docker,
      compose: this.compose,
      state: this.state,
      alerts: this.alerts,
      config: () => this.config(),
      gluetunKey: () => readEnvFile(paths.env).get('GLUETUN_API_KEY') || undefined,
      log: this.log,
    });
  }

  config(): BoxConfig {
    return resolveConfig(readConfig(this.paths));
  }

  /** Every compose service but the dashboard itself, which must not recreate itself mid-request. */
  services(config: BoxConfig): string[] {
    return [...(config.vpn.enabled ? [GLUETUN.id] : []), ...config.apps];
  }

  private setupPassFinished(s: { done: number; failed: number; manual: number }): void {
    const steps = this.wiring.list();
    if (steps.some((x) => x.status === 'running' || (x.status === 'pending' && !x.detail?.startsWith('Waiting for')))) return;
    if (this.state.data.setupFinishedAt) {
      if (s.failed) this.log(`setup: ${s.failed} step(s) failed`);
      return;
    }
    this.state.data.setupFinishedAt = new Date().toISOString();
    this.state.save();
    void this.alerts.event({
      severity: s.failed ? 'warning' : 'info',
      app: null,
      title: s.failed ? `Setup finished with ${s.failed} step(s) to retry` : 'Setup finished: your apps are connected',
      detail: s.manual ? `${s.manual} step(s) need you; see the Setup page.` : undefined,
    });
  }

  /** PUT /api/apps: new app list -> boxset.json, compose.yaml, folders, compose up, wiring. */
  async setApps(wanted: string[]): Promise<{ ok: boolean; added: string[]; removed: string[]; message?: string; errors?: string[] }> {
    const current = this.config();
    const next = resolveConfig({ ...current, apps: wanted });
    const added = next.apps.filter((id) => !current.apps.includes(id));
    const removed = current.apps.filter((id) => !next.apps.includes(id));
    if (next.vpn.enabled) {
      for (const id of added) if (getApp(id).vpnDefault && !next.vpn.routedApps.includes(id)) next.vpn.routedApps.push(id);
    }
    const final = resolveConfig(next);
    const errors = validateConfig(final);
    if (errors.length) return { ok: false, added: [], removed: [], errors, message: errors.join(' ') };

    saveConfig(this.paths, final);
    writeFileAtomic(this.paths.compose, generateCompose(final));
    prepareFolders(this.paths, final);
    for (const id of removed) this.state.data.stopped = this.state.data.stopped.filter((s) => s !== id);
    this.state.save();

    const r = await this.compose.run(['up', '-d', '--remove-orphans', ...this.services(final)]);
    await this.alerts.event({
      severity: r.ok ? 'info' : 'error',
      app: null,
      title: r.ok ? describeChange(added, removed) : 'Changing apps failed',
      ...(r.ok ? {} : { detail: r.output.slice(-1500) }),
    });
    this.wiring.reload();
    void this.monitor.run().catch(() => {});
    return { ok: r.ok, added, removed, ...(r.ok ? {} : { message: lastLines(r.output) }) };
  }

  /** start / stop / restart / update one app (or gluetun). */
  async appAction(id: string, action: string): Promise<{ ok: boolean; message: string }> {
    const config = this.config();
    if (!this.services(config).includes(id)) return { ok: false, message: `${id} is not installed` };
    const name = id === GLUETUN.id ? GLUETUN.name : getApp(id).name;
    const stopped = new Set(this.state.data.stopped);
    let result: { ok: boolean; message: string };

    if (action === 'update') {
      const pull = await this.compose.run(['pull', id]);
      if (!pull.ok) return { ok: false, message: lastLines(pull.output) };
      const up = await this.compose.run(['up', '-d', id]);
      result = up.ok ? { ok: true, message: `${name} is up to date` } : { ok: false, message: lastLines(up.output) };
      if (up.ok) stopped.delete(id);
    } else if (action === 'start' || action === 'stop' || action === 'restart') {
      const c = (await this.docker.containers()).get(id);
      if (!c && action !== 'stop') {
        const up = await this.compose.run(['up', '-d', id]);
        result = up.ok ? { ok: true, message: `${name} created and started` } : { ok: false, message: lastLines(up.output) };
      } else if (!c) {
        result = { ok: true, message: `${name} is not running` };
      } else {
        try {
          await this.docker.action(c.Id, action);
          result = { ok: true, message: `${name} ${action === 'stop' ? 'stopped' : action === 'start' ? 'started' : 'restarted'}` };
        } catch (err) {
          result = { ok: false, message: err instanceof Error ? err.message : String(err) };
        }
      }
      if (result.ok) action === 'stop' ? stopped.add(id) : stopped.delete(id);
    } else {
      return { ok: false, message: `Unknown action ${action}` };
    }

    this.state.data.stopped = [...stopped];
    this.state.save();
    this.events.add({ severity: result.ok ? 'info' : 'error', app: id, title: `${name}: ${action}${result.ok ? '' : ' failed'}`, detail: result.ok ? undefined : result.message });
    void this.monitor.run().catch(() => {});
    return result;
  }

  /** PUT /api/vpn: rewrite vpn.env and boxset.json, then recreate gluetun and what it carries. */
  async setVpn(u: VpnUpdate): Promise<{ ok: boolean; errors?: string[]; message?: string }> {
    const errors = validateVpnUpdate(u);
    if (errors.length) return { ok: false, errors, message: errors.join(' ') };
    const current = this.config();
    const wasEnabled = current.vpn.enabled;
    const routedApps = wasEnabled ? current.vpn.routedApps : current.apps.filter((id) => getApp(id).vpnDefault);
    const next = resolveConfig({ ...current, vpn: { ...current.vpn, enabled: true, provider: u.provider, type: u.type, countries: u.countries ?? '', routedApps } });
    const cfgErrors = validateConfig(next);
    if (cfgErrors.length) return { ok: false, errors: cfgErrors, message: cfgErrors.join(' ') };

    writeVpnEnv(this.paths.vpnEnv, rewriteVpnEnv(readEnvFile(this.paths.vpnEnv), { ...u, countries: u.countries ?? '', values: u.values ?? {} }));
    saveConfig(this.paths, next);
    writeFileAtomic(this.paths.compose, generateCompose(next));

    // gluetun first; routed apps follow once it is up (the watchdog would also catch them).
    const args = wasEnabled ? ['up', '-d', '--force-recreate', GLUETUN.id] : ['up', '-d', '--remove-orphans', ...this.services(next)];
    const r = await this.compose.run(args);
    if (r.ok && wasEnabled && next.vpn.routedApps.length) {
      void this.recreateRouted(next)
        .then(() => this.wiring.retryFailed())
        .catch((err) => this.log(`vpn: ${err}`));
    } else if (r.ok) {
      this.wiring.reload();
    }
    await this.alerts.event({
      severity: r.ok ? 'info' : 'error',
      app: GLUETUN.id,
      title: r.ok ? `VPN settings changed (${u.provider}, ${u.type})` : 'Applying VPN settings failed',
      ...(r.ok ? {} : { detail: r.output.slice(-1500) }),
    });
    return r.ok ? { ok: true } : { ok: false, message: lastLines(r.output) };
  }

  private async recreateRouted(config: BoxConfig): Promise<void> {
    const until = Date.now() + 3 * 60_000;
    while (Date.now() < until) {
      const g = (await this.docker.containers()).get(GLUETUN.id);
      const info = g ? await this.docker.inspect(g.Id).catch(() => null) : null;
      if (info?.State.Running && (!info.State.Health || info.State.Health.Status === 'healthy')) break;
      await new Promise((r) => setTimeout(r, 3000));
    }
    const routed = config.vpn.routedApps.filter((id) => !this.state.data.stopped.includes(id));
    if (routed.length) await this.compose.run(['up', '-d', '--force-recreate', '--no-deps', ...routed]);
    void this.monitor.run().catch(() => {});
  }

  hasUi(): boolean {
    return existsSync(this.paths.uiDir);
  }
}

function describeChange(added: string[], removed: string[]): string {
  const names = (ids: string[]) => ids.map((id) => getApp(id).name).join(', ');
  const parts: string[] = [];
  if (added.length) parts.push(`added ${names(added)}`);
  if (removed.length) parts.push(`removed ${names(removed)}`);
  return parts.length ? `Apps ${parts.join('; ')}` : 'Apps re-applied';
}

function lastLines(output: string, n = 8): string {
  return output.split('\n').slice(-n).join('\n');
}
