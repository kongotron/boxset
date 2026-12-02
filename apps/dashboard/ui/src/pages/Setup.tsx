import { useState } from 'react';
import { ArrowUpRight, Copy, Eye, EyeOff, OctagonAlert, RotateCw } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { useQuery } from '../lib/useQuery';
import { useOverview } from '../lib/overview';
import type { Credential, SetupStep } from '../lib/types';
import { ago, copyText } from '../lib/format';
import { Async, PageHead, Panel, Pill, STEP } from '../components/ui';
import { useFeedback } from '../components/feedback';

export default function Setup() {
  const steps = useQuery<{ steps: SetupStep[] }>('/setup', { pollMs: 5000 });
  const ov = useOverview();
  const apps = ov.data?.apps ?? [];
  return (
    <>
      <PageHead
        title="Setup"
        sub="When the box first starts, boxset connects your apps to each other and applies sensible settings. Most of it happens on its own. The steps marked Your turn need you to sign in once."
      />
      <div className="grid-2">
        <Async q={steps} label="Loading the checklist">
          {({ steps: list }) => <Checklist steps={list} appUrl={(id) => apps.find((a) => a.id === id)?.url} appName={(id) => apps.find((a) => a.id === id)?.name ?? id} onChange={steps.reload} />}
        </Async>
        <Credentials />
      </div>
    </>
  );
}

function Checklist({ steps, appUrl, appName, onChange }: { steps: SetupStep[]; appUrl: (id: string) => string | undefined; appName: (id: string) => string; onChange: () => void }) {
  const done = steps.filter((s) => s.status === 'done').length;
  const failed = steps.filter((s) => s.status === 'failed').length;
  const manual = steps.filter((s) => s.status === 'manual').length;
  const pct = steps.length ? Math.round((done / steps.length) * 100) : 0;
  const [retrying, setRetrying] = useState<string | null>(null);
  const { toast } = useFeedback();

  // Things that need a person go first, then the rest in the order the box runs them.
  const order: Record<string, number> = { failed: 0, manual: 1, running: 2, pending: 3, done: 4 };
  const sorted = [...steps].sort((a, b) => order[a.status] - order[b.status]);

  const retry = async (s: SetupStep) => {
    setRetrying(s.id);
    try {
      await api.post(`/setup/${encodeURIComponent(s.id)}/retry`);
      toast({ tone: 'good', title: 'Trying that step again', body: 'This page updates when it finishes.' });
      onChange();
    } catch (e) {
      toast({ tone: 'bad', title: "Couldn't retry that step", body: errorMessage(e) });
    } finally {
      setRetrying(null);
    }
  };

  return (
    <Panel title="Checklist">
      <div className="progress-line">
        <span className="big">
          {done} of {steps.length}
        </span>
        <span className="muted">done</span>
        {failed > 0 && (
          <Pill tone="bad" icon={OctagonAlert}>
            {failed} failed
          </Pill>
        )}
        {manual > 0 && (
          <Pill tone="busy" icon={STEP.manual.icon}>
            {manual} for you
          </Pill>
        )}
      </div>
      <div className="meter ok" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ marginBottom: 14 }}>
        <i style={{ width: `${pct}%` }} />
      </div>
      {done === steps.length && steps.length > 0 && <p className="notice info">All done. The box is set up and now just keeps an eye on things.</p>}
      <ol className="steps">
        {sorted.map((s) => {
          const st = STEP[s.status];
          const url = appUrl(s.app);
          return (
            <li key={s.id} className={`step ${s.status}`}>
              <span className={`sev-icon ${st.cls}`} title={st.label}>
                <st.icon aria-hidden="true" className={s.status === 'running' ? 'spin' : undefined} />
              </span>
              <div className="title">
                {s.title}
                <small>
                  {appName(s.app)}, <span className="sr-only">status: </span>
                  {st.label.toLowerCase()}
                  {s.status !== 'pending' && s.updatedAt ? `, ${ago(s.updatedAt)}` : ''}
                </small>
              </div>
              {(s.status === 'failed' || s.status === 'manual') && (
                <div className="step-extra">
                  {s.detail && <p className="small">{s.detail}</p>}
                  <div className="btn-row">
                    {s.status === 'failed' && (
                      <button className="btn sm primary" onClick={() => retry(s)} disabled={retrying === s.id}>
                        <RotateCw aria-hidden="true" className={retrying === s.id ? 'spin' : undefined} />
                        {retrying === s.id ? 'Retrying' : 'Retry'}
                      </button>
                    )}
                    {url && (
                      <a className={`btn sm ${s.status === 'manual' ? 'primary' : ''}`} href={url} target="_blank" rel="noreferrer">
                        <ArrowUpRight aria-hidden="true" />
                        Open {appName(s.app)}
                      </a>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

function Credentials() {
  const q = useQuery<Credential[]>('/credentials');
  return (
    <Panel title="Passwords boxset made">
      <p className="small muted" style={{ marginBottom: 6 }}>
        boxset gave each app its own login. You only need these if an app asks you to sign in. Keep them somewhere safe, like a password manager.
      </p>
      <Async q={q} label="Loading passwords">
        {(list) => (list.length ? <div>{list.map((c) => <CredRow key={c.app} c={c} />)}</div> : <p className="empty">No passwords yet. They appear once setup has run.</p>)}
      </Async>
    </Panel>
  );
}

function CredRow({ c }: { c: Credential }) {
  const [show, setShow] = useState(false);
  const { toast } = useFeedback();
  const copy = async (what: string, text: string) => {
    const ok = await copyText(text);
    toast(ok ? { tone: 'good', title: `${what} copied` } : { tone: 'bad', title: "Couldn't copy", body: 'Reveal it and copy it by hand.' });
  };
  return (
    <div className="cred-row">
      <h3>
        <a href={c.url} target="_blank" rel="noreferrer" style={{ color: 'inherit' }}>
          {c.app}
        </a>
      </h3>
      <div className="cred-fields">
        <div className="secret">
          <span className="k">User</span>
          <code>{c.username}</code>
          <button className="btn ghost sm icon" onClick={() => copy(`${c.app} username`, c.username)} aria-label={`Copy ${c.app} username`}>
            <Copy aria-hidden="true" />
          </button>
        </div>
        <div className="secret">
          <span className="k">Pass</span>
          <code aria-label={show ? `${c.app} password` : `${c.app} password, hidden`}>{show ? c.password : '••••••••••••'}</code>
          <button className="btn ghost sm icon" onClick={() => setShow((s) => !s)} aria-label={show ? `Hide ${c.app} password` : `Show ${c.app} password`} aria-pressed={show}>
            {show ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </button>
          <button className="btn ghost sm icon" onClick={() => copy(`${c.app} password`, c.password)} aria-label={`Copy ${c.app} password`}>
            <Copy aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
