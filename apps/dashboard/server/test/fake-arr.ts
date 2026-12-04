import { fakeFetch } from './helpers.ts';

type Obj = Record<string, any>;

/** In-memory Sonarr-ish API with the validation rules that bite (CF list in profiles, minUpgradeFormatScore). */
export function fakeArr(seed: { customFormats?: Obj[]; profiles?: Obj[] } = {}) {
  let nextId = 100;
  const db = {
    tag: [] as Obj[],
    customformat: (seed.customFormats ?? []).map((c) => ({ ...c })) as Obj[],
    qualityprofile: (seed.profiles ?? [{ id: 1, name: 'Any', upgradeAllowed: true, cutoff: 1, items: [], minFormatScore: 0, cutoffFormatScore: 0, minUpgradeFormatScore: 1, formatItems: [] }]) as Obj[],
    qualitydefinition: [
      { id: 1, quality: { id: 0, name: 'Unknown' }, title: 'Unknown', minSize: 0, maxSize: 100, preferredSize: 95 },
      { id: 2, quality: { id: 4, name: 'HDTV-720p' }, title: 'HDTV-720p', minSize: 0, maxSize: 100, preferredSize: 95 },
    ] as Obj[],
    delayprofile: [{ id: 1, enableUsenet: true, enableTorrent: true, preferredProtocol: 'usenet', torrentDelay: 0, order: 2147483647, tags: [] }] as Obj[],
    releaseprofile: [] as Obj[],
    naming: { id: 1, renameEpisodes: false } as Obj,
    mediamanagement: { id: 1, copyUsingHardlinks: false } as Obj,
    downloadclient: [] as Obj[],
    rootfolder: [] as Obj[],
    ui: { id: 1, calendarWeekColumnHeader: 'ddd M/D', shortDateFormat: 'MMM D YYYY', longDateFormat: 'dddd, MMMM D YYYY', timeFormat: 'h(:mm)a' } as Obj,
    metadata: { id: 1, certificationCountry: 'us' } as Obj,
    host: { id: 1, authenticationMethod: 'none', authenticationRequired: 'enabled', username: '', password: '' } as Obj,
  };
  const calls: string[] = [];
  const idOf = (path: string) => Number(path.split('/').pop());
  const list = (name: keyof typeof db) => db[name] as Obj[];
  const crud = (name: 'tag' | 'customformat' | 'qualityprofile' | 'releaseprofile' | 'downloadclient' | 'rootfolder', validate?: (b: Obj) => void) => ({
    [`GET /api/v3/${name}`]: () => list(name),
    [`POST /api/v3/${name}`]: ({ body }: { body: Obj }) => {
      validate?.(body);
      const row = { ...body, id: nextId++ };
      list(name).push(row);
      return row;
    },
    [`PUT /api/v3/${name}/:id`]: ({ path, body }: { path: string; body: Obj }) => {
      validate?.(body);
      const arr = list(name);
      const i = arr.findIndex((r) => r.id === idOf(path));
      if (i < 0) throw new Error('not found');
      arr[i] = { ...body, id: idOf(path) };
      return arr[i];
    },
    [`DELETE /api/v3/${name}/:id`]: ({ path }: { path: string }) => {
      const arr = list(name);
      arr.splice(arr.findIndex((r) => r.id === idOf(path)), 1);
    },
  });
  const validateProfile = (p: Obj) => {
    const all = db.customformat.map((c) => c.id).sort();
    const given = (p.formatItems ?? []).map((f: Obj) => f.format).sort();
    if (JSON.stringify(all) !== JSON.stringify(given)) throw new Error('All Custom Formats and no extra ones need to be present inside your Profile!');
    if (!(p.minUpgradeFormatScore >= 1)) throw new Error("'Min Upgrade Format Score' must be greater than or equal to '1'.");
  };
  const fetch = fakeFetch(
    {
      ...crud('tag'),
      ...crud('customformat'),
      ...crud('qualityprofile', validateProfile),
      ...crud('releaseprofile'),
      ...crud('downloadclient'),
      ...crud('rootfolder'),
      'GET /api/v3/qualitydefinition': () => db.qualitydefinition,
      'PUT /api/v3/qualitydefinition/update': ({ body }) => (db.qualitydefinition = body),
      'GET /api/v3/delayprofile': () => db.delayprofile,
      'PUT /api/v3/delayprofile/:id': ({ body }) => (db.delayprofile = [body]),
      'GET /api/v3/config/naming': () => db.naming,
      'PUT /api/v3/config/naming/:id': ({ body }) => (db.naming = body),
      'GET /api/v3/config/mediamanagement': () => db.mediamanagement,
      'PUT /api/v3/config/mediamanagement/:id': ({ body }) => (db.mediamanagement = body),
      'GET /api/v3/config/ui': () => db.ui,
      'PUT /api/v3/config/ui/:id': ({ body }) => (db.ui = body),
      'GET /api/v3/config/metadata': () => db.metadata,
      'PUT /api/v3/config/metadata/:id': ({ body }) => (db.metadata = body),
      'GET /api/v3/config/host': () => db.host,
      'PUT /api/v3/config/host/:id': ({ body }) => (db.host = body),
      'GET /api/v3/downloadclient/schema': () => [
        {
          enable: false,
          protocol: 'torrent',
          name: '',
          implementation: 'QBittorrent',
          configContract: 'QBittorrentSettings',
          tags: [],
          presets: [],
          fields: ['host', 'port', 'useSsl', 'urlBase', 'username', 'password', 'tvCategory', 'tvImportedCategory', 'initialState'].map((name) => ({ name, value: null })),
        },
      ],
    },
    calls,
  );
  return { db, fetch, calls };
}
