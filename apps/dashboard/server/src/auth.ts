import { existsSync } from 'node:fs';
import { hashPassword, randomSecret, randomToken, verifyPassword } from './crypto.ts';
import { readJson, writeJson } from './fsx.ts';

export const SESSION_COOKIE = 'boxset_session';
const SESSION_TTL_MS = 30 * 24 * 3600_000;
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;

/** Single dashboard password (scrypt hash in auth.json) and in-memory sessions. */
export class Auth {
  private readonly file: string;
  private readonly sessions = new Map<string, number>();
  private readonly failures = new Map<string, { count: number; resetAt: number }>();
  private readonly now: () => number;

  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
  }

  /** Makes up a password if none was ever stored, and returns it so it can be logged once. */
  ensurePassword(): string | null {
    const stored = readJson<{ hash?: string | null }>(this.file, {});
    if (existsSync(this.file) && stored.hash) return null;
    const password = randomSecret(16);
    writeJson(this.file, { hash: hashPassword(password) }, 0o600);
    return password;
  }

  /** null = allowed to try; otherwise seconds to wait. */
  blockedFor(ip: string): number | null {
    const f = this.failures.get(ip);
    if (!f || f.resetAt <= this.now()) return null;
    return f.count >= MAX_FAILURES ? Math.ceil((f.resetAt - this.now()) / 1000) : null;
  }

  login(password: string, ip: string): string | null {
    const stored = readJson<{ hash?: string | null }>(this.file, {});
    if (stored.hash && typeof password === 'string' && verifyPassword(password, stored.hash)) {
      this.failures.delete(ip);
      const token = randomToken();
      this.sessions.set(token, this.now() + SESSION_TTL_MS);
      return token;
    }
    const f = this.failures.get(ip);
    if (!f || f.resetAt <= this.now()) this.failures.set(ip, { count: 1, resetAt: this.now() + WINDOW_MS });
    else f.count += 1;
    return null;
  }

  valid(token: string | undefined): boolean {
    if (!token) return false;
    const exp = this.sessions.get(token);
    if (!exp) return false;
    if (exp <= this.now()) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  logout(token: string | undefined): void {
    if (token) this.sessions.delete(token);
  }
}
