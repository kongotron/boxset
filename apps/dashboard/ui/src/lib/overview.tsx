import { createContext, useContext, type ReactNode } from 'react';
import { useQuery, type Query } from './useQuery';
import type { Overview } from './types';

export interface Problem {
  key: string;
  tone: 'bad' | 'warn';
  what: string;
  why: string;
  to: string;
}

const Ctx = createContext<Query<Overview> | null>(null);

/** One /api/overview poll for the whole app (15 s while the tab is visible). */
export function OverviewProvider({ children }: { children: ReactNode }) {
  const q = useQuery<Overview>('/overview', { pollMs: 15_000 });
  return <Ctx.Provider value={q}>{children}</Ctx.Provider>;
}

export function useOverview() {
  const c = useContext(Ctx);
  if (!c) throw new Error('OverviewProvider missing');
  return c;
}

/** Everything that needs a person's attention, worst first, in plain words. */
export function problems(o: Overview): Problem[] {
  const out: Problem[] = [];
  if (o.vpn && !o.vpn.connected)
    out.push({
      key: 'vpn',
      tone: 'bad',
      what: 'The VPN is not connected',
      why: 'Downloads are paused until it is back. boxset keeps trying on its own.',
      to: '/vpn',
    });
  for (const d of o.disk) {
    if (d.percent >= 90)
      out.push({ key: `disk-${d.path}`, tone: 'bad', what: `${d.label} disk is ${Math.round(d.percent)}% full`, why: 'New downloads will fail when it fills up.', to: '/storage' });
    else if (d.percent >= 80)
      out.push({ key: `disk-${d.path}`, tone: 'warn', what: `${d.label} disk is ${Math.round(d.percent)}% full`, why: 'Worth tidying up soon.', to: '/storage' });
  }
  const vpnDown = !!o.vpn && !o.vpn.connected;
  for (const a of o.apps) {
    // The VPN container's own warnings repeat the "VPN is not connected" line above.
    if (vpnDown && a.id === 'gluetun' && a.state === 'running') continue;
    if (a.state === 'unhealthy' || a.state === 'missing')
      out.push({ key: `app-${a.id}`, tone: 'bad', what: `${a.name} ${a.state === 'missing' ? 'is missing' : 'is unhealthy'}`, why: a.warnings[0] ?? 'Try restarting it from the Apps page.', to: `/apps#${a.id}` });
    else if (a.state === 'stopped')
      out.push({ key: `app-${a.id}`, tone: 'warn', what: `${a.name} is stopped`, why: 'Start it again from the Apps page if you did not mean to stop it.', to: `/apps#${a.id}` });
    else if (a.state === 'restarting')
      out.push({ key: `app-${a.id}`, tone: 'warn', what: `${a.name} keeps restarting`, why: 'Its logs usually say why.', to: `/apps#${a.id}` });
    else if (a.healthy === false || a.warnings.length)
      out.push({ key: `app-${a.id}`, tone: 'warn', what: `${a.name} has ${a.warnings.length === 1 ? 'a warning' : a.warnings.length ? `${a.warnings.length} warnings` : 'stopped answering'}`, why: a.warnings[0] ?? 'It is running but not responding.', to: `/apps#${a.id}` });
  }
  if (o.setup.failed)
    out.push({
      key: 'setup',
      tone: 'bad',
      what: o.setup.failed === 1 ? 'A setup step failed' : `${o.setup.failed} setup steps failed`,
      why: 'You can retry it from the Setup page.',
      to: '/setup',
    });
  return out.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'bad' ? -1 : 1));
}
