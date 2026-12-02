import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { envLine, parseEnv } from '../src/envfile.ts';
import { gluetunStatus, readEnvFile, rewriteVpnEnv, validateVpnUpdate, writeVpnEnv } from '../src/vpn.ts';
import { fakeFetch, tempInstall } from './helpers.ts';

const existing = parseEnv(
  [
    "VPN_SERVICE_PROVIDER='mullvad'",
    "VPN_TYPE='wireguard'",
    "WIREGUARD_PRIVATE_KEY='old+key/abc='",
    "WIREGUARD_ADDRESSES='10.64.1.2/32'",
    "SERVER_CITIES='London'",
  ].join('\n'),
);

describe('vpn.env', () => {
  it('keeps stored secrets when the value is blank and replaces given ones', () => {
    const out = parseEnv(rewriteVpnEnv(existing, { provider: 'mullvad', type: 'wireguard', countries: 'Netherlands, Sweden', values: { WIREGUARD_PRIVATE_KEY: '', WIREGUARD_ADDRESSES: '10.64.9.9/32' } }));
    expect(out.get('WIREGUARD_PRIVATE_KEY')).toBe('old+key/abc=');
    expect(out.get('WIREGUARD_ADDRESSES')).toBe('10.64.9.9/32');
    expect(out.get('SERVER_COUNTRIES')).toBe('Netherlands,Sweden');
    expect(out.get('SERVER_CITIES')).toBe('London'); // hand-added, kept
  });

  it('drops fields the new provider/type does not use', () => {
    const out = parseEnv(rewriteVpnEnv(existing, { provider: 'nordvpn', type: 'openvpn', countries: '', values: { OPENVPN_USER: 'u', OPENVPN_PASSWORD: "it's $ecret" } }));
    expect(out.get('VPN_SERVICE_PROVIDER')).toBe('nordvpn');
    expect(out.has('WIREGUARD_PRIVATE_KEY')).toBe(false);
    expect(out.has('SERVER_COUNTRIES')).toBe(false);
    expect(out.get('OPENVPN_PASSWORD')).toBe("it's $ecret");
  });

  it('quotes like the installer', () => {
    expect(envLine('A', 'plain')).toBe("A='plain'");
    expect(envLine('A', `it's "$x" \\`)).toBe('A="it\'s \\"\\$x\\" \\\\"');
    expect(parseEnv(envLine('A', `it's "$x" \\`)).get('A')).toBe(`it's "$x" \\`);
  });

  it('writes the file 600', () => {
    const { paths } = tempInstall();
    writeFileSync(paths.vpnEnv, 'X=1\n', { mode: 0o644 });
    writeVpnEnv(paths.vpnEnv, rewriteVpnEnv(readEnvFile(paths.vpnEnv), { provider: 'mullvad', type: 'wireguard', countries: '', values: { WIREGUARD_PRIVATE_KEY: 'k' } }));
    expect(statSync(paths.vpnEnv).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(paths.installDir, 'vpn.env'), 'utf8')).toContain("WIREGUARD_PRIVATE_KEY='k'");
  });

  it('validates provider, type and countries', () => {
    expect(validateVpnUpdate({ provider: 'nope', type: 'wireguard', countries: '', values: {} })).toHaveLength(1);
    expect(validateVpnUpdate({ provider: 'mullvad', type: 'openvpn', countries: '', values: {} })[0]).toMatch(/not offered/);
    expect(validateVpnUpdate({ provider: 'mullvad', type: 'wireguard', countries: 'UK; rm', values: {} })[0]).toMatch(/countries/);
    expect(validateVpnUpdate({ provider: 'mullvad', type: 'wireguard', countries: '', values: { A: 'a\nB=b' } })[0]).toMatch(/one line/);
  });

  it('reads gluetun status with the API key header', async () => {
    const { config } = tempInstall();
    const seen: string[] = [];
    const f = fakeFetch({
      'GET /v1/vpn/status': () => ({ status: 'running' }),
      'GET /v1/publicip/ip': () => ({ public_ip: '185.1.2.3', country: 'Netherlands' }),
    });
    const spy: typeof fetch = async (input, init) => {
      seen.push(new Headers(init?.headers).get('x-api-key') ?? '');
      return f(input, init);
    };
    const s = await gluetunStatus(config, 'k3y', spy, 'http://gluetun:8000');
    expect(s).toMatchObject({ connected: true, publicIp: '185.1.2.3', country: 'Netherlands', provider: 'mullvad' });
    expect(seen).toEqual(['k3y', 'k3y']);
    const off = await gluetunStatus(config, 'k3y', fakeFetch({ 'GET /v1/vpn/status': () => ({ status: 'stopped' }) }), 'http://gluetun:8000');
    expect(off.connected).toBe(false);
  });
});
