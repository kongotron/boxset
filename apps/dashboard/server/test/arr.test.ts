import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { client } from '../src/http.ts';
import { buildQualityProfile, ensureQbitClient, ensureRootFolder, importArrPreset, importableMetadataProfiles, setArrAuth, setArrRegion, type ArrPreset } from '../src/wiring/arr.ts';
import { fakeArr } from './fake-arr.ts';

const sonarrPreset = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../presets/boxset-default/sonarr.json'), 'utf8')) as ArrPreset;

describe('arr preset import', () => {
  it('never imports Lidarr\'s reserved None metadata profile (the shipped preset has one)', () => {
    const lidarr = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../presets/boxset-default/lidarr.json'), 'utf8')) as ArrPreset;
    expect(lidarr.metadataProfiles?.some((p) => p.name === 'None')).toBe(true);
    const names = importableMetadataProfiles(lidarr).map((p) => p.name);
    expect(names).not.toContain('None');
    expect(names.length).toBe((lidarr.metadataProfiles?.length ?? 0) - 1);
  });

  it('maps custom format names in profiles to this install\'s ids', () => {
    const body = buildQualityProfile(
      { name: 'P', formatItems: [{ name: 'Junk', score: -10000 }, { name: 'Gone', score: 5 }] },
      [{ id: 7, name: 'Other' }, { id: 42, name: 'junk' }],
      { id: 3, name: 'Any', minUpgradeFormatScore: 0, language: { id: 1 } },
    );
    expect(body.formatItems).toEqual([
      { format: 7, name: 'Other', score: 0 },
      { format: 42, name: 'junk', score: -10000 },
    ]);
    expect(body.id).toBeUndefined();
    expect(body.minUpgradeFormatScore).toBe(1);
    expect(body.language).toEqual({ id: 1 });
  });

  it('imports the shipped Sonarr preset into a fresh install, twice without duplicates', async () => {
    const arr = fakeArr({ customFormats: [{ id: 7, name: 'Already Here', specifications: [] }] });
    const c = client('http://sonarr:8989/api/v3', {}, arr.fetch);

    const summary = await importArrPreset(c, sonarrPreset);
    expect(summary).toMatch(/custom formats/);

    const junk = arr.db.customformat.find((f) => f.name === 'Junk / Executable Files')!;
    expect(junk.id).not.toBe(7);
    expect(arr.db.customformat).toHaveLength(sonarrPreset.customFormats!.length + 1);
    expect(arr.db.qualityprofile.map((p) => p.name)).toEqual(expect.arrayContaining(sonarrPreset.qualityProfiles!.map((p) => p.name)));
    for (const p of arr.db.qualityprofile) {
      // Every profile scores every format on this install: the preset's ones plus the one already there.
      expect(p.formatItems.map((f: { format: number }) => f.format).sort()).toEqual(arr.db.customformat.map((f) => f.id).sort());
    }
    const prefer = arr.db.qualityprofile.find((p) => p.name === 'Prefer - 1080')!;
    expect(prefer.formatItems.find((f: { format: number }) => f.format === junk.id).score).toBe(-10000);

    const dual = arr.db.tag.find((t) => t.label === 'dual')!;
    const rp = arr.db.releaseprofile.find((r) => r.name === 'Dual Audio Anime')!;
    expect(rp.tags).toEqual([dual.id]);
    expect(arr.db.naming.standardEpisodeFormat).toBe(sonarrPreset.naming!.standardEpisodeFormat);
    expect(arr.db.mediamanagement.copyUsingHardlinks).toBe(true);
    expect(arr.db.delayprofile[0]).toMatchObject({ id: 1, preferredProtocol: 'torrent', torrentDelay: 30, tags: [] });
    expect(arr.db.qualitydefinition.find((d) => d.quality.name === 'HDTV-720p')!.maxSize).not.toBe(100);

    const counts = () => [arr.db.customformat.length, arr.db.qualityprofile.length, arr.db.releaseprofile.length, arr.db.tag.length];
    const before = counts();
    await importArrPreset(c, sonarrPreset);
    expect(counts()).toEqual(before);
  });

  it('removes the built-in profiles the preset does not use, unless something uses them, and sets root folder defaults', async () => {
    const stock = (id: number, name: string) => ({ id, name, upgradeAllowed: true, cutoff: 1, items: [], minFormatScore: 0, cutoffFormatScore: 0, minUpgradeFormatScore: 1, formatItems: [] });
    const arr = fakeArr({ profiles: [stock(1, 'Any'), stock(2, 'SD'), stock(3, 'HD-720p'), stock(4, 'Ultra-HD')] });
    // A Lidarr-style root folder that still points at a built-in profile.
    arr.db.rootfolder.push({ id: 50, path: '/data/media/music', defaultQualityProfileId: 4 });
    const c = client('http://sonarr:8989/api/v3', {}, arr.fetch);
    const summary = await importArrPreset(c, sonarrPreset);
    const names = arr.db.qualityprofile.map((p) => p.name);
    expect(names).toContain('Any'); // in the preset
    expect(names).not.toContain('SD');
    expect(names).not.toContain('HD-720p');
    expect(names).not.toContain('Ultra-HD'); // no longer the root folder default
    const def = arr.db.qualityprofile.find((p) => p.name === sonarrPreset.defaultProfile)!;
    expect(arr.db.rootfolder[0].defaultQualityProfileId).toBe(def.id);
    expect(summary).toMatch(/removed unused built-in profiles SD, HD-720p, Ultra-HD/);
  });

  it('sets day-first dates and film ratings from the country, and leaves the US alone', async () => {
    const arr = fakeArr();
    const c = client('http://radarr:7878/api/v3', {}, arr.fetch);
    expect(await setArrRegion(c, 'IE')).toBe('day-first dates, IE film ratings');
    expect(arr.db.ui).toMatchObject({ shortDateFormat: 'DD MMM YYYY', calendarWeekColumnHeader: 'ddd DD/MM', timeFormat: 'h(:mm)a' });
    expect(arr.db.metadata.certificationCountry).toBe('ie');
    const us = fakeArr();
    expect(await setArrRegion(client('http://radarr:7878/api/v3', {}, us.fetch), 'US')).toBe('US dates, US film ratings');
    expect(us.db.ui.shortDateFormat).toBe('MMM D YYYY');
  });

  it('sets forms auth, root folder and the qBittorrent client idempotently', async () => {
    const arr = fakeArr();
    const c = client('http://sonarr:8989/api/v3', {}, arr.fetch);
    await setArrAuth(c, { username: 'admin', password: 'pw' });
    expect(arr.db.host).toMatchObject({ authenticationMethod: 'forms', authenticationRequired: 'enabled', username: 'admin', password: 'pw', passwordConfirmation: 'pw' });

    await ensureRootFolder(c, 'sonarr', '/data/media/tv');
    await ensureRootFolder(c, 'sonarr', '/data/media/tv/');
    expect(arr.db.rootfolder).toHaveLength(1);

    const login = { username: 'admin', password: 'q' };
    await ensureQbitClient(c, { host: '10.73.0.2', port: 8080, category: 'tv', login });
    await ensureQbitClient(c, { host: '10.73.0.2', port: 8080, category: 'tv', login });
    expect(arr.db.downloadclient).toHaveLength(1);
    const dc = arr.db.downloadclient[0];
    const field = (n: string) => dc.fields.find((f: { name: string }) => f.name === n).value;
    expect(dc).toMatchObject({ enable: true, name: 'qBittorrent', implementation: 'QBittorrent' });
    expect(dc.presets).toBeUndefined();
    expect([field('host'), field('port'), field('tvCategory'), field('username'), field('tvImportedCategory')]).toEqual(['10.73.0.2', 8080, 'tv', 'admin', null]);
  });
});
