import { describe, expect, it } from 'vitest';
import { StateStore } from '../src/state.ts';
import { Wiring } from '../src/wiring/runner.ts';
import { buildSteps, preferenceSteps, type StepDef, type WireContext } from '../src/wiring/steps.ts';
import { tempInstall } from './helpers.ts';

function wiring(steps: StepDef[]) {
  const { paths, config } = tempInstall();
  const state = new StateStore(paths.state);
  const w = new Wiring({ state, config: () => config, context: () => ({}) as WireContext, steps: () => steps });
  return { w, state, paths };
}

describe('wiring runner', () => {
  it('runs in dependency order, keeps going past failures, and retries', async () => {
    const order: string[] = [];
    let flaky = true;
    const step = (id: string, app: string, deps: string[], run?: () => Promise<string>): StepDef => ({
      id,
      app,
      title: id,
      deps,
      run: run ?? (async () => (order.push(id), 'ok')),
    });
    const { w, state } = wiring([
      step('b', 'x', ['a']),
      step('a', 'x', []),
      step('f', 'y', [], async () => {
        order.push('f');
        if (flaky) throw new Error('not up');
        return 'fine';
      }),
      step('needs-f', 'z', ['f']),
      step('free', 'z', []),
      { id: 'm', app: 'm', title: 'm', deps: [], run: async () => ({ status: 'manual', detail: 'do it yourself' }) },
    ]);
    await w.kick();
    expect(order.indexOf('a')).toBeLessThan(order.indexOf('b'));
    const status = Object.fromEntries(w.list().map((s) => [s.id, s.status]));
    expect(status).toEqual({ b: 'done', a: 'done', f: 'failed', 'needs-f': 'pending', free: 'done', m: 'manual' });
    expect(w.list().find((s) => s.id === 'f')!.detail).toBe('not up');
    expect(w.list().find((s) => s.id === 'needs-f')!.detail).toMatch(/Waiting for: f/);
    expect(w.summary()).toEqual({ done: 4, total: 6, failed: 1 });

    flaky = false;
    w.retry('f');
    await w.kick();
    expect(state.data.wiring.f.status).toBe('done');
    expect(state.data.wiring['needs-f'].status).toBe('done');

    // Persisted: a new runner over the same state does not redo finished work.
    const again = new StateStore(state.file);
    expect(again.data.wiring.a.status).toBe('done');
  });

  it('puts interrupted steps back to pending on resume', async () => {
    const ran: string[] = [];
    const { w, state } = wiring([{ id: 's', app: 'a', title: 's', deps: [], run: async () => (ran.push('s'), 'ok') }]);
    state.setStep('s', 'running');
    w.resume();
    await w.kick();
    expect(ran).toEqual(['s']);
    expect(state.data.wiring.s.status).toBe('done');
  });

  it('builds a checklist for the default apps', () => {
    const { config } = tempInstall();
    const ids = buildSteps(config).map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(['qbittorrent-setup', 'sonarr-auth', 'sonarr-rootfolder', 'sonarr-downloadclient', 'radarr-downloadclient', 'prowlarr-flaresolverr', 'prowlarr-app-sonarr', 'bazarr-setup']));
    // Our preferences are a separate, optional pass.
    for (const p of ['sonarr-presets', 'prowlarr-indexers', 'qbittorrent-preferences', 'bazarr-preferences']) expect(ids).not.toContain(p);
    expect(preferenceSteps(config).map((s) => s.id)).toEqual(['sonarr-presets', 'radarr-presets', 'qbittorrent-preferences', 'prowlarr-indexers', 'bazarr-preferences']);
    expect(ids).not.toContain('lidarr-auth');
    const all = buildSteps({ ...config, apps: [...config.apps.filter((a) => a !== 'plex'), 'jellyfin', 'lidarr', 'mylar3', 'lazylibrarian', 'seerr'] });
    const known = new Set(all.map((s) => s.id));
    for (const s of all) for (const d of s.deps) expect(known.has(d), `${s.id} -> ${d}`).toBe(true);
    expect(known.has('jellyfin-setup') && known.has('prowlarr-app-mylar3') && known.has('seerr-manual')).toBe(true);
  });
});
