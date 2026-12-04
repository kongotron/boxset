// Prowlarr v1 API.
import { HttpError, type Client } from '../http.ts';

type Obj = Record<string, any>;
const lower = (s: unknown) => String(s ?? '').toLowerCase();

export async function ensureTag(c: Client, label: string): Promise<number> {
  const tags = await c.get<Obj[]>('/tag');
  const found = tags.find((t) => lower(t.label) === lower(label));
  if (found) return found.id;
  return (await c.post<Obj>('/tag', { label })).id;
}

function setFields(fields: Obj[], values: Record<string, unknown>): Obj[] {
  return fields.map((f) => (f.name in values ? { ...f, value: values[f.name] } : f));
}

export async function ensureFlareSolverrProxy(c: Client, url: string, tagId: number): Promise<string> {
  const host = url.replace(/\/*$/, '/');
  const existing = (await c.get<Obj[]>('/indexerproxy')).find((p) => p.implementation === 'FlareSolverr');
  if (existing) {
    const tags = [...new Set([...(existing.tags ?? []), tagId])];
    // forceSave: Prowlarr otherwise tests FlareSolverr before saving, which can outlast the
    // request while the box is busy starting apps. The address is boxset's own.
    await c.put(`/indexerproxy/${existing.id}?forceSave=true`, { ...existing, tags, fields: setFields(existing.fields, { host }) });
    return `FlareSolverr proxy updated (${host})`;
  }
  const schema = (await c.get<Obj[]>('/indexerproxy/schema')).find((p) => p.implementation === 'FlareSolverr');
  if (!schema) throw new Error('Prowlarr has no FlareSolverr proxy type');
  const { presets: _p, ...rest } = schema;
  await c.post('/indexerproxy?forceSave=true', { ...rest, name: 'FlareSolverr', tags: [tagId], fields: setFields(schema.fields, { host, requestTimeout: 60 }) });
  return `FlareSolverr proxy added (${host})`;
}

/** implementation: Sonarr, Radarr, Lidarr, LazyLibrarian or Mylar (Prowlarr's names). */
export async function ensureApplication(
  c: Client,
  implementation: string,
  opts: { prowlarrUrl: string; baseUrl: string; apiKey: string },
): Promise<string> {
  const values = { prowlarrUrl: opts.prowlarrUrl, baseUrl: opts.baseUrl, apiKey: opts.apiKey };
  const existing = (await c.get<Obj[]>('/applications')).find((a) => a.implementation === implementation);
  if (existing) {
    await c.put(`/applications/${existing.id}`, { ...existing, syncLevel: 'fullSync', fields: setFields(existing.fields, values) });
    return `${implementation} link updated`;
  }
  const schema = (await c.get<Obj[]>('/applications/schema')).find((a) => a.implementation === implementation);
  if (!schema) throw new Error(`Prowlarr has no ${implementation} application type`);
  const { presets: _p, ...rest } = schema;
  await c.post('/applications', { ...rest, name: implementation, syncLevel: 'fullSync', tags: [], fields: setFields(schema.fields, values) });
  return `${implementation} linked (full sync)`;
}

export interface IndexerPreset {
  name: string;
  definitionName: string;
  needsFlareSolverr: boolean;
}

/**
 * Adds preset indexers from Prowlarr's own /indexer/schema, matched by definitionName.
 * Prowlarr tests each one on save; a site that is down right now is reported, not fatal.
 */
export async function addIndexers(c: Client, presets: IndexerPreset[], flareTagId: number | null): Promise<string> {
  const existing = new Set((await c.get<Obj[]>('/indexer')).map((i) => lower(i.definitionName)));
  const todo = presets.filter((p) => !existing.has(lower(p.definitionName)));
  if (!todo.length) return `All ${presets.length} indexers present`;

  const schema = await c.request<Obj[]>('/indexer/schema', { timeoutMs: 180_000 });
  const profiles = await c.get<Obj[]>('/appprofile');
  const appProfileId = profiles[0]?.id ?? 1;

  const added: string[] = [];
  const failed: string[] = [];
  const skipped: string[] = [];
  for (const p of todo) {
    if (p.needsFlareSolverr && flareTagId === null) {
      skipped.push(p.name);
      continue;
    }
    const def = schema.find((s) => lower(s.definitionName) === lower(p.definitionName));
    if (!def) {
      failed.push(`${p.name} (no longer in Prowlarr)`);
      continue;
    }
    const { presets: _p, ...rest } = def;
    const body = { ...rest, name: p.name, enable: true, appProfileId, tags: p.needsFlareSolverr && flareTagId !== null ? [flareTagId] : [] };
    try {
      await c.request('/indexer', { method: 'POST', json: body, timeoutMs: 120_000 });
      added.push(p.name);
    } catch (err) {
      failed.push(`${p.name} (${err instanceof HttpError ? err.message.replace(/^\w+ \S+: \d+ /, '') : String(err)})`.slice(0, 160));
    }
  }
  const parts = [`${added.length + (presets.length - todo.length)} of ${presets.length} indexers in place`];
  if (failed.length) parts.push(`not added: ${failed.join(', ')}`);
  if (skipped.length) parts.push(`skipped (need FlareSolverr): ${skipped.join(', ')}`);
  if (!added.length && failed.length === todo.length && existing.size === 0) throw new Error(parts.join('. '));
  return parts.join('. ');
}

/**
 * Raise the minimum seeders on Prowlarr's app profiles. Prowlarr pushes it to every linked
 * app's indexers, so torrents with one dying seeder are never grabbed.
 */
export async function ensureMinimumSeeders(c: Client, minimum: number): Promise<string> {
  const profiles = await c.get<Array<Record<string, any>>>('/appprofile');
  let changed = 0;
  for (const p of profiles) {
    if ((p.minimumSeeders ?? 0) >= minimum) continue;
    await c.put(`/appprofile/${p.id}`, { ...p, minimumSeeders: minimum });
    changed++;
  }
  return changed ? `Minimum ${minimum} seeders on ${changed} profile(s)` : `Already at least ${minimum} seeders`;
}
