#!/usr/bin/env node
// Turns raw API dumps from a working stack (presets/raw, gitignored) into the preset bundle
// shipped in the dashboard image (presets/boxset-default). Strips ids, credentials, hosts,
// personal tags and host-specific paths so the result is safe to publish and portable.
//
//   node scripts/build-presets.mjs presets/raw presets
//
// Re-export the raw dumps with scripts/export-presets.sh when preferences change.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const NEEDS_OWN_SERVICE = new Set(['whisperai']);

const [rawDir, outRoot] = process.argv.slice(2);
if (!rawDir || !outRoot) {
  console.error('usage: build-presets.mjs <rawDir> <outDir>');
  process.exit(1);
}
const out = join(outRoot, 'boxset-default');
mkdirSync(out, { recursive: true });

const read = (name) => JSON.parse(readFileSync(join(rawDir, name), 'utf8'));
const write = (name, data) => writeFileSync(join(out, name), JSON.stringify(data, null, 2) + '\n');
const omit = (obj, ...keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));

// Tags worth carrying over: they drive release profiles (dual = require dual-audio anime),
// not someone's personal sorting.
const PORTABLE_TAGS = new Set(['anime', 'dual']);

function arrPreset(app, { defaultProfile, extraOmit = [] }) {
  const tags = read(`${app}-tag.json`);
  const tagLabel = new Map(tags.map((t) => [t.id, t.label]));
  const customFormats = read(`${app}-customformat.json`).map((cf) => omit(cf, 'id'));
  const cfName = new Map(read(`${app}-customformat.json`).map((cf) => [cf.id, cf.name]));

  const qualityProfiles = read(`${app}-qualityprofile.json`).map((p) => ({
    ...omit(p, 'id'),
    // Format ids differ per install; the dashboard maps these back by name.
    formatItems: p.formatItems.map((f) => ({ name: cfName.get(f.format) ?? f.name, score: f.score })),
  }));

  const releaseProfiles = read(`${app}-releaseprofile.json`)
    .map((r) => ({ ...omit(r, 'id', 'indexerId'), tags: r.tags.map((t) => tagLabel.get(t)) }))
    .filter((r) => r.tags.every((t) => PORTABLE_TAGS.has(t)));

  const mm = read(`${app}-config_mediamanagement.json`);
  const mediaManagement = {
    ...omit(mm, 'id', 'chownGroup', 'recycleBin', ...extraOmit),
    // One /data mount on one disk: hardlink instead of copying every finished download.
    copyUsingHardlinks: true,
    setPermissionsLinux: false,
    chmodFolder: '775',
  };

  return {
    defaultProfile,
    tags: [...new Set(releaseProfiles.flatMap((r) => r.tags))],
    qualityDefinitions: read(`${app}-qualitydefinition.json`).map((q) => omit(q, 'id')),
    customFormats,
    qualityProfiles,
    naming: omit(read(`${app}-config_naming.json`), 'id'),
    mediaManagement,
    delayProfiles: read(`${app}-delayprofile.json`).map((d) => omit(d, 'id')).filter((d) => d.tags.length === 0),
    releaseProfiles,
  };
}

write('sonarr.json', arrPreset('sonarr', { defaultProfile: 'Prefer - 1080' }));
write('radarr.json', arrPreset('radarr', { defaultProfile: 'Movies - 1080' }));

const lidarrMm = read('lidarr-config_mediamanagement.json');
write('lidarr.json', {
  defaultProfile: 'Standard',
  defaultMetadataProfile: 'Standard',
  qualityDefinitions: read('lidarr-qualitydefinition.json').map((q) => omit(q, 'id')),
  qualityProfiles: read('lidarr-qualityprofile.json').map((p) => ({ ...omit(p, 'id'), formatItems: [] })),
  metadataProfiles: read('lidarr-metadataprofile.json').map((p) => omit(p, 'id')),
  naming: omit(read('lidarr-config_naming.json'), 'id'),
  mediaManagement: { ...omit(lidarrMm, 'id', 'chownGroup', 'recycleBin'), copyUsingHardlinks: true, setPermissionsLinux: false },
});

// Public, working, general-purpose indexers only. Disabled ones were dead from here; adult
// indexers are left for the user to add themselves.
const ADULT = new Set(['ehentai']);
const proxyTags = new Set(read('prowlarr-indexerproxy.json').flatMap((p) => p.tags));
write('prowlarr.json', {
  indexers: read('prowlarr-indexer.json')
    .filter((i) => i.enable && i.privacy === 'public' && !ADULT.has(i.definitionName))
    .map((i) => ({
      name: i.name,
      definitionName: i.definitionName,
      needsFlareSolverr: i.tags.some((t) => proxyTags.has(t)),
    })),
});

const qp = read('qbit-preferences.json');
write('qbittorrent.json', {
  preferences: {
    max_ratio_enabled: qp.max_ratio_enabled,
    max_ratio: qp.max_ratio,
    max_ratio_act: qp.max_ratio_act,
    max_seeding_time_enabled: qp.max_seeding_time_enabled,
    max_seeding_time: qp.max_seeding_time,
    queueing_enabled: qp.queueing_enabled,
    max_active_downloads: qp.max_active_downloads,
    max_active_torrents: qp.max_active_torrents,
    max_active_uploads: qp.max_active_uploads,
    max_connec: qp.max_connec,
    max_uploads: qp.max_uploads,
    dht: qp.dht,
    pex: qp.pex,
    lsd: qp.lsd,
    encryption: qp.encryption,
    preallocate_all: qp.preallocate_all,
    auto_tmm_enabled: true,
    // Paths for the one-mount layout, not the source host's.
    save_path: '/data/torrents',
    temp_path_enabled: true,
    temp_path: '/data/torrents/incomplete',
  },
});

const bz = parse(readFileSync(join(rawDir, 'bazarr-config.yaml'), 'utf8'));
write('bazarr.json', {
  languages: ['en'],
  general: {
    // Providers that need a service of their own (whisperai = a local Whisper server) would
    // only show as broken on a box without it.
    enabled_providers: (bz.general.enabled_providers ?? []).filter((p) => !NEEDS_OWN_SERVICE.has(p)),
    adaptive_searching: bz.general.adaptive_searching,
    upgrade_subs: bz.general.upgrade_subs,
    embedded_subs_show_desired: bz.general.embedded_subs_show_desired,
    minimum_score: bz.general.minimum_score,
    minimum_score_movie: bz.general.minimum_score_movie,
    serie_default_enabled: true,
    movie_default_enabled: true,
  },
  subsync: {
    use_subsync: bz.subsync.use_subsync,
    use_subsync_threshold: bz.subsync.use_subsync_threshold,
    subsync_threshold: bz.subsync.subsync_threshold,
    use_subsync_movie_threshold: bz.subsync.use_subsync_movie_threshold,
    subsync_movie_threshold: bz.subsync.subsync_movie_threshold,
  },
  embeddedsubtitles: { fallback_lang: bz.embeddedsubtitles.fallback_lang, hi_fallback: bz.embeddedsubtitles.hi_fallback },
});

write('manifest.json', {
  name: 'boxset-default',
  description: "Micheal's working setup: 720/1080/4K profiles, anime dual-audio, junk-file blocking, public indexers, English subtitles.",
  source: 'reference stack',
  exported: new Date().toISOString().slice(0, 10),
});
console.log(`wrote ${out}`);
