import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getApp, internalUrl, type BoxConfig } from '@boxset/catalog';
import { client, probe, sleep, type Client } from '../http.ts';
import { readApiKey } from '../keys.ts';
import type { Paths } from '../paths.ts';
import type { Login, Secrets } from '../secrets.ts';
import { ensureQbitClient, ensureRootFolder, importArrPreset, setArrAuth, type ArrKind, type ArrPreset } from './arr.ts';
import { wireBazarr, type BazarrPreset } from './bazarr.ts';
import { wireJellyfin } from './jellyfin.ts';
import { addIndexers, ensureApplication, ensureFlareSolverrProxy, ensureTag, type IndexerPreset } from './prowlarr.ts';
import { Qbit } from './qbittorrent.ts';

export interface StepOutcome {
  status?: 'done' | 'manual';
  detail?: string;
}

export interface StepDef {
  id: string;
  app: string;
  title: string;
  deps: string[];
  /** Manual steps that should be tried again on every boot (they may succeed later). */
  recheck?: boolean;
  run(ctx: WireContext): Promise<StepOutcome | string | void>;
}

export interface WireContext {
  paths: Paths;
  config: BoxConfig;
  secrets: Secrets;
  fetch: typeof fetch;
  /** Waits until the app answers its health path. */
  waitForApp(id: string): Promise<void>;
  /** Waits until the app has written its API key to disk. */
  apiKey(id: string): Promise<string>;
}

export function createContext(
  paths: Paths,
  config: BoxConfig,
  secrets: Secrets,
  opts: { fetch?: typeof fetch; timeoutMs?: number; pollMs?: number } = {},
): WireContext {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10 * 60_000;
  const pollMs = opts.pollMs ?? 5000;
  return {
    paths,
    config,
    secrets,
    fetch: doFetch,
    async waitForApp(id) {
      const url = internalUrl(config, id) + getApp(id).healthPath;
      const until = Date.now() + timeoutMs;
      while (!(await probe(url, 5000, doFetch))) {
        if (Date.now() > until) throw new Error(`${getApp(id).name} did not start (no answer from ${url})`);
        await sleep(pollMs);
      }
    },
    async apiKey(id) {
      const until = Date.now() + timeoutMs;
      for (;;) {
        const key = readApiKey(paths, id);
        if (key) return key;
        if (Date.now() > until) throw new Error(`${getApp(id).name} has not written its API key yet`);
        await sleep(pollMs);
      }
    },
  };
}

export function loadPreset<T>(paths: Paths, config: BoxConfig, app: string): T | null {
  const file = join(paths.presetsDir, config.presets, `${app}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : null;
}

const ARR: Record<ArrKind, { version: 'v1' | 'v3'; folder: string }> = {
  sonarr: { version: 'v3', folder: 'tv' },
  radarr: { version: 'v3', folder: 'movies' },
  lidarr: { version: 'v1', folder: 'music' },
};

async function arrClient(ctx: WireContext, id: string): Promise<Client> {
  await ctx.waitForApp(id);
  const key = await ctx.apiKey(id);
  const api = getApp(id).api;
  const version = api.kind === 'arr' ? api.version : 'v3';
  return client(`${internalUrl(ctx.config, id)}/api/${version}`, { headers: { 'X-Api-Key': key } }, ctx.fetch);
}

function hostPort(url: string): { host: string; port: number } {
  const u = new URL(url);
  return { host: u.hostname, port: Number(u.port) };
}

function login(ctx: WireContext, id: string): Login {
  const l = ctx.secrets.apps[id];
  if (!l) throw new Error(`No boxset login for ${id} in secrets.json (run boxset prepare)`);
  return l;
}

/** The setup checklist for a config, in display order. */
export function buildSteps(config: BoxConfig): StepDef[] {
  const has = (id: string) => config.apps.includes(id);
  const steps: StepDef[] = [];
  const qbitStep = has('qbittorrent') ? ['qbittorrent-setup'] : [];

  if (has('qbittorrent')) {
    steps.push({
      id: 'qbittorrent-setup',
      app: 'qbittorrent',
      title: 'qBittorrent: preferences and categories',
      deps: [],
      async run(ctx) {
        await ctx.waitForApp('qbittorrent');
        const q = new Qbit(internalUrl(ctx.config, 'qbittorrent'), ctx.secrets.apps.qbittorrent, ctx.fetch);
        const preset = loadPreset<{ preferences?: Record<string, unknown> }>(ctx.paths, ctx.config, 'qbittorrent');
        if (preset?.preferences) await q.setPreferences(preset.preferences);
        const cats = new Set<string>();
        for (const id of ctx.config.apps) for (const f of getApp(id).folders ?? []) if (f.downloads) cats.add(f.downloads);
        await q.ensureCategories([...cats].map((name) => ({ name, savePath: `/data/torrents/${name}` })));
        return `Preferences applied; categories ${[...cats].join(', ') || 'none'}`;
      },
    });
  }

  for (const kind of ['sonarr', 'radarr', 'lidarr'] as const) {
    if (!has(kind)) continue;
    const name = getApp(kind).name;
    const { folder } = ARR[kind];
    steps.push(
      {
        id: `${kind}-auth`,
        app: kind,
        title: `${name}: login`,
        deps: [],
        run: async (ctx) => setArrAuth(await arrClient(ctx, kind), login(ctx, kind)),
      },
      {
        id: `${kind}-presets`,
        app: kind,
        title: `${name}: quality, formats and naming preferences`,
        deps: [],
        async run(ctx) {
          const preset = loadPreset<ArrPreset>(ctx.paths, ctx.config, kind);
          if (!preset) return `No ${ctx.config.presets} preset for ${name}`;
          return importArrPreset(await arrClient(ctx, kind), preset);
        },
      },
      {
        id: `${kind}-rootfolder`,
        app: kind,
        title: `${name}: library folder /data/media/${folder}`,
        deps: kind === 'lidarr' ? ['lidarr-presets'] : [],
        async run(ctx) {
          const preset = loadPreset<ArrPreset>(ctx.paths, ctx.config, kind);
          return ensureRootFolder(await arrClient(ctx, kind), kind, `/data/media/${folder}`, {
            qualityProfile: preset?.defaultProfile,
            metadataProfile: preset?.defaultMetadataProfile,
          });
        },
      },
    );
    if (has('qbittorrent')) {
      steps.push({
        id: `${kind}-downloadclient`,
        app: kind,
        title: `${name}: connect to qBittorrent`,
        deps: qbitStep,
        async run(ctx) {
          const c = await arrClient(ctx, kind);
          return ensureQbitClient(c, { ...hostPort(internalUrl(ctx.config, 'qbittorrent')), category: folder, login: login(ctx, 'qbittorrent') });
        },
      });
    }
  }

  if (has('prowlarr')) {
    steps.push({
      id: 'prowlarr-auth',
      app: 'prowlarr',
      title: 'Prowlarr: login',
      deps: [],
      run: async (ctx) => setArrAuth(await arrClient(ctx, 'prowlarr'), login(ctx, 'prowlarr')),
    });
    if (has('flaresolverr')) {
      steps.push({
        id: 'prowlarr-flaresolverr',
        app: 'prowlarr',
        title: 'Prowlarr: FlareSolverr proxy',
        deps: [],
        async run(ctx) {
          const c = await arrClient(ctx, 'prowlarr');
          await ctx.waitForApp('flaresolverr');
          return ensureFlareSolverrProxy(c, internalUrl(ctx.config, 'flaresolverr'), await ensureTag(c, 'flaresolverr'));
        },
      });
    }
    const linked: Array<[string, string]> = [
      ['sonarr', 'Sonarr'],
      ['radarr', 'Radarr'],
      ['lidarr', 'Lidarr'],
      ['lazylibrarian', 'LazyLibrarian'],
      ['mylar3', 'Mylar'],
    ];
    for (const [id, implementation] of linked) {
      if (!has(id)) continue;
      const optional = id === 'lazylibrarian' || id === 'mylar3';
      steps.push({
        id: `prowlarr-app-${id}`,
        app: 'prowlarr',
        title: `Prowlarr: send indexers to ${getApp(id).name}`,
        deps: optional ? [] : [`${id}-auth`],
        recheck: optional,
        async run(ctx) {
          const c = await arrClient(ctx, 'prowlarr');
          const key = optional ? readApiKey(ctx.paths, id) : await ctx.apiKey(id);
          if (!key) {
            return { status: 'manual', detail: `Turn on the API in ${getApp(id).name} (Settings), then press Retry here.` };
          }
          const opts = { prowlarrUrl: internalUrl(ctx.config, 'prowlarr'), baseUrl: internalUrl(ctx.config, id), apiKey: key };
          if (!optional) {
            await ctx.waitForApp(id);
            return ensureApplication(c, implementation, opts);
          }
          try {
            return await ensureApplication(c, implementation, opts);
          } catch (err) {
            return { status: 'manual', detail: `${getApp(id).name} did not accept the link yet (${err instanceof Error ? err.message : err}). Turn on its API, then press Retry.` };
          }
        },
      });
    }
    steps.push({
      id: 'prowlarr-indexers',
      app: 'prowlarr',
      title: 'Prowlarr: add public indexers',
      deps: has('flaresolverr') ? ['prowlarr-flaresolverr'] : [],
      async run(ctx) {
        const preset = loadPreset<{ indexers: IndexerPreset[] }>(ctx.paths, ctx.config, 'prowlarr');
        if (!preset?.indexers?.length) return 'No indexers in the preset';
        const c = await arrClient(ctx, 'prowlarr');
        const tag = has('flaresolverr') ? await ensureTag(c, 'flaresolverr') : null;
        return addIndexers(c, preset.indexers, tag);
      },
    });
  }

  if (has('bazarr')) {
    steps.push({
      id: 'bazarr-setup',
      app: 'bazarr',
      title: 'Bazarr: connect Sonarr and Radarr, English subtitles',
      deps: [has('sonarr') && 'sonarr-auth', has('radarr') && 'radarr-auth'].filter((d): d is string => Boolean(d)),
      async run(ctx) {
        await ctx.waitForApp('bazarr');
        const key = await ctx.apiKey('bazarr');
        const c = client(internalUrl(ctx.config, 'bazarr'), { headers: { 'X-API-KEY': key } }, ctx.fetch);
        const link = async (id: string) =>
          has(id) ? { ...hostPort(internalUrl(ctx.config, id)), apiKey: await ctx.apiKey(id) } : undefined;
        return wireBazarr(c, {
          preset: loadPreset<BazarrPreset>(ctx.paths, ctx.config, 'bazarr') ?? { languages: ['en'] },
          login: login(ctx, 'bazarr'),
          sonarr: await link('sonarr'),
          radarr: await link('radarr'),
        });
      },
    });
  }

  if (has('jellyfin')) {
    steps.push({
      id: 'jellyfin-setup',
      app: 'jellyfin',
      title: 'Jellyfin: first-run setup and libraries',
      deps: [],
      async run(ctx) {
        await ctx.waitForApp('jellyfin');
        const media = new Set<string>();
        for (const id of ctx.config.apps) for (const f of getApp(id).folders ?? []) if (f.media) media.add(f.media);
        return wireJellyfin(internalUrl(ctx.config, 'jellyfin'), { login: login(ctx, 'jellyfin'), mediaFolders: [...media], timezone: ctx.config.timezone }, ctx.fetch);
      },
    });
  }

  for (const step of manualSteps(config)) steps.push(step);
  return steps;
}

function manualSteps(config: BoxConfig): StepDef[] {
  const has = (id: string) => config.apps.includes(id);
  const out: StepDef[] = [];
  const manual = (app: string, title: string, detail: string) =>
    out.push({ id: `${app}-manual`, app, title, deps: [], run: async () => ({ status: 'manual', detail }) });

  const arrLines = ['sonarr', 'radarr']
    .filter(has)
    .map((id) => `${getApp(id).name}: ${internalUrl(config, id)} (API key in ${getApp(id).name} > Settings > General)`)
    .join('; ');

  if (has('plex')) {
    manual('plex', 'Plex: link to your Plex account', `${getApp('plex').manualSteps} Then add libraries for the folders under /data/media (TV: /data/media/tv, Films: /data/media/movies).`);
  }
  if (has('seerr')) {
    manual('seerr', 'Seerr: sign in and add Sonarr and Radarr', `${getApp('seerr').manualSteps} Server addresses to type in: ${arrLines}.`);
  }
  if (has('tautulli')) {
    manual('tautulli', 'Tautulli: connect to Plex', 'Open Tautulli and sign in with your Plex account. Plex server address: host.docker.internal, port 32400.');
  }
  if (has('mylar3')) {
    manual('mylar3', 'Mylar3: ComicVine key and folders', `${getApp('mylar3').manualSteps} Comics folder: /data/media/comics. Download client: qBittorrent at ${internalUrl(config, 'qbittorrent')}, category comics.`);
  }
  if (has('lazylibrarian')) {
    manual('lazylibrarian', 'LazyLibrarian: folders and download client', `In LazyLibrarian settings set the eBook folder to /data/media/books, audiobooks to /data/media/audiobooks, add qBittorrent at ${internalUrl(config, 'qbittorrent')} (category books) and turn on the API.`);
  }
  if (has('tdarr')) manual('tdarr', 'Tdarr: add a library and a flow', getApp('tdarr').manualSteps ?? '');
  return out;
}
