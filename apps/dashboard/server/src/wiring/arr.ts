// Sonarr (v3 API), Radarr (v3 API) and Lidarr (v1 API) share one API shape. Payloads start
// from what the app itself returns (GET or /schema) so new required fields come along.
import type { Client } from '../http.ts';
import type { Login } from '../secrets.ts';

type Obj = Record<string, any>;
export type ArrKind = 'sonarr' | 'radarr' | 'lidarr';

const lower = (s: unknown) => String(s ?? '').toLowerCase();
const withoutId = ({ id: _id, ...rest }: Obj) => rest;

export async function setArrAuth(c: Client, login: Login): Promise<string> {
  const host = await c.get<Obj>('/config/host');
  await c.put(`/config/host/${host.id}`, {
    ...host,
    authenticationMethod: 'forms',
    // Always ask for the login. "Not on local addresses" now also needs an Allowed Hosts
    // list (Sonarr 4.0.20+), and apps talk to each other with API keys, which skip it.
    authenticationRequired: 'enabled',
    username: login.username,
    password: login.password,
    passwordConfirmation: login.password,
  });
  return `Login set (user ${login.username})`;
}

export interface ArrPreset {
  defaultProfile?: string;
  defaultMetadataProfile?: string;
  tags?: string[];
  qualityDefinitions?: Obj[];
  customFormats?: Obj[];
  qualityProfiles?: Obj[];
  metadataProfiles?: Obj[];
  naming?: Obj;
  mediaManagement?: Obj;
  delayProfiles?: Obj[];
  releaseProfiles?: Obj[];
}

/** Lidarr's built-in "None" metadata profile cannot be created or edited; never import it. */
export function importableMetadataProfiles(preset: ArrPreset): Obj[] {
  return (preset.metadataProfiles ?? []).filter((p) => lower(p.name) !== 'none');
}

// The profiles Sonarr, Radarr and Lidarr create on a new install. Next to a preset they are
// clutter (Radarr ended up with 26 profiles), so the ones the preset does not include go,
// unless something already uses them.
const STOCK_PROFILES = new Set(['any', 'sd', 'hd-720p', 'hd-1080p', 'ultra-hd', 'hd - 720p/1080p', 'lossless', 'standard']);

export async function removeStockProfiles(c: Client, keep: string[]): Promise<string[]> {
  const used = new Set<number>();
  for (const path of ['/movie', '/series', '/artist', '/importlist']) {
    try {
      for (const item of await c.get<Obj[]>(path)) if (item.qualityProfileId) used.add(item.qualityProfileId);
    } catch {
      // Each app only has some of these.
    }
  }
  try {
    for (const r of await c.get<Obj[]>('/rootfolder')) if (r.defaultQualityProfileId) used.add(r.defaultQualityProfileId);
  } catch {
    // Not every app has root folder defaults.
  }
  const removed: string[] = [];
  for (const p of await c.get<Obj[]>('/qualityprofile')) {
    const name = lower(p.name);
    if (!STOCK_PROFILES.has(name) || keep.includes(name) || used.has(p.id)) continue;
    await c.request(`/qualityprofile/${p.id}`, { method: 'DELETE' });
    removed.push(p.name);
  }
  return removed;
}

/** Imports a preset bundle. Everything is matched by name, so running it again updates in place. */
export async function importArrPreset(c: Client, preset: ArrPreset): Promise<string> {
  const done: string[] = [];

  // Tags, by label.
  const tags = await c.get<Obj[]>('/tag');
  for (const label of preset.tags ?? []) {
    if (!tags.some((t) => lower(t.label) === lower(label))) tags.push(await c.post<Obj>('/tag', { label }));
  }
  const tagId = (label: string) => tags.find((t) => lower(t.label) === lower(label))?.id as number | undefined;

  // Quality definitions (size limits), one bulk update.
  if (preset.qualityDefinitions?.length) {
    const defs = await c.get<Obj[]>('/qualitydefinition');
    const want = new Map(preset.qualityDefinitions.map((d) => [lower(d.quality?.name), d]));
    const updated = defs.map((d) => {
      const p = want.get(lower(d.quality?.name));
      return p ? { ...d, title: p.title ?? d.title, minSize: p.minSize, maxSize: p.maxSize, preferredSize: p.preferredSize } : d;
    });
    await c.put('/qualitydefinition/update', updated);
    done.push(`${preset.qualityDefinitions.length} quality sizes`);
  }

  // Custom formats, then profiles that refer to them by name.
  if (preset.customFormats?.length) {
    const existing = await c.get<Obj[]>('/customformat');
    for (const cf of preset.customFormats) {
      const match = existing.find((e) => lower(e.name) === lower(cf.name));
      if (match) await c.put(`/customformat/${match.id}`, { ...cf, id: match.id });
      else await c.post('/customformat', withoutId(cf));
    }
    done.push(`${preset.customFormats.length} custom formats`);
  }

  if (preset.qualityProfiles?.length) {
    const formats = await c.get<Obj[]>('/customformat');
    const profiles = await c.get<Obj[]>('/qualityprofile');
    for (const p of preset.qualityProfiles) {
      const match = profiles.find((e) => lower(e.name) === lower(p.name));
      const body = buildQualityProfile(p, formats, match ?? profiles[0]);
      if (match) await c.put(`/qualityprofile/${match.id}`, { ...body, id: match.id });
      else await c.post('/qualityprofile', body);
    }
    done.push(`${preset.qualityProfiles.length} quality profiles`);
  }

  const metadataProfiles = importableMetadataProfiles(preset);
  if (metadataProfiles.length) {
    const existing = await c.get<Obj[]>('/metadataprofile');
    for (const p of metadataProfiles) {
      const match = existing.find((e) => lower(e.name) === lower(p.name));
      if (match) await c.put(`/metadataprofile/${match.id}`, { ...match, ...p, id: match.id });
      else await c.post('/metadataprofile', withoutId(p));
    }
    done.push(`${metadataProfiles.length} metadata profiles`);
  }

  // Lidarr root folders carry the profiles new artists get; point them at the preset's defaults.
  if (preset.defaultProfile) {
    const qp = (await c.get<Obj[]>('/qualityprofile')).find((p) => lower(p.name) === lower(preset.defaultProfile));
    const mp = preset.defaultMetadataProfile
      ? (await c.get<Obj[]>('/metadataprofile').catch(() => [] as Obj[])).find((p) => lower(p.name) === lower(preset.defaultMetadataProfile))
      : undefined;
    for (const r of await c.get<Obj[]>('/rootfolder').catch(() => [] as Obj[])) {
      if (!('defaultQualityProfileId' in r) || !qp) continue;
      if (r.defaultQualityProfileId === qp.id && (!mp || r.defaultMetadataProfileId === mp.id)) continue;
      await c.put(`/rootfolder/${r.id}`, { ...r, defaultQualityProfileId: qp.id, ...(mp ? { defaultMetadataProfileId: mp.id } : {}) });
      done.push(`new artists get ${qp.name}`);
    }
  }

  if (preset.qualityProfiles?.length) {
    const removed = await removeStockProfiles(c, preset.qualityProfiles.map((p) => lower(p.name)));
    if (removed.length) done.push(`removed unused built-in profiles ${removed.join(', ')}`);
  }

  if (preset.naming) {
    const cur = await c.get<Obj>('/config/naming');
    await c.put(`/config/naming/${cur.id}`, { ...cur, ...preset.naming, id: cur.id });
    done.push('naming');
  }
  if (preset.mediaManagement) {
    const cur = await c.get<Obj>('/config/mediamanagement');
    await c.put(`/config/mediamanagement/${cur.id}`, { ...cur, ...preset.mediaManagement, id: cur.id });
    done.push('media management');
  }

  // Only the default (untagged) delay profile is exported; it always exists.
  const delay = (preset.delayProfiles ?? []).find((d) => !d.tags?.length);
  if (delay) {
    const existing = await c.get<Obj[]>('/delayprofile');
    const def = existing.find((d) => !d.tags?.length) ?? existing.find((d) => d.id === 1);
    if (def) {
      await c.put(`/delayprofile/${def.id}`, { ...def, ...delay, id: def.id, order: def.order, tags: def.tags ?? [] });
      done.push('delay profile');
    }
  }

  if (preset.releaseProfiles?.length) {
    const existing = await c.get<Obj[]>('/releaseprofile');
    for (const r of preset.releaseProfiles) {
      const ids = (r.tags ?? []).map((t: string) => tagId(t)).filter((t: number | undefined): t is number => t !== undefined);
      const body = { indexerId: 0, ...r, tags: ids };
      const match = existing.find((e) => (r.name ? lower(e.name) === lower(r.name) : sameTerms(e, r)));
      if (match) await c.put(`/releaseprofile/${match.id}`, { ...match, ...body, id: match.id });
      else await c.post('/releaseprofile', body);
    }
    done.push(`${preset.releaseProfiles.length} release profiles`);
  }

  return done.length ? `Imported ${done.join(', ')}` : 'Nothing to import';
}

/**
 * Profile body for this install. Custom format ids differ per install, so the preset keeps
 * names; the app also insists every existing custom format is listed exactly once.
 */
export function buildQualityProfile(preset: Obj, formats: Obj[], template?: Obj): Obj {
  const scores = new Map<string, number>((preset.formatItems ?? []).map((f: Obj) => [lower(f.name), Number(f.score) || 0]));
  const formatItems = formats.map((f) => ({ format: f.id, name: f.name, score: scores.get(lower(f.name)) ?? 0 }));
  const base = template ? withoutId(template) : {};
  const body: Obj = { ...base, ...withoutId(preset), formatItems };
  // Validation requires >= 1; older exports leave it out.
  if ('minUpgradeFormatScore' in body || 'minUpgradeFormatScore' in base) body.minUpgradeFormatScore = Math.max(1, Number(body.minUpgradeFormatScore) || 1);
  return body;
}

function sameTerms(a: Obj, b: Obj): boolean {
  const norm = (x: unknown) => JSON.stringify([...((x as string[]) ?? [])].map(lower).sort());
  return norm(a.required) === norm(b.required) && norm(a.ignored) === norm(b.ignored);
}

export async function ensureRootFolder(
  c: Client,
  kind: ArrKind,
  path: string,
  lidarr?: { qualityProfile?: string; metadataProfile?: string },
): Promise<string> {
  const norm = (p: string) => p.replace(/\/+$/, '');
  const existing = await c.get<Obj[]>('/rootfolder');
  if (existing.some((r) => norm(r.path) === norm(path))) return `${path} already set`;
  if (kind !== 'lidarr') {
    await c.post('/rootfolder', { path });
    return `Added ${path}`;
  }
  const qps = await c.get<Obj[]>('/qualityprofile');
  const mps = await c.get<Obj[]>('/metadataprofile');
  const qp = qps.find((p) => lower(p.name) === lower(lidarr?.qualityProfile)) ?? qps[0];
  const mp = mps.find((p) => lower(p.name) === lower(lidarr?.metadataProfile)) ?? mps.find((p) => p.name !== 'None') ?? mps[0];
  await c.post('/rootfolder', {
    name: 'Music',
    path,
    defaultQualityProfileId: qp?.id,
    defaultMetadataProfileId: mp?.id,
    defaultMonitorOption: 'all',
    defaultNewItemMonitorOption: 'all',
    defaultTags: [],
  });
  return `Added ${path}`;
}

export async function ensureQbitClient(
  c: Client,
  opts: { host: string; port: number; category: string; login: Login },
): Promise<string> {
  const existing = (await c.get<Obj[]>('/downloadclient')).find((d) => d.implementation === 'QBittorrent');
  const schema = (await c.get<Obj[]>('/downloadclient/schema')).find((d) => d.implementation === 'QBittorrent');
  const base = existing ?? schema;
  if (!base) throw new Error('This version has no qBittorrent download client');
  const values: Record<string, unknown> = {
    host: opts.host,
    port: opts.port,
    useSsl: false,
    urlBase: '',
    username: opts.login.username,
    password: opts.login.password,
  };
  const fields = (base.fields as Obj[]).map((f) => {
    if (f.name in values) return { ...f, value: values[f.name] };
    // tvCategory, movieCategory or musicCategory depending on the app.
    if (/^(tv|movie|music)Category$/.test(f.name)) return { ...f, value: opts.category };
    return f;
  });
  const { presets: _p, ...rest } = base;
  const body = { ...rest, name: 'qBittorrent', enable: true, protocol: 'torrent', priority: 1, removeCompletedDownloads: true, removeFailedDownloads: true, fields, tags: rest.tags ?? [] };
  if (existing) await c.put(`/downloadclient/${existing.id}`, body);
  else await c.post('/downloadclient', body);
  return `qBittorrent at ${opts.host}:${opts.port}, category ${opts.category}`;
}

/** Make sure a tag exists (matched by name, case-insensitive). Returns its id. */
export async function ensureArrTag(c: Client, label: string): Promise<{ id: number; created: boolean }> {
  const tags = await c.get<Obj[]>('/tag');
  const found = tags.find((t) => lower(t.label) === lower(label));
  if (found) return { id: found.id, created: false };
  const made = await c.post<Obj>('/tag', { label });
  return { id: made.id, created: true };
}

/**
 * Dates the way the owner writes them (day first everywhere but the US) and, in Radarr, film
 * ratings from their country. `country` is an ISO code from the time zone, '' when unknown.
 */
export async function setArrRegion(c: Client, country: string): Promise<string> {
  const notes: string[] = [];
  if (country !== 'US') {
    const ui = await c.get<Obj>('/config/ui');
    const want = { calendarWeekColumnHeader: 'ddd DD/MM', shortDateFormat: 'DD MMM YYYY', longDateFormat: 'dddd, D MMMM YYYY' };
    if (Object.entries(want).some(([k, v]) => ui[k] !== v)) await c.put(`/config/ui/${ui.id}`, { ...ui, ...want });
    notes.push('day-first dates');
  } else {
    notes.push('US dates');
  }
  if (country) {
    try {
      const meta = await c.get<Obj>('/config/metadata');
      if ('certificationCountry' in meta) {
        const cc = country.toLowerCase();
        if (meta.certificationCountry !== cc) await c.put(`/config/metadata/${meta.id}`, { ...meta, certificationCountry: cc });
        notes.push(`${country} film ratings`);
      }
    } catch {
      // Only Radarr has film ratings.
    }
  }
  return notes.join(', ');
}
