import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultConfig, type BoxConfig } from '@boxset/catalog';
import { getPaths, type Paths } from '../src/paths.ts';

/** A throwaway install dir with boxset.json written, like the installer leaves it. */
export function tempInstall(overrides: Partial<BoxConfig> = {}): { paths: Paths; config: BoxConfig; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'boxset-test-'));
  const config: BoxConfig = { ...defaultConfig(), installDir: join(root, 'opt'), dataDir: join(root, 'media'), ...overrides };
  const paths = getPaths({
    BOXSET_DIR: config.installDir,
    BOXSET_DATA: join(root, 'data'),
    BOXSET_PRESETS: resolve(import.meta.dirname, '../../../../presets'),
    BOXSET_UI: join(root, 'ui'),
  });
  mkdirSync(paths.installDir, { recursive: true });
  mkdirSync(paths.dataDir, { recursive: true });
  writeFileSync(paths.boxsetJson, JSON.stringify(config, null, 2));
  return { paths, config, root };
}

type Handler = (req: { method: string; path: string; query: URLSearchParams; body: any }) => unknown | Promise<unknown>;

/** fetch replacement routing "METHOD /path" (path without query) to handlers. */
export function fakeFetch(routes: Record<string, Handler>, calls: string[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push(`${method} ${url.pathname}`);
    let body: any = init?.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        body = new URLSearchParams(body);
      }
    }
    const key = Object.keys(routes).find((k) => {
      const [m, p] = k.split(' ');
      if (m !== method) return false;
      const re = new RegExp('^' + p.replace(/:\w+/g, '[^/]+') + '$');
      return re.test(url.pathname);
    });
    if (!key) return new Response(`no route ${method} ${url.pathname}`, { status: 404 });
    try {
      const out = await routes[key]({ method, path: url.pathname, query: url.searchParams, body });
      if (out instanceof Response) return out;
      return new Response(out === undefined ? '' : JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
    } catch (err) {
      return new Response(JSON.stringify([{ errorMessage: String((err as Error).message) }]), { status: 400 });
    }
  }) as typeof fetch;
}
