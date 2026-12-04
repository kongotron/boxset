import { serve } from '@hono/node-server';
import { mkdirSync } from 'node:fs';
import { createApi } from './api.ts';
import { Box, VERSION } from './box.ts';
import { getPaths } from './paths.ts';
import { prepare, readConfig } from './prepare.ts';
import { readSecrets } from './secrets.ts';
import { writeJoviSettings } from './jovi.ts';
import { StateStore } from './state.ts';
import { Wiring } from './wiring/runner.ts';
import { buildSteps, createContext, preferenceSteps, type StepDef } from './wiring/steps.ts';

const USAGE = `boxset ${VERSION}

  boxset prepare   write compose.yaml, folders and first-start app config (run by the installer)
  boxset wire [--preferences]
                   connect the apps to each other, or (--preferences) apply the preferences in
                   BOXSET_PRESETS. One line per step on stdout: STEP<tab>status<tab>app<tab>title<tab>detail.
                   BOXSET_NOT_STARTED=id,id lists apps that were not started (their steps fail fast).
  boxset serve     run the dashboard (default)

Environment: BOXSET_DIR (install folder), BOXSET_PUID/BOXSET_PGID, BOXSET_PASSWORD (prepare),
PORT (serve, default 8484), BOXSET_NO_MONITOR=1 / BOXSET_NO_WIRING=1 (serve, for development).`;

async function main(argv: string[]): Promise<number> {
  const cmd = argv[0] ?? 'serve';
  const paths = getPaths();

  if (cmd === 'prepare') {
    const int = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : undefined);
    try {
      const r = prepare(paths, {
        puid: int(process.env.BOXSET_PUID),
        pgid: int(process.env.BOXSET_PGID),
        password: process.env.BOXSET_PASSWORD || process.env.ADMIN_PASSWORD || undefined,
        apiKeys: Object.fromEntries(
          ['sonarr', 'radarr', 'lidarr', 'prowlarr', 'lazylibrarian', 'mylar3']
            .map((id) => [id, process.env[`${id.toUpperCase()}_API_KEY`] ?? ''])
            .filter(([, k]) => /^[0-9a-f]{32}$/.test(k)),
        ),
        log: (m) => console.log(`  ${m}`),
      });
      console.log(`  prepared ${r.config.apps.length} apps in ${paths.installDir}`);
      return 0;
    } catch (err) {
      console.error(`prepare failed: ${err instanceof Error ? err.message : err}`);
      return 1;
    }
  }

  if (cmd === 'wire') {
    const prefs = argv.includes('--preferences');
    const config = readConfig(paths);
    const notStarted = new Set((process.env.BOXSET_NOT_STARTED ?? '').split(',').filter(Boolean));
    const state = new StateStore(paths.state);
    const steps = (c: typeof config): StepDef[] =>
      (prefs ? preferenceSteps(c) : buildSteps(c, { plexSignedIn: !!process.env.PLEX_TOKEN, tmdbKey: process.env.TMDB_API_KEY || undefined, comicvineKey: !!process.env.COMICVINE_API_KEY })).map((d) =>
        notStarted.has(d.app)
          ? { ...d, run: async () => { throw new Error('not started yet (fill in the VPN details and run the installer again)'); } }
          : d,
      );
    const line = (status: string, d: StepDef, detail = '') =>
      console.log(['STEP', status, d.app, d.title, detail.replace(/\s+/g, ' ')].join('\t'));
    const wiring = new Wiring({
      state,
      steps,
      config: () => config,
      context: (c) => createContext(paths, c, readSecrets(paths.secrets), { timeoutMs: 5 * 60_000, plexToken: process.env.PLEX_TOKEN || undefined }),
      onStep: (d, status, detail) => line(status, d, detail),
    });
    // Every step is an idempotent "make sure": run them all again each time.
    for (const s of wiring.list()) state.setStep(s.id, 'pending');
    await wiring.kick();
    // Steps never reached because something they need failed.
    for (const s of wiring.list()) if (s.status === 'pending') line('blocked', { app: s.app, title: s.title } as StepDef, s.detail ?? '');
    const failed = wiring.list().filter((s) => s.status === 'failed').length;
    // Hand jovi every app's address and key (it imports this file on start).
    const file = writeJoviSettings(paths, config, readSecrets(paths.secrets), {
      lanIp: process.env.BOXSET_LAN_IP || undefined,
      plexToken: process.env.PLEX_TOKEN || undefined,
      tdarrKey: process.env.TDARR_API_KEY || undefined,
    });
    if (file) console.log(['STEP', 'done', 'jovi', 'jovi: app addresses and keys', file].join('\t'));
    return failed ? 2 : 0;
  }

  if (cmd === 'serve') {
    mkdirSync(paths.dashboardDir, { recursive: true });
    const box = new Box(paths);
    const generated = box.auth.ensurePassword();
    if (generated) console.log(`No dashboard password was set. Generated one: ${generated}`);
    const port = Number(process.env.PORT ?? 8484);
    const server = serve({ fetch: createApi(box).fetch, port, hostname: '0.0.0.0' }, (info) => {
      console.log(`boxset dashboard ${VERSION} on :${info.port} (install dir ${paths.installDir})`);
    });
    // Updates pull images inside the request; Node's default 5 minute limit is too short.
    (server as unknown as { requestTimeout: number }).requestTimeout = 0;

    if (process.env.BOXSET_NO_MONITOR !== '1') box.monitor.start();
    if (process.env.BOXSET_NO_WIRING !== '1') {
      box.wiring.resume();
      // Apps behind the VPN only start once it connects; keep trying failed steps.
      setInterval(() => box.wiring.retryFailed(), 15 * 60_000).unref();
    }

    const stop = () => {
      box.monitor.stop();
      server.close();
      box.events.close();
      process.exit(0);
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    return new Promise<number>(() => {});
  }

  console.log(USAGE);
  return cmd === 'help' || cmd === '--help' || cmd === '-h' ? 0 : 1;
}

main(process.argv.slice(2)).then((code) => process.exit(code));
