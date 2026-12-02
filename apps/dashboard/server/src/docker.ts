import { execFile } from 'node:child_process';
import { request } from 'node:http';
import type { Paths } from './paths.ts';

export interface ContainerSummary {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Status: string;
  Labels: Record<string, string>;
}

export interface ContainerInspect {
  Id: string;
  Name: string;
  State: {
    Status: string;
    Running: boolean;
    Restarting: boolean;
    StartedAt: string;
    Health?: { Status: string };
  };
  Config: { Labels: Record<string, string>; Tty?: boolean };
  HostConfig?: { NetworkMode?: string };
}

export interface ContainerStats {
  cpuPercent: number | null;
  memMB: number | null;
}

/** Minimal Docker Engine API client over the unix socket. */
export class Docker {
  readonly socketPath: string;

  constructor(socketPath = process.env.DOCKER_SOCKET ?? '/var/run/docker.sock') {
    this.socketPath = socketPath;
  }

  raw(method: string, path: string, timeoutMs = 15000): Promise<{ status: number; body: Buffer }> {
    return new Promise((resolve, reject) => {
      const req = request({ socketPath: this.socketPath, path, method, headers: { host: 'docker' } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error(`docker ${method} ${path} timed out`)));
      req.on('error', reject);
      req.end();
    });
  }

  async json<T>(method: string, path: string, timeoutMs?: number): Promise<T> {
    const r = await this.raw(method, path, timeoutMs);
    if (r.status >= 400) throw new Error(`docker ${method} ${path}: ${r.status} ${r.body.toString().slice(0, 200)}`);
    return (r.body.length ? JSON.parse(r.body.toString()) : null) as T;
  }

  /** Every container compose created for boxset, keyed by its boxset.app label. */
  async containers(): Promise<Map<string, ContainerSummary>> {
    const filters = encodeURIComponent(JSON.stringify({ label: ['boxset.app'] }));
    const list = await this.json<ContainerSummary[]>('GET', `/containers/json?all=true&filters=${filters}`);
    return new Map(list.map((c) => [c.Labels['boxset.app'], c]));
  }

  inspect(id: string): Promise<ContainerInspect> {
    return this.json<ContainerInspect>('GET', `/containers/${encodeURIComponent(id)}/json`);
  }

  async stats(id: string): Promise<ContainerStats> {
    // stream=false without one-shot waits for a second sample, so precpu is filled in.
    const s = await this.json<DockerStats>('GET', `/containers/${encodeURIComponent(id)}/stats?stream=false`, 20000);
    return computeStats(s);
  }

  async logs(id: string, lines: number): Promise<string[]> {
    const info = await this.inspect(id);
    const r = await this.raw('GET', `/containers/${encodeURIComponent(id)}/logs?stdout=true&stderr=true&tail=${lines}`);
    if (r.status >= 400) throw new Error(`docker logs: ${r.status}`);
    const text = info.Config.Tty ? r.body.toString('utf8') : demuxLogs(r.body);
    return text.split(/\r?\n/).filter((l, i, all) => l !== '' || i < all.length - 1);
  }

  async action(id: string, action: 'start' | 'stop' | 'restart'): Promise<void> {
    const r = await this.raw('POST', `/containers/${encodeURIComponent(id)}/${action}`, 60000);
    // 304 = already started/stopped.
    if (r.status >= 400) throw new Error(`docker ${action}: ${r.status} ${r.body.toString().slice(0, 200)}`);
  }
}

interface DockerStats {
  cpu_stats?: { cpu_usage?: { total_usage?: number; percpu_usage?: number[] }; system_cpu_usage?: number; online_cpus?: number };
  precpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number };
  memory_stats?: { usage?: number; stats?: Record<string, number> };
}

export function computeStats(s: DockerStats): ContainerStats {
  let cpuPercent: number | null = null;
  const cpu = s.cpu_stats;
  const pre = s.precpu_stats;
  if (cpu?.cpu_usage?.total_usage !== undefined && pre?.cpu_usage?.total_usage !== undefined && cpu.system_cpu_usage && pre.system_cpu_usage) {
    const cpuDelta = cpu.cpu_usage.total_usage - pre.cpu_usage.total_usage;
    const sysDelta = cpu.system_cpu_usage - pre.system_cpu_usage;
    const cpus = cpu.online_cpus ?? cpu.cpu_usage.percpu_usage?.length ?? 1;
    if (sysDelta > 0 && cpuDelta >= 0) cpuPercent = Math.round((cpuDelta / sysDelta) * cpus * 1000) / 10;
  }
  let memMB: number | null = null;
  const mem = s.memory_stats;
  if (mem?.usage !== undefined) {
    // Same as `docker stats`: page cache does not count.
    const cache = mem.stats?.inactive_file ?? mem.stats?.total_inactive_file ?? 0;
    memMB = Math.round(((mem.usage - cache) / 1048576) * 10) / 10;
  }
  return { cpuPercent, memMB };
}

/** Docker multiplexes stdout/stderr with an 8 byte header per frame when there is no TTY. */
export function demuxLogs(buf: Buffer): string {
  const out: Buffer[] = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const type = buf[i];
    const size = buf.readUInt32BE(i + 4);
    if (type > 2 || i + 8 + size > buf.length) return buf.toString('utf8');
    out.push(buf.subarray(i + 8, i + 8 + size));
    i += 8 + size;
  }
  return Buffer.concat(out).toString('utf8');
}

export interface ComposeResult {
  ok: boolean;
  output: string;
}

/** Runs `docker compose` against the generated file, one command at a time. */
export class Compose {
  private readonly paths: Paths;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(paths: Paths) {
    this.paths = paths;
  }

  run(args: string[], timeoutMs = 30 * 60_000): Promise<ComposeResult> {
    const next = this.queue.then(() => this.exec(args, timeoutMs));
    this.queue = next.catch(() => {});
    return next;
  }

  private exec(args: string[], timeoutMs: number): Promise<ComposeResult> {
    const full = ['compose', '-f', this.paths.compose, '--env-file', this.paths.env, '-p', 'boxset', ...args];
    return new Promise((resolve) => {
      execFile('docker', full, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, cwd: this.paths.installDir }, (err, stdout, stderr) => {
        const output = `${stdout}${stderr}`.trim();
        resolve({ ok: !err, output: err && !output ? String(err.message) : output });
      });
    });
  }
}
