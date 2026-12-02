import { serve } from '@hono/node-server';
import { mkdirSync } from 'node:fs';
import { createApi } from './api.ts';
import { Box, VERSION } from './box.ts';
import { getPaths } from './paths.ts';
import { prepare } from './prepare.ts';

const USAGE = `boxset ${VERSION}

  boxset prepare   write compose.yaml, folders and first-start app config (run by the installer)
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
          ['sonarr', 'radarr', 'lidarr', 'prowlarr']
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
