import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeStats, demuxLogs } from '../src/docker.ts';
import { client } from '../src/http.ts';
import { iniValue, readApiKey } from '../src/keys.ts';
import { bazarrForm } from '../src/wiring/bazarr.ts';
import { addIndexers, ensureApplication } from '../src/wiring/prowlarr.ts';
import { fakeFetch, tempInstall } from './helpers.ts';

describe('api keys on disk', () => {
  it('reads *arr config.xml, Bazarr yaml and ini files', () => {
    const { paths } = tempInstall();
    const put = (rel: string, text: string) => {
      const f = join(paths.installDir, 'config', rel);
      mkdirSync(join(f, '..'), { recursive: true });
      writeFileSync(f, text);
    };
    expect(readApiKey(paths, 'sonarr')).toBeNull();
    put('sonarr/config.xml', '<Config>\n  <Port>8989</Port>\n  <ApiKey>abc123</ApiKey>\n</Config>');
    put('bazarr/config/config.yaml', 'auth:\n  apikey: bz999\n  type: null\n');
    put('mylar3/mylar/config.ini', '[General]\napi_key = nope\n[API]\napi_enabled = True\napi_key = my1\n');
    expect(readApiKey(paths, 'sonarr')).toBe('abc123');
    expect(readApiKey(paths, 'bazarr')).toBe('bz999');
    expect(readApiKey(paths, 'mylar3')).toBe('my1');
    expect(iniValue('[general]\nAPI_KEY = "q"\n', 'General.api_key')).toBe('q');
  });
});

describe('docker helpers', () => {
  it('demultiplexes log frames', () => {
    const frame = (type: number, s: string) => {
      const b = Buffer.from(s);
      const h = Buffer.alloc(8);
      h[0] = type;
      h.writeUInt32BE(b.length, 4);
      return Buffer.concat([h, b]);
    };
    expect(demuxLogs(Buffer.concat([frame(1, 'out\n'), frame(2, 'err\n')]))).toBe('out\nerr\n');
    expect(demuxLogs(Buffer.from('plain tty text'))).toBe('plain tty text');
  });

  it('computes cpu and memory like docker stats', () => {
    const s = computeStats({
      cpu_stats: { cpu_usage: { total_usage: 2_000 }, system_cpu_usage: 20_000, online_cpus: 4 },
      precpu_stats: { cpu_usage: { total_usage: 1_000 }, system_cpu_usage: 10_000 },
      memory_stats: { usage: 300 * 1048576, stats: { inactive_file: 100 * 1048576 } },
    });
    expect(s).toEqual({ cpuPercent: 40, memMB: 200 });
  });
});

describe('bazarr', () => {
  it('builds the settings form with a new English default profile', () => {
    const { form, profileId } = bazarrForm({
      preset: { languages: ['en'], general: { enabled_providers: ['podnapisi', 'gestdown'], adaptive_searching: true }, subsync: { use_subsync: true } },
      login: { username: 'admin', password: 'pw' },
      sonarr: { host: '10.73.0.11', port: 8989, apiKey: 'sk' },
      profiles: [],
    });
    expect(profileId).toBe(1);
    expect(form.getAll('settings-general-enabled_providers')).toEqual(['podnapisi', 'gestdown']);
    expect(form.get('settings-general-use_sonarr')).toBe('true');
    expect(form.get('settings-general-use_radarr')).toBe('false');
    expect(form.get('settings-sonarr-ip')).toBe('10.73.0.11');
    expect(form.get('settings-sonarr-apikey')).toBe('sk');
    expect(form.get('settings-general-serie_default_profile')).toBe('1');
    expect(form.get('languages-enabled')).toBe('en');
    expect(JSON.parse(form.get('languages-profiles')!)[0]).toMatchObject({ profileId: 1, name: 'English', items: [{ language: 'en' }] });
  });

  it('reuses an existing English profile', () => {
    const { form, profileId } = bazarrForm({
      preset: {},
      login: { username: 'admin', password: 'pw' },
      profiles: [{ profileId: 3, name: 'English', items: [{ id: 1, language: 'en' }] }],
    });
    expect(profileId).toBe(3);
    expect(form.has('languages-profiles')).toBe(false);
  });
});

describe('prowlarr', () => {
  it('adds preset indexers from the schema, tagging FlareSolverr ones, and reports failures', async () => {
    const posted: any[] = [];
    const f = fakeFetch({
      'GET /api/v1/indexer': () => [{ id: 1, definitionName: 'yts' }],
      'GET /api/v1/indexer/schema': () => [
        { definitionName: '1337x', name: '1337x', fields: [{ name: 'definitionFile', value: '1337x' }], presets: [], tags: [] },
        { definitionName: 'nyaasi', name: 'Nyaa', fields: [], presets: [], tags: [] },
        { definitionName: 'Knaben', name: 'Knaben', fields: [], presets: [], tags: [] },
      ],
      'GET /api/v1/appprofile': () => [{ id: 5, name: 'Standard' }],
      'POST /api/v1/indexer': ({ body }) => {
        if (body.definitionName === 'nyaasi') throw new Error('Unable to connect to indexer');
        posted.push(body);
        return { ...body, id: 9 };
      },
    });
    const c = client('http://prowlarr/api/v1', {}, f);
    const detail = await addIndexers(
      c,
      [
        { name: '1337x', definitionName: '1337x', needsFlareSolverr: true },
        { name: 'Nyaa.si', definitionName: 'nyaasi', needsFlareSolverr: false },
        { name: 'Knaben', definitionName: 'knaben', needsFlareSolverr: false },
        { name: 'YTS', definitionName: 'yts', needsFlareSolverr: false },
        { name: 'Gone', definitionName: 'gone', needsFlareSolverr: false },
      ],
      7,
    );
    expect(posted.map((p) => [p.name, p.tags, p.appProfileId, p.enable, 'presets' in p])).toEqual([
      ['1337x', [7], 5, true, false],
      ['Knaben', [], 5, true, false],
    ]);
    expect(detail).toMatch(/3 of 5 indexers in place/);
    expect(detail).toMatch(/Nyaa\.si \(Unable to connect/);
    expect(detail).toMatch(/Gone \(no longer in Prowlarr\)/);
  });

  it('links an app with fullSync from the application schema', async () => {
    let saved: any;
    const f = fakeFetch({
      'GET /api/v1/applications': () => [],
      'GET /api/v1/applications/schema': () => [
        { implementation: 'Sonarr', configContract: 'SonarrSettings', syncLevel: 'addOnly', presets: [], fields: ['prowlarrUrl', 'baseUrl', 'apiKey', 'syncCategories'].map((name) => ({ name, value: name === 'syncCategories' ? [5000] : null })) },
      ],
      'POST /api/v1/applications': ({ body }) => (saved = body),
    });
    await ensureApplication(client('http://prowlarr/api/v1', {}, f), 'Sonarr', { prowlarrUrl: 'http://10.73.0.2:9696', baseUrl: 'http://10.73.0.11:8989', apiKey: 'k' });
    const v = Object.fromEntries(saved.fields.map((x: any) => [x.name, x.value]));
    expect(saved.syncLevel).toBe('fullSync');
    expect(v).toEqual({ prowlarrUrl: 'http://10.73.0.2:9696', baseUrl: 'http://10.73.0.11:8989', apiKey: 'k', syncCategories: [5000] });
  });
});
