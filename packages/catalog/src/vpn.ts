import type { VpnField, VpnProvider } from './types.ts';

const wgKey: VpnField = { key: 'WIREGUARD_PRIVATE_KEY', label: 'WireGuard private key', secret: true, placeholder: 'wOEI9rqqbDwnN8/Bpp22sVz48T71vJ4fYmFWujulwUU=' };
const wgAddr: VpnField = { key: 'WIREGUARD_ADDRESSES', label: 'WireGuard address', secret: false, placeholder: '10.64.222.21/32' };
const wgPsk: VpnField = { key: 'WIREGUARD_PRESHARED_KEY', label: 'WireGuard preshared key', secret: true };
const ovpnUser: VpnField = { key: 'OPENVPN_USER', label: 'OpenVPN username', secret: false };
const ovpnPass: VpnField = { key: 'OPENVPN_PASSWORD', label: 'OpenVPN password', secret: true };

// gluetun's provider ids (VPN_SERVICE_PROVIDER). Only the ones whose setup is a couple of
// fields; anything else can still be configured by hand in vpn.env.
export const VPN_PROVIDERS: VpnProvider[] = [
  {
    id: 'mullvad',
    name: 'Mullvad',
    types: ['wireguard'],
    fields: { wireguard: [wgKey, wgAddr] },
    help: 'Mullvad account > WireGuard configuration > generate a key, download one Linux config file. PrivateKey and Address are in it.',
  },
  {
    id: 'protonvpn',
    name: 'Proton VPN',
    types: ['wireguard', 'openvpn'],
    fields: { wireguard: [wgKey], openvpn: [ovpnUser, ovpnPass] },
    help: 'account.protonvpn.com > Downloads > WireGuard configuration (turn on NAT-PMP for port forwarding). For OpenVPN use the OpenVPN/IKEv2 username, not your email.',
  },
  {
    id: 'nordvpn',
    name: 'NordVPN',
    types: ['wireguard', 'openvpn'],
    fields: { wireguard: [wgKey], openvpn: [ovpnUser, ovpnPass] },
    help: 'Nord Account > NordVPN > Manual setup gives service credentials (OpenVPN). The WireGuard key needs their API; OpenVPN is simpler.',
  },
  {
    id: 'surfshark',
    name: 'Surfshark',
    types: ['wireguard', 'openvpn'],
    fields: { wireguard: [wgKey, wgAddr], openvpn: [ovpnUser, ovpnPass] },
    help: 'Surfshark > VPN > Manual setup > Router > WireGuard: generate a key pair. OpenVPN credentials are on the same page.',
  },
  {
    id: 'private internet access',
    name: 'Private Internet Access',
    types: ['openvpn'],
    fields: { openvpn: [ovpnUser, ovpnPass] },
    help: 'Your normal PIA username (p1234567) and password.',
  },
  {
    id: 'windscribe',
    name: 'Windscribe',
    types: ['wireguard', 'openvpn'],
    fields: { wireguard: [wgKey, wgAddr, wgPsk], openvpn: [ovpnUser, ovpnPass] },
    help: 'windscribe.com > Config generators > WireGuard (or OpenVPN for credentials).',
  },
  {
    id: 'airvpn',
    name: 'AirVPN',
    types: ['wireguard'],
    fields: { wireguard: [wgKey, wgAddr, wgPsk] },
    help: 'Client Area > Config Generator > WireGuard. Key, preshared key and address are in the file.',
  },
  {
    id: 'ivpn',
    name: 'IVPN',
    types: ['wireguard', 'openvpn'],
    fields: { wireguard: [wgKey, wgAddr], openvpn: [ovpnUser] },
    help: 'IVPN account > WireGuard > add a key. OpenVPN uses your account id as the username.',
  },
];

export function getVpnProvider(id: string): VpnProvider {
  const p = VPN_PROVIDERS.find((v) => v.id === id);
  if (!p) throw new Error(`Unknown VPN provider "${id}"`);
  return p;
}

/** The fields to ask for, or [] if the provider/type pair is not offered. */
export function vpnFields(providerId: string, type: 'wireguard' | 'openvpn'): VpnField[] {
  return getVpnProvider(providerId).fields[type] ?? [];
}
