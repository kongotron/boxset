import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getApp, internalUrl, type BoxConfig } from '@boxset/catalog';
import { client, probe, sleep, type Client } from '../http.ts';
import { readApiKey } from '../keys.ts';
import { chownIfRoot, recyclarrYml, type RecyclarrFormats } from '../prepare.ts';
import type { Paths } from '../paths.ts';
import type { Login, Secrets } from '../secrets.ts';
import { ensureArrTag, ensureQbitClient, setArrRegion, ensureRootFolder, importArrPreset, setArrAuth, type ArrKind, type ArrPreset } from './arr.ts';
import { wireBazarr, type BazarrPreset } from './bazarr.ts';
import { countryFor, wireJellyfin } from './jellyfin.ts';
import { ensureArrPlexConnection, plexClient, wirePlex } from './plex.ts';
import { service, wireSeerr } from './seerr.ts';
import { wireKometa } from './kometa.ts';
import { wireAudiobookshelf, wireKavita } from './readers.ts';
import { addIndexers, ensureApplication, ensureFlareSolverrProxy, ensureMinimumSeeders, ensureTag, type IndexerPreset } from './prowlarr.ts';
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
  /** The token the Plex server got when it was linked: Plex, the other apps and plex.tv accept it. */
  plexToken?: string;
}

export function createContext(
  paths: Paths,
  config: BoxConfig,
  secrets: Secrets,
  opts: { fetch?: typeof fetch; timeoutMs?: number; pollMs?: number; plexToken?: string } = {},
): WireContext {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 10 * 60_000;
  const pollMs = opts.pollMs ?? 5000;
  return {
    paths,
    config,
    secrets,
    fetch: doFetch,
    plexToken: opts.plexToken,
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
export function buildSteps(config: BoxConfig, opts: { plexSignedIn?: boolean; tmdbKey?: string; comicvineKey?: boolean } = {}): StepDef[] {
  const has = (id: string) => config.apps.includes(id);
  const steps: StepDef[] = [];
  const qbitStep = has('qbittorrent') ? ['qbittorrent-setup'] : [];

  if (has('qbittorrent')) {
    steps.push({
      id: 'qbittorrent-setup',
      app: 'qbittorrent',
      title: 'qBittorrent: download categories',
      deps: [],
      async run(ctx) {
        await ctx.waitForApp('qbittorrent');
        const q = new Qbit(internalUrl(ctx.config, 'qbittorrent'), ctx.secrets.apps.qbittorrent, ctx.fetch);
        const cats = new Set<string>();
        for (const id of ctx.config.apps) for (const f of getApp(id).folders ?? []) if (f.downloads) cats.add(f.downloads);
        await q.ensureCategories([...cats].map((name) => ({ name, savePath: `/data/torrents/${name}` })));
        // Unfinished downloads in their own folder, so apps that watch a category folder
        // (Mylar, LazyLibrarian) never pick up a half-downloaded file.
        // Moving a torrent to another category moves its files too (otherwise Sonarr and the
        // rest look in the new folder and find nothing).
        await q.setPreferences({
          temp_path_enabled: true,
          temp_path: '/data/torrents/incomplete',
          auto_tmm_enabled: true,
          category_changed_tmm_enabled: true,
          save_path_changed_tmm_enabled: true,
          torrent_changed_tmm_enabled: true,
        });
        return `Categories ${[...cats].join(', ') || 'none'}; unfinished downloads in torrents/incomplete`;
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
        id: `${kind}-rootfolder`,
        app: kind,
        title: `${name}: library folder /data/media/${folder}`,
        deps: [],
        run: async (ctx) => ensureRootFolder(await arrClient(ctx, kind), kind, `/data/media/${folder}`),
      },
    );
    if (kind !== 'lidarr' && has('jovi')) {
      // jovi's archive features (keep a film or show for good, collection reviews, the
      // ended-series clean-up) work from this tag; with none they refuse to run.
      steps.push({
        id: `${kind}-archive-tag`,
        app: kind,
        title: `${name}: "archive" tag for jovi`,
        deps: [],
        async run(ctx) {
          const t = await ensureArrTag(await arrClient(ctx, kind), 'archive');
          return t.created ? 'Created' : 'Already there';
        },
      });
    }
    steps.push({
      id: `${kind}-regional`,
      app: kind,
      title: `${name}: dates and ratings for ${config.timezone || 'this time zone'}`,
      deps: [],
      async run(ctx) {
        return setArrRegion(await arrClient(ctx, kind), countryFor(ctx.config.timezone));
      },
    });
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
    steps.push({
      id: 'prowlarr-seeders',
      app: 'prowlarr',
      title: 'Prowlarr: skip torrents with fewer than 5 seeders',
      deps: [],
      run: async (ctx) => ensureMinimumSeeders(await arrClient(ctx, 'prowlarr'), 5),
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
            return { status: 'manual', detail: `Turn on the API in ${getApp(id).name} (Settings), then run the installer again.` };
          }
          const opts = { prowlarrUrl: internalUrl(ctx.config, 'prowlarr'), baseUrl: internalUrl(ctx.config, id), apiKey: key };
          if (!optional) {
            await ctx.waitForApp(id);
            return ensureApplication(c, implementation, opts);
          }
          try {
            return await ensureApplication(c, implementation, opts);
          } catch (err) {
            return { status: 'manual', detail: `${getApp(id).name} did not accept the link yet (${err instanceof Error ? err.message : err}). Turn on its API, then run the installer again.` };
          }
        },
      });
    }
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
          preset: { languages: ['en'] },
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

  if (has('plex') && opts.plexSignedIn) {
    steps.push({
      id: 'plex-setup',
      app: 'plex',
      title: 'Plex: libraries and library scanning',
      deps: [],
      async run(ctx) {
        if (!ctx.plexToken) return { status: 'manual', detail: 'Not signed in to Plex; add libraries in Plex yourself.' };
        await ctx.waitForApp('plex');
        const media = new Set<string>();
        for (const id of ctx.config.apps) for (const f of getApp(id).folders ?? []) if (f.media) media.add(f.media);
        const language = ['GB', 'IE'].includes(countryFor(ctx.config.timezone)) ? 'en-GB' : 'en-US';
        return wirePlex(internalUrl(ctx.config, 'plex'), { token: ctx.plexToken, folders: [...media], language }, ctx.fetch);
      },
    });
    for (const kind of ['sonarr', 'radarr'] as const) {
      if (!has(kind)) continue;
      steps.push({
        id: `${kind}-plex`,
        app: kind,
        title: `${getApp(kind).name}: tell Plex about new downloads`,
        deps: ['plex-setup', `${kind}-auth`],
        async run(ctx) {
          return ensureArrPlexConnection(await arrClient(ctx, kind), { host: 'host.docker.internal', port: getApp('plex').port!, token: ctx.plexToken! });
        },
      });
    }
  }

  if (has('seerr') && has('plex') && opts.plexSignedIn) {
    steps.push({
      id: 'seerr-setup',
      app: 'seerr',
      title: 'Seerr: sign-in with Plex, connect Plex, Sonarr and Radarr',
      deps: ['plex-setup', ...(['sonarr', 'radarr'] as const).filter(has).map((k) => `${k}-rootfolder`)],
      async run(ctx) {
        await ctx.waitForApp('seerr');
        const plexBase = internalUrl(ctx.config, 'plex');
        const id = await plexClient(plexBase, ctx.plexToken!, ctx.fetch).get<{ MediaContainer: { machineIdentifier: string; friendlyName?: string } }>('/');
        const target = async (kind: 'sonarr' | 'radarr', profiles: string[], anime: string[], folder: string) => {
          if (!has(kind)) return undefined;
          const { host, port } = hostPort(internalUrl(ctx.config, kind));
          return { hostname: host, port, apiKey: await ctx.apiKey(kind), profiles, animeProfiles: anime, rootFolder: `/data/media/${folder}` };
        };
        return wireSeerr(
          internalUrl(ctx.config, 'seerr'),
          {
            plexToken: ctx.plexToken!,
            plex: { hostname: 'host.docker.internal', port: getApp('plex').port!, machineId: id.MediaContainer.machineIdentifier, name: id.MediaContainer.friendlyName ?? 'Plex' },
            sonarr: await target('sonarr', ['Prefer - 1080', 'HD-1080p'], ['Prefer - 1080 - Anime', 'Prefer - 1080', 'HD-1080p'], 'tv'),
            radarr: await target('radarr', ['Movies - 1080', 'HD-1080p'], [], 'movies'),
          },
          ctx.fetch,
        );
      },
    });
  }

  if (has('kometa') && has('plex') && opts.plexSignedIn && opts.tmdbKey) {
    const tmdbKey = opts.tmdbKey;
    steps.push({
      id: 'kometa-setup',
      app: 'kometa',
      title: 'Kometa: Plex collections and poster badges',
      deps: ['plex-setup'],
      async run(ctx) {
        const country = countryFor(ctx.config.timezone) || 'US';
        const dir = join(ctx.paths.installDir, 'config', 'kometa');
        mkdirSync(dir, { recursive: true });
        chownIfRoot(dir, ctx.config.puid, ctx.config.pgid);
        const file = join(dir, 'config.yml');
        const r = await wireKometa(plexClient(internalUrl(ctx.config, 'plex'), ctx.plexToken!, ctx.fetch), file, {
          plexUrl: internalUrl(ctx.config, 'plex'),
          plexToken: ctx.plexToken!,
          tmdbKey,
          language: 'en',
          region: country,
        });
        if (r.written) chownIfRoot(file, ctx.config.puid, ctx.config.pgid);
        return r.detail;
      },
    });
  }

  // Readers that let the first visitor make the admin account: boxset makes it first.
  const readers: [string, string, typeof wireKavita][] = [
    ['kavita', 'Kavita: admin login and Comics, Books libraries', wireKavita],
    ['audiobookshelf', 'Audiobookshelf: admin login and Audiobooks, Podcasts libraries', wireAudiobookshelf],
  ];
  for (const [id, title, wire] of readers) {
    if (!has(id)) continue;
    steps.push({
      id: `${id}-setup`,
      app: id,
      title,
      deps: [],
      async run(ctx) {
        await ctx.waitForApp(id);
        const folders = (getApp(id).folders ?? []).flatMap((f) => (f.media ? [f.media] : []));
        return wire(internalUrl(ctx.config, id), { login: login(ctx, id), folders }, ctx.fetch);
      },
    });
  }

  for (const step of manualSteps(config, opts)) steps.push(step);
  return steps;
}

/**
 * Our preferences and tweaks (the optional last question in the installer): quality
 * profiles, formats and naming, qBittorrent preferences, public indexers, Bazarr providers
 * and sync. Read from the presets folder (the unpacked preferences zip).
 */
export function preferenceSteps(config: BoxConfig): StepDef[] {
  const has = (id: string) => config.apps.includes(id);
  const steps: StepDef[] = [];
  for (const kind of ['sonarr', 'radarr', 'lidarr'] as const) {
    if (!has(kind)) continue;
    const name = getApp(kind).name;
    steps.push({
      id: `${kind}-presets`,
      app: kind,
      title: `${name}: quality profiles, formats and naming`,
      deps: [],
      async run(ctx) {
        const preset = loadPreset<ArrPreset>(ctx.paths, ctx.config, kind);
        if (!preset) return `No preferences for ${name} in this set`;
        return importArrPreset(await arrClient(ctx, kind), preset);
      },
    });
  }
  if (has('seerr')) {
    steps.push({
      id: 'seerr-preferences',
      app: 'seerr',
      title: 'Seerr: request with our profiles; films can be requested once announced',
      // After the profiles exist (the import removes the built-in ones Seerr may point at).
      deps: (['sonarr', 'radarr'] as const).filter(has).map((k) => `${k}-presets`),
      async run(ctx) {
        await ctx.waitForApp('seerr');
        const c = client(`${internalUrl(ctx.config, 'seerr')}/api/v1`, { headers: { 'X-Api-Key': await ctx.apiKey('seerr') } }, ctx.fetch);
        const pub = await c.get<{ initialized?: boolean }>('/settings/public');
        if (!pub.initialized) return 'Seerr is not set up yet (sign in with Plex first); nothing to change';
        const out: string[] = [];
        for (const kind of ['sonarr', 'radarr'] as const) {
          if (!has(kind)) continue;
          const preset = loadPreset<ArrPreset>(ctx.paths, ctx.config, kind);
          const { host, port } = hostPort(internalUrl(ctx.config, kind));
          out.push(
            await service(c, kind, {
              hostname: host,
              port,
              apiKey: await ctx.apiKey(kind),
              profiles: [preset?.defaultProfile ?? ''],
              animeProfiles: kind === 'sonarr' ? ['Prefer - 1080 - Anime', preset?.defaultProfile ?? ''] : [],
              rootFolder: `/data/media/${kind === 'sonarr' ? 'tv' : 'movies'}`,
              minimumAvailability: 'announced',
            }),
          );
        }
        return out.join(', ');
      },
    });
  }
  if (has('recyclarr')) {
    steps.push({
      id: 'recyclarr-preferences',
      app: 'recyclarr',
      title: 'Recyclarr: keep the junk-release formats up to date',
      // After the profiles exist, so it scores exactly the ones the preset brought.
      deps: ['sonarr-presets', 'radarr-presets'].filter((d) => has(d.split('-')[0])),
      async run(ctx) {
        const formats = loadPreset<Omit<RecyclarrFormats, 'profiles'>>(ctx.paths, ctx.config, 'recyclarr');
        if (!formats) return 'No Recyclarr preferences in this set';
        const profiles: RecyclarrFormats['profiles'] = {};
        for (const kind of ['sonarr', 'radarr'] as const) {
          if (has(kind)) profiles[kind] = (await (await arrClient(ctx, kind)).get<{ name: string }[]>('/qualityprofile')).map((p) => p.name);
        }
        const keys: Record<string, string> = {};
        for (const kind of ['sonarr', 'radarr']) if (has(kind)) keys[kind] = await ctx.apiKey(kind);
        const text = recyclarrYml(ctx.config, (id) => keys[id] ?? '', { ...formats, profiles });
        const file = join(ctx.paths.installDir, 'config', 'recyclarr', 'recyclarr.yml');
        writeFileSync(file, text, { mode: 0o600 });
        chownIfRoot(file, ctx.config.puid, ctx.config.pgid);
        const n = (profiles.sonarr?.length ?? 0) + (profiles.radarr?.length ?? 0);
        return `${(formats.radarr?.length ?? 0) + (formats.sonarr?.length ?? 0)} formats scored ${formats.score} in ${n} profiles; syncs daily`;
      },
    });
  }
  if (has('qbittorrent')) {
    steps.push({
      id: 'qbittorrent-preferences',
      app: 'qbittorrent',
      title: 'qBittorrent: preferences',
      deps: [],
      async run(ctx) {
        const preset = loadPreset<{ preferences?: Record<string, unknown> }>(ctx.paths, ctx.config, 'qbittorrent');
        if (!preset?.preferences) return 'No qBittorrent preferences in this set';
        await ctx.waitForApp('qbittorrent');
        const q = new Qbit(internalUrl(ctx.config, 'qbittorrent'), ctx.secrets.apps.qbittorrent, ctx.fetch);
        await q.setPreferences(preset.preferences);
        return `${Object.keys(preset.preferences).length} settings applied`;
      },
    });
  }
  if (has('prowlarr')) {
    steps.push({
      id: 'prowlarr-indexers',
      app: 'prowlarr',
      title: 'Prowlarr: add public indexers',
      deps: [],
      async run(ctx) {
        const preset = loadPreset<{ indexers: IndexerPreset[] }>(ctx.paths, ctx.config, 'prowlarr');
        if (!preset?.indexers?.length) return 'No indexers in this set';
        const c = await arrClient(ctx, 'prowlarr');
        const tag = has('flaresolverr') ? await ensureTag(c, 'flaresolverr') : null;
        return addIndexers(c, preset.indexers, tag);
      },
    });
  }
  if (has('bazarr')) {
    steps.push({
      id: 'bazarr-preferences',
      app: 'bazarr',
      title: 'Bazarr: subtitle providers and sync',
      deps: [],
      async run(ctx) {
        const preset = loadPreset<BazarrPreset>(ctx.paths, ctx.config, 'bazarr');
        if (!preset) return 'No Bazarr preferences in this set';
        await ctx.waitForApp('bazarr');
        const key = await ctx.apiKey('bazarr');
        const c = client(internalUrl(ctx.config, 'bazarr'), { headers: { 'X-API-KEY': key } }, ctx.fetch);
        const link = async (id: string) =>
          has(id) ? { ...hostPort(internalUrl(ctx.config, id)), apiKey: await ctx.apiKey(id) } : undefined;
        return wireBazarr(c, { preset, login: login(ctx, 'bazarr'), sonarr: await link('sonarr'), radarr: await link('radarr') });
      },
    });
  }
  return steps;
}

function manualSteps(config: BoxConfig, opts: { plexSignedIn?: boolean; comicvineKey?: boolean } = {}): StepDef[] {
  const has = (id: string) => config.apps.includes(id);
  const out: StepDef[] = [];
  const manual = (app: string, title: string, detail: string) =>
    out.push({ id: `${app}-manual`, app, title, deps: [], run: async () => ({ status: 'manual', detail }) });

  const arrLines = ['sonarr', 'radarr']
    .filter(has)
    .map((id) => `${getApp(id).name}: ${internalUrl(config, id)} (API key in ${getApp(id).name} > Settings > General)`)
    .join('; ');

  if (has('seerr') && !(opts.plexSignedIn && has('plex'))) {
    manual('seerr', 'Seerr', `${getApp('seerr').manualSteps} Under Settings > Services add ${arrLines}.`);
  }
  // With a Plex sign-in the installer links Tautulli itself (tautulli_link_plex).
  if (has('tautulli') && !(opts.plexSignedIn && has('plex'))) {
    manual('tautulli', 'Tautulli', 'Open it and sign in with your Plex account. Plex server address: host.docker.internal, port 32400.');
  }
  if (has('mylar3') && !opts.comicvineKey) {
    manual('mylar3', 'Mylar3', getApp('mylar3').manualSteps ?? '');
  }
  if (has('tdarr')) manual('tdarr', 'Tdarr', getApp('tdarr').manualSteps ?? '');
  return out;
}
