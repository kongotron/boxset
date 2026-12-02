import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { GLUETUN, VPN_PROVIDERS, getVpnProvider, ipOf, vpnFields, type BoxConfig } from '@boxset/catalog';
import { parseEnv, serializeEnv } from './envfile.ts';
import { writeFileAtomic } from './fsx.ts';
import type { VpnStatus } from './types.ts';

export interface VpnUpdate {
  provider: string;
  type: 'wireguard' | 'openvpn';
  countries: string;
  values: Record<string, string>;
}

/** Every key any provider form can set; others in vpn.env were added by hand and are kept. */
const ALL_FIELD_KEYS = new Set(
  VPN_PROVIDERS.flatMap((p) => Object.values(p.fields).flatMap((fields) => (fields ?? []).map((f) => f.key))),
);
const MANAGED = new Set(['VPN_SERVICE_PROVIDER', 'VPN_TYPE', 'SERVER_COUNTRIES', ...ALL_FIELD_KEYS]);

export function readEnvFile(file: string): Map<string, string> {
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : new Map();
}

export function validateVpnUpdate(u: VpnUpdate): string[] {
  const errors: string[] = [];
  const provider = VPN_PROVIDERS.find((p) => p.id === u.provider);
  if (!provider) return [`Unknown VPN provider "${u.provider}".`];
  if (!provider.types.includes(u.type)) errors.push(`${provider.name} is not offered with ${u.type}.`);
  if (u.countries && !/^[A-Za-z ,]+$/.test(u.countries)) errors.push('VPN countries: letters and commas only.');
  for (const [k, v] of Object.entries(u.values ?? {})) {
    if (/[\r\n]/.test(v)) errors.push(`${k} must be one line.`);
  }
  return errors;
}

/**
 * New vpn.env text. A blank value keeps what is stored (secrets are never sent back to the
 * browser, so blank means "unchanged"); fields the new provider/type does not use are dropped.
 */
export function rewriteVpnEnv(existing: Map<string, string>, u: VpnUpdate): string {
  const out = new Map<string, string>();
  out.set('VPN_SERVICE_PROVIDER', u.provider);
  out.set('VPN_TYPE', u.type);
  if (u.countries.trim()) out.set('SERVER_COUNTRIES', u.countries.split(',').map((c) => c.trim()).filter(Boolean).join(','));
  for (const f of vpnFields(u.provider, u.type)) {
    const given = u.values?.[f.key];
    const value = given !== undefined && given !== '' ? given.trim() : (existing.get(f.key) ?? '');
    out.set(f.key, value);
  }
  for (const [k, v] of existing) if (!MANAGED.has(k) && !out.has(k)) out.set(k, v);
  return serializeEnv(out);
}

export function writeVpnEnv(file: string, text: string): void {
  writeFileAtomic(file, text, 0o600);
  chmodSync(file, 0o600);
}

export function vpnConfigView(config: BoxConfig, env: Map<string, string>) {
  const provider = VPN_PROVIDERS.some((p) => p.id === config.vpn.provider) ? config.vpn.provider : VPN_PROVIDERS[0].id;
  const fields: Record<string, { set: boolean }> = {};
  for (const f of vpnFields(provider, getVpnProvider(provider).types.includes(config.vpn.type) ? config.vpn.type : getVpnProvider(provider).types[0])) {
    fields[f.key] = { set: Boolean(env.get(f.key)) };
  }
  return { provider, type: config.vpn.type, countries: config.vpn.countries, fields };
}

/** gluetun control server (v3.40+): every route needs the X-API-Key from .env. */
export async function gluetunStatus(
  config: BoxConfig,
  apiKey: string | undefined,
  doFetch: typeof fetch = fetch,
  base = `http://${ipOf(GLUETUN.id)}:${GLUETUN.controlPort}`,
): Promise<VpnStatus> {
  const status: VpnStatus = { connected: false, publicIp: null, country: null, provider: config.vpn.provider, checkedAt: new Date().toISOString() };
  const headers: Record<string, string> = apiKey ? { 'X-API-Key': apiKey } : {};
  try {
    const vpn = await (await doFetch(`${base}/v1/vpn/status`, { headers, signal: AbortSignal.timeout(5000) })).json() as { status?: string };
    if (vpn.status !== 'running') return status;
    const ip = await (await doFetch(`${base}/v1/publicip/ip`, { headers, signal: AbortSignal.timeout(5000) })).json() as { public_ip?: string; country?: string };
    status.publicIp = ip.public_ip || null;
    status.country = ip.country || null;
    status.connected = Boolean(status.publicIp);
  } catch {
    // unreachable = not connected
  }
  return status;
}
