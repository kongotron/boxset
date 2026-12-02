import { Link } from 'react-router';
import { AlertTriangle, ArrowUpRight, Check, ChevronRight, OctagonAlert, ShieldCheck, ShieldOff } from 'lucide-react';
import { problems, useOverview } from '../lib/overview';
import type { AppStatus, BoxEvent, Overview as OverviewData } from '../lib/types';
import { ago, CATEGORY_ORDER, plural } from '../lib/format';
import { AppPill, Async, Panel, Pill, SeverityIcon } from '../components/ui';
import { DiskMeter } from '../components/Disk';
import { useEffect, useState } from 'react';

export default function Overview() {
  const q = useOverview();
  useEffect(() => {
    document.title = 'boxset';
  }, []);
  return (
    <div className="stack" style={{ marginTop: 8 }}>
      <h1 className="sr-only">Overview</h1>
      <Async q={q}>{(o) => <OverviewBody o={o} />}</Async>
    </div>
  );
}

function OverviewBody({ o }: { o: OverviewData }) {
  const ps = problems(o);
  const running = o.apps.filter((a) => a.state === 'running').length;
  const setupLeft = o.setup.total - o.setup.done;
  return (
    <>
      <FrontPanel o={o} ps={ps} running={running} />
      <div className="ov-grid">
        <Panel title="Your apps" action={<Link to="/apps">Manage apps</Link>} className="ov-apps">
          <AppTiles apps={o.apps} />
        </Panel>
        <Panel title="Latest events" action={<Link to="/notifications#history">All events</Link>} className="ov-events">
          <EventList events={o.events} compact />
        </Panel>
        <div className="stack ov-side">
          {setupLeft > 0 && <SetupCard setup={o.setup} />}
          <Panel title="Storage" action={<Link to="/storage">Details</Link>}>
            <div className="stack" style={{ gap: 22 }}>
              {o.disk.map((d) => (
                <DiskMeter key={d.path} disk={d} />
              ))}
              {!o.disk.length && <p className="muted">No disks reported yet.</p>}
            </div>
          </Panel>
          <VpnCard o={o} />
        </div>
      </div>
    </>
  );
}

function FrontPanel({ o, ps, running }: { o: OverviewData; ps: ReturnType<typeof problems>; running: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? ps : ps.slice(0, 4);
  const worst = ps[0]?.tone;
  const tone = !worst ? 'good' : worst;
  const Icon = tone === 'good' ? Check : tone === 'warn' ? AlertTriangle : OctagonAlert;
  const headline = !ps.length ? "Everything's fine." : ps.length === 1 ? 'One thing needs a look.' : `${ps.length} things need a look.`;
  const sub = !ps.length
    ? 'All your apps are running and the VPN is connected. Put the kettle on.'
    : 'Each one says what is going on. Tap it to see what to do.';
  return (
    <section className="fascia" aria-labelledby="health-title">
      <div className="fascia-top">
        <span className={`lamp ${tone}`} aria-hidden="true">
          <Icon />
        </span>
        <span>{tone === 'good' ? 'All good' : tone === 'warn' ? 'Needs attention' : 'Something is wrong'}</span>
      </div>
      <h2 id="health-title" className="fascia-headline">
        {headline}
      </h2>
      <p className="fascia-sub">{sub}</p>
      {ps.length > 0 && (
        <ul className="attention">
          {shown.map((p) => (
            <li key={p.key}>
              <Link to={p.to}>
                <span className={`sev ${p.tone}`} aria-hidden="true">
                  {p.tone === 'bad' ? <OctagonAlert /> : <AlertTriangle />}
                </span>
                <span className="what">
                  <span className="sr-only">{p.tone === 'bad' ? 'Problem: ' : 'Warning: '}</span>
                  {p.what}
                  <span className="why">{p.why}</span>
                </span>
                <ChevronRight className="go" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {ps.length > shown.length && (
        <button className="fascia-more" onClick={() => setAll(true)}>
          Show {ps.length - shown.length} more
        </button>
      )}
      <div className="fascia-stats">
        <span>
          <b>{running}</b> of {plural(o.apps.length, 'app')} running
        </span>
        {o.vpn && (
          <span>
            VPN <b>{o.vpn.connected ? `on${o.vpn.country ? `, ${o.vpn.country}` : ''}` : 'off'}</b>
          </span>
        )}
        {o.disk[0] && (
          <span>
            {o.disk[0].label} <b>{Math.round(o.disk[0].percent)}%</b> full
          </span>
        )}
      </div>
    </section>
  );
}

function AppTiles({ apps }: { apps: AppStatus[] }) {
  const sorted = [...apps].sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category));
  if (!apps.length) return <p className="empty">No apps yet. Add some from the Apps page.</p>;
  return (
    <div className="tiles">
      {sorted.map((a) => (
        <a key={a.id} className="tile" href={a.url} target="_blank" rel="noreferrer" aria-label={`Open ${a.name} (${a.state}) in a new tab`}>
          <span className="tile-name">
            <span>{a.name}</span>
            <ArrowUpRight aria-hidden="true" />
          </span>
          <span>
            <AppPill app={a} />
          </span>
        </a>
      ))}
    </div>
  );
}

export function EventList({
  events,
  empty = 'Nothing has happened yet. That is a good thing.',
  compact = false,
}: {
  events: BoxEvent[];
  empty?: string;
  compact?: boolean;
}) {
  const apps = useOverview().data?.apps ?? [];
  const appName = (id: string) => apps.find((a) => a.id === id)?.name ?? id;
  if (!events.length) return <p className="empty">{empty}</p>;
  return (
    <ul className="rows">
      {events.map((e) => (
        <li key={e.id}>
          <SeverityIcon severity={e.severity} resolved={!!e.resolvedAt} />
          <div style={{ minWidth: 0 }}>
            <div className="title">{e.title}</div>
            <div className="meta">
              {[e.app ? appName(e.app) : null, e.severity === 'info' ? null : e.resolvedAt ? `sorted ${ago(e.resolvedAt)}` : 'still happening']
                .filter(Boolean)
                .join(', ')}
            </div>
            {e.detail && !compact && (
              <p className="meta" style={{ marginTop: 2 }}>
                {e.detail}
              </p>
            )}
          </div>
          <time className="when" dateTime={e.at} title={new Date(e.at).toLocaleString()}>
            {ago(e.at)}
          </time>
        </li>
      ))}
    </ul>
  );
}

function SetupCard({ setup }: { setup: OverviewData['setup'] }) {
  const pct = setup.total ? Math.round((setup.done / setup.total) * 100) : 0;
  return (
    <Panel title="First-run setup" action={<Link to="/setup">Open checklist</Link>}>
      <div className="progress-line">
        <span className="big">
          {setup.done} of {setup.total}
        </span>
        <span className="muted">steps done</span>
        {setup.failed > 0 && (
          <Pill tone="bad" icon={OctagonAlert}>
            {setup.failed} failed
          </Pill>
        )}
      </div>
      <div className="meter ok" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <i style={{ width: `${pct}%` }} />
      </div>
      <p className="small muted" style={{ marginTop: 10 }}>
        boxset is connecting your apps to each other. A couple of steps need you to sign in yourself.
      </p>
    </Panel>
  );
}

function VpnCard({ o }: { o: OverviewData }) {
  const v = o.vpn;
  return (
    <Panel title="VPN" action={<Link to="/vpn">Settings</Link>}>
      {!v ? (
        <p className="muted">The VPN is switched off for this box, so downloads use your normal connection.</p>
      ) : v.connected ? (
        <div className="stack" style={{ gap: 8 }}>
          <span>
            <Pill tone="good" icon={ShieldCheck}>
              Connected
            </Pill>
          </span>
          <p>
            Downloads appear to come from <b>{v.country ?? 'somewhere else'}</b>
            {v.publicIp && (
              <>
                {' '}
                at <span className="mono">{v.publicIp}</span>
              </>
            )}
            .
          </p>
          <p className="small faint">Checked {ago(v.checkedAt)}</p>
        </div>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          <span>
            <Pill tone="bad" icon={ShieldOff}>
              Not connected
            </Pill>
          </span>
          <p>Downloads are paused so nothing leaks out without the VPN. boxset keeps trying to reconnect.</p>
          <p className="small faint">Checked {ago(v.checkedAt)}</p>
        </div>
      )}
    </Panel>
  );
}
