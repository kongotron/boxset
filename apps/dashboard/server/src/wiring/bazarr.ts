// Bazarr 1.5+: settings are saved by POSTing the web UI's form to /api/system/settings.
// Keys are "settings-<section>-<option>"; list values repeat the key; language profiles go
// as one JSON string in "languages-profiles" (bazarr/api/system/settings.py, app/config.py).
import type { Client } from '../http.ts';
import type { Login } from '../secrets.ts';

type Obj = Record<string, any>;

export interface BazarrPreset {
  languages?: string[];
  general?: Record<string, unknown>;
  subsync?: Record<string, unknown>;
  embeddedsubtitles?: Record<string, unknown>;
}

export interface ArrLink {
  host: string;
  port: number;
  apiKey: string;
}

export function bazarrForm(opts: {
  preset: BazarrPreset;
  login: Login;
  sonarr?: ArrLink;
  radarr?: ArrLink;
  profiles: Obj[];
}): { form: URLSearchParams; profileId: number } {
  const form = new URLSearchParams();
  const set = (section: string, key: string, value: unknown) => {
    if (Array.isArray(value)) {
      if (!value.length) form.append(`settings-${section}-${key}`, '');
      for (const v of value) form.append(`settings-${section}-${key}`, String(v));
    } else {
      form.append(`settings-${section}-${key}`, String(value));
    }
  };

  const lang = opts.preset.languages?.[0] ?? 'en';
  form.append('languages-enabled', lang);
  let profile = opts.profiles.find((p) => p.items?.length === 1 && p.items[0].language === lang);
  const profiles = [...opts.profiles];
  if (!profile) {
    const id = Math.max(0, ...profiles.map((p) => Number(p.profileId) || 0)) + 1;
    profile = {
      profileId: id,
      name: lang === 'en' ? 'English' : lang,
      cutoff: null,
      // Reference stack default: subtitles in this language, skipped when the audio already is.
      items: [{ id: 1, language: lang, audio_exclude: 'True', audio_only_include: 'False', hi: 'False', forced: 'False' }],
      mustContain: [],
      mustNotContain: [],
      originalFormat: 0,
      tag: null,
    };
    profiles.push(profile);
    form.append('languages-profiles', JSON.stringify(profiles));
  }
  const profileId = Number(profile.profileId);

  for (const [k, v] of Object.entries(opts.preset.general ?? {})) set('general', k, v);
  set('general', 'serie_default_profile', profileId);
  set('general', 'movie_default_profile', profileId);
  for (const [k, v] of Object.entries(opts.preset.subsync ?? {})) set('subsync', k, v);
  for (const [k, v] of Object.entries(opts.preset.embeddedsubtitles ?? {})) set('embeddedsubtitles', k, v);

  for (const [name, link] of [['sonarr', opts.sonarr], ['radarr', opts.radarr]] as const) {
    set('general', `use_${name}`, Boolean(link));
    if (!link) continue;
    set(name, 'ip', link.host);
    set(name, 'port', link.port);
    set(name, 'base_url', '/');
    set(name, 'ssl', false);
    set(name, 'apikey', link.apiKey);
  }

  set('auth', 'type', 'form');
  set('auth', 'username', opts.login.username);
  set('auth', 'password', opts.login.password);
  return { form, profileId };
}

export async function wireBazarr(c: Client, opts: Omit<Parameters<typeof bazarrForm>[0], 'profiles'>): Promise<string> {
  const profiles = await c.get<Obj[]>('/api/system/languages/profiles');
  // Bazarr stores md5(password); sending the same plain password again stores the same hash.
  const { form, profileId } = bazarrForm({ ...opts, profiles });
  await c.request('/api/system/settings', { method: 'POST', form });
  const linked = [opts.sonarr && 'Sonarr', opts.radarr && 'Radarr'].filter(Boolean).join(' and ');
  return `${linked ? `Linked to ${linked}, ` : ''}language profile ${profileId} as default, ${(opts.preset.general?.enabled_providers as string[] | undefined)?.length ?? 0} providers`;
}
