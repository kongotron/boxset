import { pbkdf2Sync, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

/** "scrypt$N$r$p$salt$hash" with base64 salt and hash. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, n, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = scryptSync(password, Buffer.from(salt, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 256 * Number(n) * Number(r) + 1024 * 1024,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * qBittorrent's WebUI\Password_PBKDF2 value (src/base/utils/password.cpp): PBKDF2-HMAC-SHA512,
 * 100000 iterations, 16 byte salt, 64 byte key, "base64(salt):base64(key)".
 */
export function qbittorrentHash(password: string, salt: Buffer = randomBytes(16)): string {
  const key = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, 100000, 64, 'sha512');
  return `${salt.toString('base64')}:${key.toString('base64')}`;
}

export function verifyQbittorrentHash(password: string, value: string): boolean {
  const [salt, key] = value.split(':');
  const actual = pbkdf2Sync(Buffer.from(password, 'utf8'), Buffer.from(salt, 'base64'), 100000, 64, 'sha512');
  return timingSafeEqual(actual, Buffer.from(key, 'base64'));
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/** Letters and digits only, so it survives env files, YAML and form posts unquoted. */
export function randomSecret(length = 20): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}
