import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { Bell, Loader2, MessageCircle, Plus, Send, Trash2, Webhook } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { useQuery } from '../lib/useQuery';
import type { BoxEvent, Channel, ChannelType, NotificationSettings, Severity } from '../lib/types';
import { Async, ErrorNotice, Loading, PageHead, Panel } from '../components/ui';
import { useFeedback } from '../components/feedback';
import { EventList } from './Overview';

interface FieldDef {
  key: string;
  label: string;
  secret?: boolean;
  placeholder?: string;
  hint: string;
}

const TYPES: Record<ChannelType, { name: string; icon: typeof Bell; fields: FieldDef[]; blurb: string }> = {
  telegram: {
    name: 'Telegram',
    icon: Send,
    blurb: 'Messages from your own Telegram bot.',
    fields: [
      { key: 'botToken', label: 'Bot token', secret: true, placeholder: '123456789:AAF...', hint: 'In Telegram, message @BotFather, send /newbot and follow the steps. It replies with this token.' },
      { key: 'chatId', label: 'Chat ID', placeholder: '58210473', hint: 'Message @userinfobot and it replies with your ID. Send your new bot a message too, or it cannot write to you.' },
    ],
  },
  discord: {
    name: 'Discord',
    icon: Webhook,
    blurb: 'Posts in a Discord channel.',
    fields: [
      { key: 'webhookUrl', label: 'Webhook URL', secret: true, placeholder: 'https://discord.com/api/webhooks/...', hint: 'Channel settings, Integrations, Webhooks, New webhook, then Copy webhook URL.' },
    ],
  },
  ntfy: {
    name: 'ntfy',
    icon: MessageCircle,
    blurb: 'Free push notifications with the ntfy phone app. No account needed.',
    fields: [
      { key: 'server', label: 'Server', placeholder: 'https://ntfy.sh', hint: 'Leave as ntfy.sh unless you run your own.' },
      { key: 'topic', label: 'Topic', placeholder: 'boxset-something-hard-to-guess', hint: 'Anyone who knows the topic can read it, so make it hard to guess. Subscribe to the same topic in the ntfy app.' },
    ],
  },
};

const SEVERITY_CHOICES: { v: Severity; label: string }[] = [
  { v: 'error', label: 'Only problems' },
  { v: 'warning', label: 'Warnings and problems' },
  { v: 'info', label: 'Everything, including good news' },
];

export default function Notifications() {
  const q = useQuery<NotificationSettings>('/notifications');
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === '#history') document.getElementById('history')?.scrollIntoView();
  }, [hash]);
  return (
    <>
      <PageHead title="Notifications" sub="Get a message on your phone when something goes wrong, and another when it is sorted. You will not be pestered: each problem is sent once, then again only if it is still going on after the quiet time." />
      <div className="stack">
        <Async q={q} label="Loading notification settings">
          {(d) => <SettingsEditor initial={d} onSaved={q.reload} />}
        </Async>
        <History />
      </div>
    </>
  );
}

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `ch-${Date.now()}-${Math.random().toString(36).slice(2)}`);

function SettingsEditor({ initial, onSaved }: { initial: NotificationSettings; onSaved: () => Promise<void> }) {
  const [draft, setDraft] = useState<NotificationSettings>(initial);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const { confirm, toast, update } = useFeedback();
  useEffect(() => setDraft(initial), [initial]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const savedIds = new Set(initial.channels.map((c) => c.id));
  const changed = (c: Channel) => JSON.stringify(c) !== JSON.stringify(initial.channels.find((x) => x.id === c.id));

  const setChannel = (id: string, fn: (c: Channel) => Channel) => setDraft((d) => ({ ...d, channels: d.channels.map((c) => (c.id === id ? fn(c) : c)) }));

  const add = (type: ChannelType) => {
    const settings: Record<string, string> = {};
    for (const f of TYPES[type].fields) settings[f.key] = f.key === 'server' ? 'https://ntfy.sh' : '';
    setDraft((d) => ({ ...d, channels: [...d.channels, { id: newId(), type, enabled: true, name: TYPES[type].name, settings, minSeverity: 'warning' }] }));
    setAdding(false);
  };

  const remove = async (c: Channel) => {
    if (savedIds.has(c.id)) {
      const ok = await confirm({
        title: `Delete ${c.name}?`,
        body: <p>boxset stops sending messages there once you save. You can add it again later.</p>,
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
    }
    setDraft((d) => ({ ...d, channels: d.channels.filter((x) => x.id !== c.id) }));
  };

  const missing = draft.channels.flatMap((c) =>
    TYPES[c.type].fields.filter((f) => !c.settings[f.key]?.trim() && !(f.secret && c.secretSet && savedIds.has(c.id))).map((f) => `${c.name}: ${f.label}`),
  );

  const save = async () => {
    if (missing.length) {
      toast({ tone: 'bad', title: 'Some details are missing', body: missing.join(', ') });
      return;
    }
    setSaving(true);
    const id = toast({ tone: 'busy', title: 'Saving notification settings' });
    try {
      await api.put('/notifications', draft);
      update(id, { tone: 'good', title: 'Notification settings saved' });
      await onSaved();
    } catch (e) {
      update(id, { tone: 'bad', title: 'Notification settings were not saved', body: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  const test = async (c: Channel) => {
    setTesting(c.id);
    try {
      const r = await api.post<{ ok?: boolean; message?: string }>('/notifications/test', { channelId: c.id });
      if (r && r.ok === false) toast({ tone: 'bad', title: `Test to ${c.name} failed`, body: r.message });
      else toast({ tone: 'good', title: `Test sent to ${c.name}`, body: r?.message ?? 'Check your phone. If nothing arrives, check the details.' });
    } catch (e) {
      toast({ tone: 'bad', title: `Test to ${c.name} failed`, body: errorMessage(e) });
    } finally {
      setTesting(null);
    }
  };

  return (
    <>
      <Panel
        title="Where to send messages"
        action={
          <button className="btn sm" onClick={() => setAdding((a) => !a)} aria-expanded={adding}>
            <Plus aria-hidden="true" />
            Add
          </button>
        }
      >
        <div className="stack" style={{ gap: 12 }}>
          {adding && (
            <div className="channel" style={{ background: 'var(--sunk)' }}>
              <p style={{ fontWeight: 600 }}>What kind?</p>
              <div className="form-grid two" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))' }}>
                {(Object.keys(TYPES) as ChannelType[]).map((t) => {
                  const T = TYPES[t];
                  return (
                    <button key={t} className="choice" style={{ textAlign: 'left', background: 'var(--panel)', gridTemplateColumns: 'auto minmax(0,1fr)' }} onClick={() => add(t)}>
                      <T.icon aria-hidden="true" style={{ width: 20, height: 20, marginTop: 2, color: 'var(--accent-ink)' }} />
                      <span>
                        <b>{T.name}</b>
                        <p>{T.blurb}</p>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {!draft.channels.length && !adding && (
            <p className="empty">Nowhere yet. Add Telegram, Discord or ntfy and boxset will tell you when the disk fills up, the VPN drops or an app stops.</p>
          )}
          {draft.channels.map((c) => {
            const T = TYPES[c.type];
            const isNew = !savedIds.has(c.id);
            return (
              <div className="channel" key={c.id}>
                <div className="channel-head">
                  <span className="kind" aria-hidden="true">
                    <T.icon />
                  </span>
                  <h3>
                    {c.name || T.name}
                    <span className="small faint" style={{ display: 'block', fontWeight: 400 }}>
                      {T.name}
                      {isNew ? ', not saved yet' : c.enabled ? '' : ', paused'}
                    </span>
                  </h3>
                  <label className="check small">
                    <input type="checkbox" checked={c.enabled} onChange={(e) => setChannel(c.id, (x) => ({ ...x, enabled: e.target.checked }))} />
                    On
                  </label>
                </div>
                <div className="form-grid two">
                  <div className="field">
                    <label htmlFor={`${c.id}-name`}>Name</label>
                    <input id={`${c.id}-name`} className="input" value={c.name} onChange={(e) => setChannel(c.id, (x) => ({ ...x, name: e.target.value }))} />
                  </div>
                  <div className="field">
                    <label htmlFor={`${c.id}-sev`}>Send</label>
                    <select id={`${c.id}-sev`} className="select" value={c.minSeverity} onChange={(e) => setChannel(c.id, (x) => ({ ...x, minSeverity: e.target.value as Severity }))}>
                      {SEVERITY_CHOICES.map((s) => (
                        <option key={s.v} value={s.v}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {T.fields.map((f) => {
                    const saved = f.secret && c.secretSet && !isNew;
                    return (
                      <div className="field" key={f.key}>
                        <label htmlFor={`${c.id}-${f.key}`}>{f.label}</label>
                        <input
                          id={`${c.id}-${f.key}`}
                          className="input mono"
                          type={f.secret ? 'password' : 'text'}
                          autoComplete="off"
                          spellCheck={false}
                          value={c.settings[f.key] ?? ''}
                          placeholder={saved ? 'Saved. Leave blank to keep it.' : f.placeholder}
                          onChange={(e) => setChannel(c.id, (x) => ({ ...x, settings: { ...x.settings, [f.key]: e.target.value } }))}
                          aria-describedby={`${c.id}-${f.key}-hint`}
                        />
                        <p className="hint" id={`${c.id}-${f.key}-hint`}>
                          {f.hint}
                        </p>
                      </div>
                    );
                  })}
                </div>
                <div className="btn-row">
                  <button className="btn sm" onClick={() => test(c)} disabled={isNew || changed(c) || testing === c.id} title={isNew || changed(c) ? 'Save first, then test' : undefined}>
                    {testing === c.id ? <Loader2 className="spin" aria-hidden="true" /> : <Bell aria-hidden="true" />}
                    {testing === c.id ? 'Sending' : 'Send a test'}
                  </button>
                  <button className="btn sm ghost" onClick={() => remove(c)}>
                    <Trash2 aria-hidden="true" />
                    Delete
                  </button>
                  {(isNew || changed(c)) && <span className="small faint" style={{ alignSelf: 'center' }}>Save to send a test</span>}
                </div>
              </div>
            );
          })}
        </div>
      </Panel>

      <Panel title="When to send">
        <div className="form-grid two">
          <div className="field">
            <label htmlFor="rule-disk">Warn when a disk is this full</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                id="rule-disk"
                className="input num"
                type="number"
                inputMode="numeric"
                min={50}
                max={99}
                style={{ maxWidth: 110 }}
                value={draft.rules.diskPercent}
                onChange={(e) => setDraft((d) => ({ ...d, rules: { ...d.rules, diskPercent: Number(e.target.value) } }))}
              />
              <span className="muted">%</span>
            </div>
            <p className="hint">90% leaves time to tidy up before downloads start failing.</p>
          </div>
          <div className="field">
            <label htmlFor="rule-cool">Quiet time between reminders</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                id="rule-cool"
                className="input num"
                type="number"
                inputMode="numeric"
                min={1}
                max={168}
                style={{ maxWidth: 110 }}
                value={draft.rules.cooldownHours}
                onChange={(e) => setDraft((d) => ({ ...d, rules: { ...d.rules, cooldownHours: Number(e.target.value) } }))}
              />
              <span className="muted">hours</span>
            </div>
            <p className="hint">If a problem is still there after this long, you get one reminder.</p>
          </div>
        </div>
      </Panel>

      {dirty && (
        <div className="savebar" role="region" aria-label="Unsaved changes">
          <span>You have unsaved changes.</span>
          <div className="btn-row">
            <button className="btn sm" onClick={() => setDraft(initial)} disabled={saving}>
              Undo
            </button>
            <button className="btn sm primary" onClick={save} disabled={saving}>
              {saving ? 'Saving' : 'Save changes'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

const PAGE = 50;

function History() {
  const [events, setEvents] = useState<BoxEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);

  const load = async (before?: BoxEvent['id']) => {
    setLoading(true);
    try {
      const page = await api.get<BoxEvent[]>(`/events?limit=${PAGE}${before !== undefined ? `&before=${encodeURIComponent(String(before))}` : ''}`);
      setEvents((e) => (before !== undefined && e ? [...e, ...page] : page));
      setMore(page.length === PAGE);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <Panel title="Event history" id="history">
      {events === null ? (
        error ? (
          <ErrorNotice message={error} onRetry={() => load()} />
        ) : (
          <Loading label="Loading events" />
        )
      ) : (
        <>
          <EventList events={events} empty="No events yet. They appear here as boxset notices things." />
          {error && <ErrorNotice message={error} onRetry={() => load(events[events.length - 1]?.id)} />}
          {more && events.length > 0 && (
            <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 12 }}>
              <button className="btn" onClick={() => load(events[events.length - 1].id)} disabled={loading}>
                {loading && <Loader2 className="spin" aria-hidden="true" />}
                {loading ? 'Loading' : 'Show older events'}
              </button>
            </div>
          )}
          {!more && events.length > 0 && <p className="small faint" style={{ textAlign: 'center', paddingTop: 12 }}>That is everything.</p>}
        </>
      )}
    </Panel>
  );
}
