import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { Bell, Ellipsis, HardDrive, House, LayoutGrid, ListChecks, LogOut, ShieldCheck, type LucideIcon } from 'lucide-react';
import { useAuth } from '../auth';
import { problems, useOverview } from '../lib/overview';
import { Brand } from './ui';

interface Item {
  to: string;
  label: string;
  short?: string;
  icon: LucideIcon;
  tab?: boolean;
}

const NAV: Item[] = [
  { to: '/', label: 'Overview', short: 'Home', icon: House, tab: true },
  { to: '/apps', label: 'Apps', icon: LayoutGrid, tab: true },
  { to: '/storage', label: 'Storage', icon: HardDrive, tab: true },
  { to: '/vpn', label: 'VPN', icon: ShieldCheck, tab: true },
  { to: '/setup', label: 'Setup', icon: ListChecks },
  { to: '/notifications', label: 'Notifications', icon: Bell },
];

/** Little counts beside nav items so trouble is findable from anywhere. */
function useBadges(): Record<string, { n: number; bad: boolean } | undefined> {
  const { data } = useOverview();
  if (!data) return {};
  const ps = problems(data);
  const count = (prefix: string) => {
    const list = ps.filter((p) => p.to.startsWith(prefix));
    return list.length ? { n: list.length, bad: list.some((p) => p.tone === 'bad') } : undefined;
  };
  return { '/apps': count('/apps'), '/storage': count('/storage'), '/vpn': count('/vpn'), '/setup': count('/setup') };
}

function Count({ b }: { b?: { n: number; bad: boolean } }) {
  if (!b) return null;
  return (
    <span className={`count ${b.bad ? 'bad' : ''}`} aria-label={`${b.n} ${b.n === 1 ? 'problem' : 'problems'}`}>
      {b.n}
    </span>
  );
}

export default function Layout() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const badges = useBadges();

  const doLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="shell">
      <a href="#main" className="sr-only">
        Skip to content
      </a>
      <aside className="sidebar">
        <NavLink to="/" aria-label="boxset home" style={{ textDecoration: 'none', padding: '0 12px' }}>
          <Brand />
        </NavLink>
        <nav className="nav" aria-label="Main">
          {NAV.map((i) => (
            <NavLink key={i.to} to={i.to} end={i.to === '/'}>
              <i.icon aria-hidden="true" size={19} strokeWidth={1.9} />
              {i.label}
              <Count b={badges[i.to]} />
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <BoxLine />
          <button className="btn ghost sm" style={{ justifySelf: 'start' }} onClick={doLogout}>
            <LogOut aria-hidden="true" />
            Log out
          </button>
        </div>
      </aside>

      <header className="topbar">
        <NavLink to="/" aria-label="boxset home" style={{ textDecoration: 'none' }}>
          <Brand />
        </NavLink>
        <BoxLine />
      </header>

      <main className="main" id="main" tabIndex={-1}>
        <Outlet />
      </main>

      <TabBar badges={badges} onLogout={doLogout} />
    </div>
  );
}

/** "Checked 10 s ago" so people know the page is live. */
function BoxLine() {
  const { data, error, loading } = useOverview();
  const [, tick] = useState(0);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    if (data && !loading) setAt(Date.now());
  }, [data, loading]);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 5000);
    return () => window.clearInterval(t);
  }, []);
  let text = 'Connecting';
  if (error && !data) text = "Can't reach the box";
  else if (error) text = 'Lost touch, retrying';
  else if (at) {
    const s = Math.round((Date.now() - at) / 1000);
    text = s < 5 ? 'Up to date' : `Checked ${s < 60 ? `${s} s` : `${Math.round(s / 60)} min`} ago`;
  }
  return (
    <span className="small faint" role="status" style={{ whiteSpace: 'nowrap' }}>
      {text}
    </span>
  );
}

function TabBar({ badges, onLogout }: { badges: ReturnType<typeof useBadges>; onLogout: () => void }) {
  const [more, setMore] = useState(false);
  const { pathname } = useLocation();
  const moreItems = NAV.filter((i) => !i.tab);
  const inMore = moreItems.some((i) => pathname.startsWith(i.to));
  useEffect(() => setMore(false), [pathname]);
  useEffect(() => {
    if (!more) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMore(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [more]);
  const moreBadge = moreItems.map((i) => badges[i.to]).find(Boolean);

  return (
    <>
      {more && (
        <div className="more-sheet" onClick={() => setMore(false)}>
          <nav aria-label="More" id="more-menu" onClick={(e) => e.stopPropagation()}>
            {moreItems.map((i) => (
              <NavLink key={i.to} to={i.to}>
                <i.icon aria-hidden="true" size={22} strokeWidth={1.8} />
                {i.label}
                <span className="note">
                  <Count b={badges[i.to]} />
                </span>
              </NavLink>
            ))}
            <button onClick={onLogout}>
              <LogOut aria-hidden="true" size={22} strokeWidth={1.8} />
              Log out
            </button>
          </nav>
        </div>
      )}
      <nav className="tabbar" aria-label="Main">
        {NAV.filter((i) => i.tab).map((i) => (
          <NavLink key={i.to} to={i.to} end={i.to === '/'}>
            {({ isActive }) => (
              <>
                <i.icon aria-hidden="true" size={22} strokeWidth={isActive ? 2.2 : 1.8} />
                {i.short ?? i.label}
                <Count b={badges[i.to]} />
              </>
            )}
          </NavLink>
        ))}
        <button className={more || inMore ? 'on' : ''} onClick={() => setMore((m) => !m)} aria-expanded={more} aria-controls="more-menu">
          <Ellipsis aria-hidden="true" size={22} strokeWidth={1.8} />
          More
          <Count b={moreBadge} />
        </button>
      </nav>
    </>
  );
}
