// qBittorrent WebUI API v2. From the boxset network no login is needed (AuthSubnetWhitelist
// seeded by prepare); the login is a fallback for installs whose config predates boxset.
import { HttpError } from '../http.ts';
import type { Login } from '../secrets.ts';

export class Qbit {
  readonly base: string;
  private readonly login: Login | undefined;
  private readonly doFetch: typeof fetch;
  private cookie: string | null = null;

  constructor(base: string, login?: Login, doFetch: typeof fetch = fetch) {
    this.base = base.replace(/\/+$/, '');
    this.login = login;
    this.doFetch = doFetch;
  }

  private async raw(path: string, form?: Record<string, string>): Promise<Response> {
    const headers: Record<string, string> = { Referer: this.base };
    if (this.cookie) headers.Cookie = this.cookie;
    const init: RequestInit = { headers, signal: AbortSignal.timeout(20000) };
    if (form) {
      init.method = 'POST';
      headers['content-type'] = 'application/x-www-form-urlencoded';
      init.body = new URLSearchParams(form).toString();
    }
    return this.doFetch(this.base + path, init);
  }

  async call(path: string, form?: Record<string, string>): Promise<string> {
    let res = await this.raw(path, form);
    if ((res.status === 401 || res.status === 403) && this.login && !path.includes('auth/login')) {
      await res.arrayBuffer();
      await this.signIn();
      res = await this.raw(path, form);
    }
    const text = await res.text();
    if (!res.ok) throw new HttpError(res.status, text, `qBittorrent ${path}`);
    return text;
  }

  async signIn(): Promise<void> {
    if (!this.login) throw new Error('qBittorrent wants a login');
    const res = await this.raw('/api/v2/auth/login', { username: this.login.username, password: this.login.password });
    const text = await res.text();
    // The cookie is SID (or QBT_SID_<port> on newer builds); keep whatever it sets.
    const cookie = res.headers.getSetCookie?.().map((c) => c.split(';')[0]).join('; ') ?? '';
    if (!res.ok || text.trim() === 'Fails.' || !cookie) throw new Error('qBittorrent rejected the boxset login');
    this.cookie = cookie;
  }

  async json<T>(path: string): Promise<T> {
    return JSON.parse(await this.call(path)) as T;
  }

  version(): Promise<string> {
    return this.call('/api/v2/app/version');
  }

  async setPreferences(prefs: Record<string, unknown>): Promise<void> {
    await this.call('/api/v2/app/setPreferences', { json: JSON.stringify(prefs) });
  }

  async ensureCategories(categories: Array<{ name: string; savePath: string }>): Promise<string[]> {
    const existing = await this.json<Record<string, { name: string; savePath: string }>>('/api/v2/torrents/categories');
    const changed: string[] = [];
    for (const c of categories) {
      const cur = existing[c.name];
      if (cur && cur.savePath.replace(/\/+$/, '') === c.savePath) continue;
      await this.call(cur ? '/api/v2/torrents/editCategory' : '/api/v2/torrents/createCategory', { category: c.name, savePath: c.savePath });
      changed.push(c.name);
    }
    return changed;
  }

  async torrents(): Promise<Array<{ name: string; state: string; hash: string }>> {
    return this.json('/api/v2/torrents/info');
  }
}
