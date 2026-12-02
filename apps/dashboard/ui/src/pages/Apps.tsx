import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import {
  AlertTriangle,
  ArrowUpRight,
  Copy,
  Download,
  Hand,
  Loader2,
  Minus,
  Play,
  Plus,
  RotateCw,
  ScrollText,
  Shield,
  Square,
  SlidersHorizontal,
} from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { useQuery } from '../lib/useQuery';
import { useOverview } from '../lib/overview';
import type { AppAction, AppStatus, CatalogApp, CatalogResponse } from '../lib/types';
import { CATEGORY_LABEL, CATEGORY_ORDER, copyText, uptime } from '../lib/format';
import { AppPill, Async, CloseButton, Loading, ErrorNotice, Modal, PageHead, Pill } from '../components/ui';
import { useFeedback } from '../components/feedback';

const VERB: Record<AppAction, { doing: string; done: string; label: string }> = {
  start: { doing: 'Starting', done: 'started', label: 'Start' },
  stop: { doing: 'Stopping', done: 'stopped', label: 'Stop' },
  restart: { doing: 'Restarting', done: 'restarted', label: 'Restart' },
  update: { doing: 'Updating', done: 'updated', label: 'Update' },
};

export default function Apps() {
  const q = useQuery<AppStatus[]>('/apps', { pollMs: 15_000 });
  const overview = useOverview();
  const [logsFor, setLogsFor] = useState<AppStatus | null>(null);
  const [manage, setManage] = useState(false);
  const [pending, setPending] = useState<Record<string, AppAction>>({});
  const { toast, update, confirm } = useFeedback();
  const { hash } = useLocation();

  // Arriving from an overview problem (/apps#prowlarr) scrolls to that card.
  useEffect(() => {
    if (!hash || !q.data) return;
    const el = document.getElementById(`app-${hash.slice(1)}`);
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    el?.focus({ preventScroll: true });
  }, [hash, q.data]);

  const run = async (app: AppStatus, action: AppAction) => {
    if (action === 'stop') {
      const ok = await confirm({
        title: `Stop ${app.name}?`,
        body: <p>{app.name} stays off until you start it again, even after the PC restarts. Anything that relies on it will stop working too.</p>,
        confirmLabel: `Stop ${app.name}`,
        danger: true,
      });
      if (!ok) return;
    }
    if (action === 'update') {
      const ok = await confirm({
        title: `Update ${app.name}?`,
        body: (
          <p>
            boxset downloads the newest version and restarts {app.name}. It is unavailable for a minute or two. Updates are usually fine, but now and then
            a new version changes how something works.
          </p>
        ),
        confirmLabel: `Update ${app.name}`,
      });
      if (!ok) return;
    }
    const v = VERB[action];
    setPending((p) => ({ ...p, [app.id]: action }));
    const id = toast({ tone: 'busy', title: `${v.doing} ${app.name}`, body: action === 'update' ? 'Downloading the new version. This can take a few minutes.' : undefined });
    try {
      const r = await api.post<{ ok: boolean; message?: string }>(`/apps/${app.id}/${action}`);
      if (r.ok) update(id, { tone: 'good', title: `${app.name} ${v.done}`, body: r.message });
      else update(id, { tone: 'bad', title: `${app.name} was not ${v.done}`, body: r.message ?? 'The box did not say why. Check its logs.' });
    } catch (e) {
      update(id, { tone: 'bad', title: `Couldn't ${v.label.toLowerCase()} ${app.name}`, body: errorMessage(e) });
    } finally {
      setPending((p) => {
        const n = { ...p };
        delete n[app.id];
        return n;
      });
      void q.reload();
      void overview.reload();
    }
  };

  return (
    <>
      <PageHead title="Apps" sub="Everything running on the box. Open an app, restart one that is misbehaving, or read its logs.">
        <button className="btn" onClick={() => setManage(true)}>
          <SlidersHorizontal aria-hidden="true" />
          Add or remove apps
        </button>
      </PageHead>
      <Async q={q}>
        {(apps) => (
          <div className="stack" style={{ gap: 26 }}>
            {groupByCategory(apps).map(([cat, list]) => (
              <section key={cat} aria-labelledby={`cat-${cat}`}>
                <h2 className="group-title" id={`cat-${cat}`}>
                  {CATEGORY_LABEL[cat] ?? cat}
                </h2>
                <div className="app-list">
                  {list.map((a) => (
                    <AppCard key={a.id} app={a} pending={pending[a.id]} onAction={(act) => run(a, act)} onLogs={() => setLogsFor(a)} />
                  ))}
                </div>
              </section>
            ))}
            {!apps.length && <p className="empty">No apps are installed. Use "Add or remove apps" to choose some.</p>}
          </div>
        )}
      </Async>
      <LogsSheet app={logsFor} onClose={() => setLogsFor(null)} />
      <ManageSheet
        open={manage}
        onClose={() => setManage(false)}
        onDone={() => {
          void q.reload();
          void overview.reload();
        }}
      />
    </>
  );
}

function groupByCategory(apps: AppStatus[]): [string, AppStatus[]][] {
  const m = new Map<string, AppStatus[]>();
  for (const a of apps) m.set(a.category, [...(m.get(a.category) ?? []), a]);
  return [...m.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
}
const rank = (c: string) => (CATEGORY_ORDER.indexOf(c) + 100) % 100;

function AppCard({ app, pending, onAction, onLogs }: { app: AppStatus; pending?: AppAction; onAction: (a: AppAction) => void; onLogs: () => void }) {
  const up = app.state === 'running' || app.state === 'unhealthy' || app.state === 'restarting';
  const busy = !!pending;
  return (
    <article className="panel app-card" id={`app-${app.id}`} tabIndex={-1} aria-labelledby={`app-${app.id}-name`}>
      <div className="app-card-top">
        <h3 id={`app-${app.id}-name`}>
          <a href={app.url} target="_blank" rel="noreferrer">
            {app.name}
          </a>
        </h3>
        {pending ? (
          <Pill tone="busy" icon={Loader2}>
            {VERB[pending].doing}
          </Pill>
        ) : (
          <AppPill app={app} />
        )}
        {app.viaVpn && (
          <Pill tone="idle" icon={Shield}>
            Through VPN
          </Pill>
        )}
      </div>
      <dl className="facts">
        <div>
          <dt>Version</dt>
          <dd>{app.version ?? 'unknown'}</dd>
        </div>
        <div>
          <dt>Up for</dt>
          <dd>{uptime(app.uptimeSeconds)}</dd>
        </div>
        {app.cpuPercent != null && (
          <div>
            <dt>CPU</dt>
            <dd>{app.cpuPercent.toFixed(1)}%</dd>
          </div>
        )}
        {app.memMB != null && (
          <div>
            <dt>Memory</dt>
            <dd>{app.memMB >= 1024 ? `${(app.memMB / 1024).toFixed(1)} GB` : `${Math.round(app.memMB)} MB`}</dd>
          </div>
        )}
      </dl>
      {app.warnings.length > 0 && (
        <ul className="warnings" aria-label={`${app.name} warnings`}>
          {app.warnings.map((w, i) => (
            <li key={i}>
              <AlertTriangle aria-hidden="true" />
              <span>{w}</span>
            </li>
          ))}
        </ul>
      )}
      {app.manualSteps && (
        <div className="notice info small">
          <Hand aria-hidden="true" />
          <div>
            <strong>Needs you once</strong>
            {app.manualSteps}
          </div>
        </div>
      )}
      <div className="app-actions">
        <a className="btn sm primary" href={app.url} target="_blank" rel="noreferrer">
          <ArrowUpRight aria-hidden="true" />
          Open
        </a>
        {up ? (
          <>
            <button className="btn sm" disabled={busy} onClick={() => onAction('restart')}>
              <RotateCw aria-hidden="true" />
              Restart
            </button>
            <button className="btn sm" disabled={busy} onClick={() => onAction('stop')}>
              <Square aria-hidden="true" />
              Stop
            </button>
          </>
        ) : (
          <button className="btn sm" disabled={busy} onClick={() => onAction('start')}>
            <Play aria-hidden="true" />
            Start
          </button>
        )}
        <button className="btn sm" disabled={busy} onClick={() => onAction('update')}>
          <Download aria-hidden="true" />
          Update
        </button>
        <button className="btn sm ghost push" onClick={onLogs}>
          <ScrollText aria-hidden="true" />
          Logs
        </button>
      </div>
    </article>
  );
}

function LogsSheet({ app, onClose }: { app: AppStatus | null; onClose: () => void }) {
  return (
    <Modal open={!!app} onClose={onClose} className="sheet" labelledBy="logs-title">
      {app && <LogsBody app={app} onClose={onClose} />}
    </Modal>
  );
}

function LogsBody({ app, onClose }: { app: AppStatus; onClose: () => void }) {
  const [lines, setLines] = useState(200);
  const [wrap, setWrap] = useState(true);
  const [live, setLive] = useState(true);
  const q = useQuery<{ lines: string[] }>(`/apps/${app.id}/logs?lines=${lines}`, { pollMs: live ? 5000 : undefined });
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const { toast } = useFeedback();

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [q.data]);

  return (
    <>
      <div className="sheet-head">
        <h2 id="logs-title">{app.name} logs</h2>
        <button
          className="btn sm ghost"
          disabled={!q.data}
          onClick={async () => {
            const ok = await copyText(q.data?.lines.join('\n') ?? '');
            toast(ok ? { tone: 'good', title: 'Logs copied' } : { tone: 'bad', title: "Couldn't copy", body: 'Select the text and copy it by hand.' });
          }}
        >
          <Copy aria-hidden="true" />
          Copy
        </button>
        <CloseButton onClick={onClose} />
      </div>
      <div className="sheet-tools">
        <label className="check">
          <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />
          Refresh every 5 s
        </label>
        <label className="check">
          <input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.target.checked)} />
          Wrap long lines
        </label>
        <label className="check">
          Show
          <select className="select" style={{ minHeight: 34, width: 'auto', padding: '4px 34px 4px 10px' }} value={lines} onChange={(e) => setLines(Number(e.target.value))}>
            <option value={200}>last 200 lines</option>
            <option value={500}>last 500 lines</option>
            <option value={1000}>last 1000 lines</option>
          </select>
        </label>
      </div>
      <div
        className="sheet-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        tabIndex={0}
        aria-label={`${app.name} log output`}
      >
        {q.data ? (
          <pre className={`logs ${wrap ? 'wrap' : ''}`}>
            {q.data.lines.length
              ? q.data.lines.map((l, i) => (
                  <div key={i} className={levelClass(l)}>
                    {l}
                  </div>
                ))
              : 'No log lines yet.'}
          </pre>
        ) : q.error ? (
          <div style={{ padding: 16 }}>
            <ErrorNotice message={q.error} onRetry={q.reload} />
          </div>
        ) : (
          <div style={{ padding: '0 16px' }}>
            <Loading label="Fetching logs" />
          </div>
        )}
      </div>
    </>
  );
}

/** Colour a log line by the first level word in it, so "Warn ... HTTP Error" stays a warning. */
function levelClass(line: string): string | undefined {
  const m = line.match(/\b(error|fatal|exception|crit(?:ical)?|warn(?:ing)?)\b/i);
  if (!m) return undefined;
  return /^warn/i.test(m[1]) ? 'lvl-warn' : 'lvl-error';
}

function ManageSheet({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  return (
    <Modal open={open} onClose={onClose} className="sheet" labelledBy="manage-title">
      {open && <ManageBody onClose={onClose} onDone={onDone} />}
    </Modal>
  );
}

function ManageBody({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const q = useQuery<CatalogResponse>('/catalog');
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [saving, setSaving] = useState(false);
  const { confirm, toast, update } = useFeedback();

  useEffect(() => {
    if (q.data && !chosen) setChosen(new Set(q.data.installed));
  }, [q.data, chosen]);

  const byId = useMemo(() => new Map((q.data?.apps ?? []).map((a) => [a.id, a])), [q.data]);
  const installed = new Set(q.data?.installed ?? []);
  const sel = chosen ?? new Set<string>();
  const added = [...sel].filter((id) => !installed.has(id));
  const removed = [...installed].filter((id) => !sel.has(id));
  const name = (id: string) => byId.get(id)?.name ?? id;

  // Apps still ticked that need something that is not.
  const missing = [...sel].flatMap((id) => (byId.get(id)?.requires ?? []).filter((r) => !sel.has(r)).map((r) => ({ id, needs: r })));

  const toggle = (app: CatalogApp, on: boolean) => {
    const next = new Set(sel);
    // Adding an app also adds what it needs, and swaps out the other member of an
    // either-or group (Tautulli needs Plex, so Jellyfin goes).
    const addOne = (id: string) => {
      if (next.has(id)) return;
      next.add(id);
      const def = byId.get(id);
      if (def?.exclusiveGroup) for (const other of byId.values()) if (other.id !== id && other.exclusiveGroup === def.exclusiveGroup) next.delete(other.id);
      for (const r of def?.requires ?? []) addOne(r);
    };
    if (on) addOne(app.id);
    else next.delete(app.id);
    setChosen(next);
  };

  const save = async () => {
    const ok = await confirm({
      title: 'Apply these changes?',
      body: (
        <div className="stack" style={{ gap: 12 }}>
          {added.length > 0 && (
            <div>
              <p style={{ color: 'var(--ink)', fontWeight: 600 }}>Add</p>
              <ul className="change-list">
                {added.map((id) => (
                  <li key={id}>
                    <Plus aria-hidden="true" style={{ color: 'var(--good)' }} />
                    {name(id)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {removed.length > 0 && (
            <div>
              <p style={{ color: 'var(--ink)', fontWeight: 600 }}>Remove</p>
              <ul className="change-list">
                {removed.map((id) => (
                  <li key={id}>
                    <Minus aria-hidden="true" style={{ color: 'var(--bad)' }} />
                    {name(id)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p>
            {added.length > 0 && 'New apps are downloaded and set up for you, which can take a few minutes. '}
            {removed.length > 0 && 'Removed apps are switched off and taken out of the box. Your films, shows and music are not touched.'}
          </p>
        </div>
      ),
      confirmLabel: 'Apply changes',
      danger: removed.length > 0,
    });
    if (!ok) return;
    setSaving(true);
    const id = toast({ tone: 'busy', title: 'Changing your apps', body: 'Keep this page open. It can take a few minutes.' });
    try {
      const r = await api.put<{ ok: boolean; added: string[]; removed: string[] }>('/apps', { apps: [...sel] });
      const parts = [r.added.length ? `Added ${r.added.map(name).join(', ')}.` : '', r.removed.length ? `Removed ${r.removed.map(name).join(', ')}.` : ''].filter(Boolean);
      update(id, { tone: r.ok ? 'good' : 'bad', title: r.ok ? 'Apps changed' : 'Apps were not changed', body: parts.join(' ') || undefined });
      onDone();
      onClose();
    } catch (e) {
      update(id, { tone: 'bad', title: 'Apps were not changed', body: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  const groups = useMemo(() => {
    const m = new Map<string, CatalogApp[]>();
    for (const a of q.data?.apps ?? []) m.set(a.category, [...(m.get(a.category) ?? []), a]);
    return [...m.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
  }, [q.data]);

  return (
    <>
      <div className="sheet-head">
        <h2 id="manage-title">Add or remove apps</h2>
        <CloseButton onClick={onClose} />
      </div>
      <div className="sheet-scroll">
        <Async q={q} label="Loading the app list">
          {() => (
            <div className="choose">
              <p className="muted">Tick the apps you want on the box. Anything an app needs is ticked for you.</p>
              {groups.map(([cat, list]) => (
                <fieldset key={cat}>
                  <legend>{CATEGORY_LABEL[cat] ?? cat}</legend>
                  {list.map((a) => {
                    const on = sel.has(a.id);
                    const change = on && !installed.has(a.id) ? 'add' : !on && installed.has(a.id) ? 'remove' : null;
                    return (
                      <label key={a.id} className={`choice ${on ? 'on' : ''}`}>
                        <input type="checkbox" checked={on} onChange={(e) => toggle(a, e.target.checked)} />
                        <span style={{ minWidth: 0 }}>
                          <b>{a.name}</b>
                          <p>{a.description}</p>
                          {a.exclusiveGroup && <p className="faint">Pick one media server. Ticking this unticks the other.</p>}
                        </span>
                        {change && <span className={`tag ${change}`}>{change === 'add' ? 'Will add' : 'Will remove'}</span>}
                      </label>
                    );
                  })}
                </fieldset>
              ))}
            </div>
          )}
        </Async>
      </div>
      <div className="sheet-foot">
        {missing.length > 0 && (
          <p className="small" style={{ marginRight: 'auto', color: 'var(--bad)', alignSelf: 'center' }} role="status">
            {name(missing[0].id)} needs {name(missing[0].needs)}. Tick it again or untick {name(missing[0].id)}.
          </p>
        )}
        {missing.length === 0 && (added.length > 0 || removed.length > 0) && (
          <p className="small muted" style={{ marginRight: 'auto', alignSelf: 'center' }}>
            {[added.length && `${added.length} to add`, removed.length && `${removed.length} to remove`].filter(Boolean).join(', ')}
          </p>
        )}
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" disabled={saving || missing.length > 0 || (!added.length && !removed.length)} onClick={save}>
          Review changes
        </button>
      </div>
    </>
  );
}
