import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Paths {
  installDir: string;
  /** /data inside the dashboard container (the user's media folder). */
  dataDir: string;
  presetsDir: string;
  uiDir: string;
  boxsetJson: string;
  compose: string;
  env: string;
  vpnEnv: string;
  dashboardDir: string;
  auth: string;
  secrets: string;
  state: string;
  eventsDb: string;
}

const here = dirname(fileURLToPath(import.meta.url));

/** First existing candidate, else the first one. Works from dist/ in the image and src/ in dev. */
function locate(candidates: string[]): string {
  return candidates.find((c) => existsSync(c)) ?? candidates[0];
}

export function getPaths(env: NodeJS.ProcessEnv = process.env): Paths {
  const installDir = (env.BOXSET_DIR ?? '/opt/boxset').replace(/\/+$/, '');
  const dashboardDir = join(installDir, 'config', 'dashboard');
  return {
    installDir,
    dataDir: env.BOXSET_DATA ?? '/data',
    presetsDir:
      env.BOXSET_PRESETS ??
      locate(['/app/presets', resolve(here, '../presets'), resolve(here, '../../../../presets'), resolve(here, '../../../presets')]),
    uiDir: env.BOXSET_UI ?? locate(['/app/ui', resolve(here, '../ui/dist'), resolve(here, '../../ui/dist')]),
    boxsetJson: join(installDir, 'boxset.json'),
    compose: join(installDir, 'compose.yaml'),
    env: join(installDir, '.env'),
    vpnEnv: join(installDir, 'vpn.env'),
    dashboardDir,
    auth: join(dashboardDir, 'auth.json'),
    secrets: join(dashboardDir, 'secrets.json'),
    state: join(dashboardDir, 'state.json'),
    eventsDb: join(dashboardDir, 'events.db'),
  };
}

export function appConfigDir(paths: Paths, id: string): string {
  return join(paths.installDir, 'config', id);
}
