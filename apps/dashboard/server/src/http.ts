// Small fetch wrapper for talking to the apps. Errors carry the app's own message, which
// is what the setup checklist shows.

export class HttpError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string, what: string) {
    super(`${what}: ${status} ${summarise(body)}`);
    this.status = status;
    this.body = body;
  }
}

/** *arr validation errors are arrays of {propertyName, errorMessage}; show those. */
function summarise(body: string): string {
  try {
    const j = JSON.parse(body);
    if (Array.isArray(j)) return j.map((e) => e.errorMessage ?? e.message ?? JSON.stringify(e)).join('; ').slice(0, 400);
    if (j && typeof j === 'object') return String(j.message ?? j.error ?? body).slice(0, 400);
  } catch {
    // not JSON
  }
  return body.slice(0, 400);
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  json?: unknown;
  form?: URLSearchParams;
  timeoutMs?: number;
}

export interface Client {
  base: string;
  request<T = unknown>(path: string, opts?: RequestOptions): Promise<T>;
  get<T = unknown>(path: string, query?: RequestOptions['query']): Promise<T>;
  post<T = unknown>(path: string, json?: unknown, query?: RequestOptions['query']): Promise<T>;
  put<T = unknown>(path: string, json?: unknown, query?: RequestOptions['query']): Promise<T>;
}

export function client(base: string, defaults: { headers?: Record<string, string>; timeoutMs?: number } = {}, doFetch: typeof fetch = fetch): Client {
  const root = base.replace(/\/+$/, '');
  async function req<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const url = new URL(root + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { accept: 'application/json', ...defaults.headers, ...opts.headers };
    let body: string | undefined;
    if (opts.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = opts.form.toString();
    }
    const method = opts.method ?? (body !== undefined ? 'POST' : 'GET');
    const res = await doFetch(url, { method, headers, body, signal: AbortSignal.timeout(opts.timeoutMs ?? defaults.timeoutMs ?? 30000) });
    const text = await res.text();
    if (!res.ok) throw new HttpError(res.status, text, `${method} ${url.pathname}`);
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  }
  return {
    base: root,
    request: req,
    get: (path, query) => req(path, { query }),
    post: (path, json, query) => req(path, { method: 'POST', json, query }),
    put: (path, json, query) => req(path, { method: 'PUT', json, query }),
  };
}

export async function probe(url: string, timeoutMs = 5000, doFetch: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    await res.arrayBuffer().catch(() => {});
    // Anything but a server error means the app is up (401/302 for apps behind a login).
    return res.status > 0 && res.status < 500;
  } catch {
    return false;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
