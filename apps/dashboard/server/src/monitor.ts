import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { GLUETUN, getApp, internalUrl, type BoxConfig } from '@boxset/catalog';
import type { Compose, ContainerInspect, ContainerSummary, Docker } from './docker.ts';
import { client, probe, sleep } from './http.ts';
import { readApiKey } from './keys.ts';
import type { Alerts, Problem } from './notify.ts';
import type { Paths } from './paths.ts';
import type { StateStore } from './state.ts';
import type { AppStatus, Disk, VpnStatus } from './types.ts';
import { gluetunStatus } from './vpn.ts';
import { Qbit } from './wiring/qbittorrent.ts';

export type AppSnapshot = Omit<AppStatus, 'url'> & { port: number; path: string };

export interface Snapshot {
  apps: AppSnapshot[];
  disk: Disk[];
  vpn: VpnStatus | null;
  checkedAt: string | null;
}

export interface MonitorDeps {
  paths: Paths;
  docker: Docker;
  compose: Compose;
  state: StateStore;
  alerts: Alerts;
  config: () => BoxConfig;
  gluetunKey: () => string | undefined;
  log?: (msg: string) => void;
}

const VERSION_TTL = 10 * 60_000;
const BREAKDOWN_TTL = 60 * 60_000;

export class Monitor {
  private readonly d: MonitorDeps;
  snapshot: Snapshot = { apps: [], disk: [], vpn: null, checkedAt: null };
  private versions = new Map<string, { at: number; version: string | null }>();
  private breakdown: { at: number; data: Disk['breakdown'] } | null = null;
  private breakdownRunning = false;
  private timer: NodeJS.Timeout | null = null;
  private cycle: Promise<void> | null = null;
  private watchdogBusy = false;

  constructor(deps: MonitorDeps) {
    this.d = deps;
  }

  start(intervalMs = 60_000): void {
    const tick = () => {
      this.run().catch((err) => this.d.log?.(`monitor: ${err instanceof Error ? err.message : err}`));
    };
    tick();
    this.timer = setInterval(tick, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass; concurrent callers share it. */
  run(): Promise<void> {
    if (!this.cycle) this.cycle = this.pass().finally(() => (this.cycle = null));
    return this.cycle;
  }

  private async pass(): Promise<void> {
    const config = this.d.config();
    const problems: Problem[] = [];
    const containers = await this.d.docker.containers().catch((err) => {
      problems.push({ key: 'docker', severity: 'error', app: null, title: 'Cannot talk to Docker', detail: String(err?.message ?? err), confirm: 2 });
      return new Map<string, ContainerSummary>();
    });

    const ids = [...(config.vpn.enabled ? [GLUETUN.id] : []), ...config.apps];
    const apps = await Promise.all(ids.map((id) => this.appStatus(config, id, containers.get(id), problems)));

    const vpn = config.vpn.enabled ? await gluetunStatus(config, this.d.gluetunKey()) : null;
    if (vpn && !vpn.connected && containers.has(GLUETUN.id)) {
      problems.push({ key: 'vpn', severity: 'error', app: GLUETUN.id, title: 'VPN is not connected', detail: 'Downloads are paused until it reconnects. Check the VPN page.', confirm: 3 });
    }

    const disk = await this.disks();
    const limit = this.d.state.data.notifications.rules.diskPercent;
    for (const dk of disk) {
      if (dk.percent >= limit) {
        problems.push({
          key: `disk:${dk.path}`,
          severity: dk.percent >= Math.max(97, limit) ? 'error' : 'warning',
          app: null,
          title: `${dk.label} disk is ${dk.percent}% full`,
          detail: `${formatBytes(dk.freeBytes)} free on ${dk.path}`,
        });
      }
    }

    if (config.apps.includes('qbittorrent') && containers.get('qbittorrent')?.State === 'running') {
      await this.torrentProblems(config, problems);
    }

    this.snapshot = { apps, disk, vpn, checkedAt: new Date().toISOString() };
    await this.d.alerts.reconcile(problems);
    if (config.vpn.enabled) await this.watchdog(config, containers);
  }

  private async appStatus(config: BoxConfig, id: string, c: ContainerSummary | undefined, problems: Problem[]): Promise<AppSnapshot> {
    const isGluetun = id === GLUETUN.id;
    const def = isGluetun ? null : getApp(id);
    const name = def?.name ?? GLUETUN.name;
    const viaVpn = !isGluetun && config.vpn.enabled && config.vpn.routedApps.includes(id);
    const snap: AppSnapshot = {
      id,
      name,
      category: def?.category ?? 'system',
      port: def?.port ?? GLUETUN.controlPort,
      path: id === 'plex' ? '/web' : '/',
      state: 'missing',
      healthy: null,
      version: null,
      viaVpn,
      cpuPercent: null,
      memMB: null,
      uptimeSeconds: null,
      warnings: [],
      ...(def?.manualSteps ? { manualSteps: def.manualSteps } : {}),
    };
    const userStopped = this.d.state.data.stopped.includes(id);
    if (!c) {
      problems.push({ key: `container:${id}`, severity: 'error', app: id, title: `${name} is not installed`, detail: 'Its container is missing; use Update on the Apps page to recreate it.', confirm: 3 });
      return snap;
    }
    let info: ContainerInspect | null = null;
    try {
      info = await this.d.docker.inspect(c.Id);
    } catch {
      // gone between list and inspect
    }
    const st = info?.State;
    if (st?.Restarting || c.State === 'restarting') snap.state = 'restarting';
    else if (st?.Running || c.State === 'running') snap.state = st?.Health?.Status === 'unhealthy' ? 'unhealthy' : 'running';
    else snap.state = 'stopped';

    if (snap.state === 'stopped' && !userStopped) {
      problems.push({ key: `container:${id}`, severity: 'error', app: id, title: `${name} has stopped`, confirm: 2 });
    } else if (snap.state === 'restarting') {
      problems.push({ key: `container:${id}`, severity: 'error', app: id, title: `${name} keeps restarting`, confirm: 2 });
    }
    if (snap.state !== 'running' && snap.state !== 'unhealthy') return snap;

    if (st?.StartedAt) snap.uptimeSeconds = Math.max(0, Math.round((Date.now() - Date.parse(st.StartedAt)) / 1000));
    const [stats] = await Promise.all([
      this.d.docker.stats(c.Id).catch(() => null),
      this.probeApp(config, id, snap, st?.Health?.Status),
    ]);
    if (stats) Object.assign(snap, stats);
    if (snap.healthy === false) {
      problems.push({ key: `health:${id}`, severity: 'error', app: id, title: `${name} is not responding`, confirm: 3 });
    }
    return snap;
  }

  private async probeApp(config: BoxConfig, id: string, snap: AppSnapshot, dockerHealth?: string): Promise<void> {
    if (id === GLUETUN.id) {
      snap.healthy = dockerHealth ? dockerHealth === 'healthy' : null;
      return;
    }
    const app = getApp(id);
    const base = internalUrl(config, id);
    snap.healthy = await probe(base + app.healthPath);
    if (!snap.healthy) return;

    const cached = this.versions.get(id);
    const wantVersion = !cached || Date.now() - cached.at > VERSION_TTL;
    try {
      if (app.api.kind === 'arr') {
        const key = readApiKey(this.d.paths, id);
        if (!key) return;
        const c = client(`${base}/api/${app.api.version}`, { headers: { 'X-Api-Key': key }, timeoutMs: 10000 });
        if (wantVersion) this.versions.set(id, { at: Date.now(), version: (await c.get<{ version?: string }>('/system/status')).version ?? null });
        const health = await c.get<Array<{ type: string; message: string; source?: string }>>('/health');
        snap.warnings = health.map((h) => h.message);
      } else if (id === 'bazarr') {
        const key = readApiKey(this.d.paths, id);
        if (!key) return;
        const c = client(base, { headers: { 'X-API-KEY': key }, timeoutMs: 10000 });
        if (wantVersion) this.versions.set(id, { at: Date.now(), version: (await c.get<{ data?: { bazarr_version?: string } }>('/api/system/status')).data?.bazarr_version ?? null });
        const health = await c.get<{ data?: Array<{ object?: string; issue?: string }> }>('/api/system/health');
        snap.warnings = (health.data ?? []).map((h) => [h.object, h.issue].filter(Boolean).join(': '));
      } else if (wantVersion) {
        let version: string | null = null;
        if (id === 'qbittorrent') version = (await new Qbit(base).version()).trim() || null;
        else if (id === 'jellyfin') version = (await client(base).get<{ Version?: string }>('/System/Info/Public')).Version ?? null;
        else if (id === 'seerr') version = (await client(base).get<{ version?: string }>('/api/v1/status')).version ?? null;
        this.versions.set(id, { at: Date.now(), version });
      }
    } catch {
      // version and warnings are extras; the health probe already said it is up
    } finally {
      snap.version = this.versions.get(id)?.version ?? null;
    }
  }

  private async torrentProblems(config: BoxConfig, problems: Problem[]): Promise<void> {
    try {
      const torrents = await new Qbit(internalUrl(config, 'qbittorrent')).torrents();
      const errored = torrents.filter((t) => t.state === 'error' || t.state === 'missingFiles');
      const stalled = torrents.filter((t) => t.state === 'stalledDL');
      if (errored.length) {
        problems.push({ key: 'qbit:errored', severity: 'warning', app: 'qbittorrent', title: `${errored.length} torrent${errored.length > 1 ? 's have' : ' has'} errors`, detail: errored.slice(0, 5).map((t) => t.name).join('\n'), confirm: 2 });
      }
      if (stalled.length) {
        // Only worth a message when it lasts: half an hour of passes in a row.
        problems.push({ key: 'qbit:stalled', severity: 'warning', app: 'qbittorrent', title: `${stalled.length} download${stalled.length > 1 ? 's are' : ' is'} stalled`, detail: stalled.slice(0, 5).map((t) => t.name).join('\n'), confirm: 30 });
      }
    } catch {
      // health problems already cover an unreachable qBittorrent
    }
  }

  async disks(): Promise<Disk[]> {
    const out: Disk[] = [];
    const seen = new Set<string>();
    for (const [path, label] of [[this.d.paths.dataDir, 'Media'], [this.d.paths.installDir, 'System']] as const) {
      try {
        const s = await statfs(path);
        const totalBytes = s.blocks * s.bsize;
        const freeBytes = s.bavail * s.bsize;
        const usedBytes = totalBytes - s.bfree * s.bsize;
        const sig = `${s.blocks}:${s.bfree}:${s.type}`;
        if (label === 'System' && seen.has(sig)) continue; // same filesystem as the media folder
        seen.add(sig);
        const d: Disk = { path, label, totalBytes, usedBytes, freeBytes, percent: totalBytes ? Math.round(((totalBytes - freeBytes) / totalBytes) * 100) : 0 };
        if (label === 'Media') {
          this.refreshBreakdown();
          if (this.breakdown?.data) d.breakdown = this.breakdown.data;
        }
        out.push(d);
      } catch {
        // path not mounted (dev)
      }
    }
    return out;
  }

  /** du of each media/* folder and torrents, hourly in the background. Hardlinks count once. */
  private refreshBreakdown(): void {
    if (this.breakdownRunning || (this.breakdown && Date.now() - this.breakdown.at < BREAKDOWN_TTL)) return;
    const root = this.d.paths.dataDir;
    const media = existsSync(join(root, 'media')) ? readdirSync(join(root, 'media')).map((n) => `media/${n}`) : [];
    const targets = [...media, ...(existsSync(join(root, 'torrents')) ? ['torrents'] : [])];
    if (!targets.length) return;
    this.breakdownRunning = true;
    execFile('du', ['-s', '-B1', ...targets], { cwd: root, timeout: 30 * 60_000, maxBuffer: 1 << 20 }, (_err, stdout) => {
      this.breakdownRunning = false;
      const data = String(stdout ?? '')
        .split('\n')
        .map((l) => l.match(/^(\d+)\s+(.+)$/))
        .filter((m): m is RegExpMatchArray => Boolean(m))
        .map((m) => ({ name: m[2], bytes: Number(m[1]) }));
      this.breakdown = { at: Date.now(), data: data.length ? data : this.breakdown?.data };
    });
  }

  /**
   * Containers sharing gluetun's network lose it when gluetun restarts or is recreated.
   * Recreate them when gluetun's id or start time changes, or when one still points at an
   * old gluetun container.
   */
  private async watchdog(config: BoxConfig, containers: Map<string, ContainerSummary>): Promise<void> {
    if (this.watchdogBusy) return;
    const g = containers.get(GLUETUN.id);
    if (!g || g.State !== 'running') return;
    const info = await this.d.docker.inspect(g.Id).catch(() => null);
    if (!info) return;
    const wd = this.d.state.data.watchdog;
    const changed = Boolean(wd.gluetunId) && (wd.gluetunId !== info.Id || wd.gluetunStartedAt !== info.State.StartedAt);

    const routed = config.vpn.routedApps.filter((id) => containers.has(id));
    const stale: string[] = [];
    for (const id of routed) {
      const c = await this.d.docker.inspect(containers.get(id)!.Id).catch(() => null);
      const mode = c?.HostConfig?.NetworkMode ?? '';
      if (mode.startsWith('container:') && mode.slice('container:'.length) !== info.Id) stale.push(id);
    }
    const targets = changed ? routed : stale;
    if (!targets.length) {
      if (!changed) this.rememberGluetun(info);
      return;
    }
    if (info.State.Health && info.State.Health.Status !== 'healthy') return; // wait for it to come up

    this.watchdogBusy = true;
    try {
      const targetsRunning = targets.filter((id) => !this.d.state.data.stopped.includes(id));
      if (targetsRunning.length) {
        this.d.log?.(`watchdog: gluetun changed, recreating ${targetsRunning.join(', ')}`);
        const r = await this.d.compose.run(['up', '-d', '--force-recreate', '--no-deps', ...targetsRunning]);
        await this.d.alerts.event({
          severity: r.ok ? 'info' : 'error',
          app: GLUETUN.id,
          title: r.ok ? `VPN restarted; reconnected ${targetsRunning.map((id) => getApp(id).name).join(', ')}` : 'VPN restarted but reconnecting apps failed',
          ...(r.ok ? {} : { detail: r.output.slice(-1000) }),
        });
        if (!r.ok) return;
        await sleep(1000);
      }
      this.rememberGluetun(info);
    } finally {
      this.watchdogBusy = false;
    }
  }

  private rememberGluetun(info: ContainerInspect): void {
    const wd = this.d.state.data.watchdog;
    if (wd.gluetunId === info.Id && wd.gluetunStartedAt === info.State.StartedAt) return;
    this.d.state.data.watchdog = { gluetunId: info.Id, gluetunStartedAt: info.State.StartedAt };
    this.d.state.save();
  }
}

export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}
