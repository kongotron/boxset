import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, Info, Loader2, Save, ShieldCheck, ShieldOff, Zap } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { useQuery } from '../lib/useQuery';
import { useOverview } from '../lib/overview';
import type { VpnResponse, VpnStatus } from '../lib/types';
import { ago } from '../lib/format';
import { Async, PageHead, Panel, Pill } from '../components/ui';
import { useFeedback } from '../components/feedback';

export default function Vpn() {
  const q = useQuery<VpnResponse>('/vpn');
  return (
    <>
      <PageHead
        title="VPN"
        sub="Downloads go through a VPN so your internet provider only sees encrypted traffic. If the VPN drops, downloading pauses rather than carrying on without it."
      />
      <Async q={q} label="Checking the VPN">
        {(d) => <VpnBody d={d} reload={q.reload} />}
      </Async>
    </>
  );
}

function VpnBody({ d, reload }: { d: VpnResponse; reload: () => Promise<void> }) {
  const [status, setStatus] = useState<VpnStatus | null>(d.status);
  const [testing, setTesting] = useState(false);
  const { toast } = useFeedback();
  const ov = useOverview();
  useEffect(() => setStatus(d.status), [d.status]);

  const test = async () => {
    setTesting(true);
    try {
      const s = await api.post<VpnStatus>('/vpn/test');
      setStatus(s);
      toast(
        s.connected
          ? { tone: 'good', title: 'The VPN is working', body: s.country ? `Traffic comes out in ${s.country}.` : undefined }
          : { tone: 'bad', title: 'The VPN is not connected', body: 'Check the details below. Wrong keys or an expired subscription are the usual reasons.' },
      );
      void ov.reload();
    } catch (e) {
      toast({ tone: 'bad', title: "Couldn't run the test", body: errorMessage(e) });
    } finally {
      setTesting(false);
    }
  };

  const provider = d.providers.find((p) => p.id === (status?.provider ?? d.config.provider));

  return (
    <div className="grid-2">
      <ConfigForm d={d} onSaved={reload} />
      <Panel title="Right now">
        <div className="vpn-status">
          {status ? (
            <>
              <span>
                {status.connected ? (
                  <Pill tone="good" icon={ShieldCheck}>
                    Connected
                  </Pill>
                ) : (
                  <Pill tone="bad" icon={ShieldOff}>
                    Not connected
                  </Pill>
                )}
              </span>
              <dl>
                <div>
                  <dt>Provider</dt>
                  <dd>{provider?.name ?? status.provider}</dd>
                </div>
                <div>
                  <dt>Appears to be in</dt>
                  <dd>{status.country ?? 'Unknown'}</dd>
                </div>
                <div>
                  <dt>Public address</dt>
                  <dd className="mono">{status.publicIp ?? 'None'}</dd>
                </div>
              </dl>
              {!status.connected && (
                <p className="small">
                  boxset keeps trying to reconnect by itself. If it stays down for more than a few minutes, the details on this page are probably out of date: get fresh
                  ones from your VPN provider and save them.
                </p>
              )}
              <p className="small faint">Checked {ago(status.checkedAt)}</p>
            </>
          ) : (
            <p className="muted">The VPN is not set up on this box.</p>
          )}
          <div>
            <button className="btn" onClick={test} disabled={testing}>
              {testing ? <Loader2 className="spin" aria-hidden="true" /> : <Zap aria-hidden="true" />}
              {testing ? 'Testing' : 'Test the connection'}
            </button>
          </div>
        </div>
      </Panel>
    </div>
  );
}

function ConfigForm({ d, onSaved }: { d: VpnResponse; onSaved: () => Promise<void> }) {
  const [provider, setProvider] = useState(d.config.provider);
  const [type, setType] = useState(d.config.type);
  const pretty = (c: string) =>
    c
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .join(', ');
  const [countries, setCountries] = useState(pretty(d.config.countries));
  const [values, setValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { confirm, toast, update } = useFeedback();
  const ov = useOverview();

  const p = d.providers.find((x) => x.id === provider) ?? d.providers[0];
  const types = p?.types ?? [];
  const activeType = types.includes(type) ? type : types[0];
  const fields = p?.fields[activeType] ?? [];
  // Saved values only carry over while provider and type stay the same.
  const same = provider === d.config.provider && activeType === d.config.type;
  const isSet = (key: string) => same && !!d.config.fields[key]?.set;
  const dirty = !same || pretty(countries) !== pretty(d.config.countries) || Object.values(values).some(Boolean);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    for (const f of fields) if (!isSet(f.key) && !values[f.key]?.trim()) errs[f.key] = `${f.label} is needed for ${p.name}.`;
    setErrors(errs);
    if (Object.keys(errs).length) {
      document.getElementById(`vpn-${Object.keys(errs)[0]}`)?.focus();
      return;
    }
    const ok = await confirm({
      title: 'Save and reconnect?',
      body: <p>The VPN restarts with the new details. Downloads pause for a minute while it reconnects, then carry on where they left off.</p>,
      confirmLabel: 'Save and reconnect',
    });
    if (!ok) return;
    setSaving(true);
    const id = toast({ tone: 'busy', title: 'Saving VPN details' });
    try {
      const body = {
        provider,
        type: activeType,
        countries: countries
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean)
          .join(','),
        values: Object.fromEntries(fields.map((f) => [f.key, values[f.key]?.trim() ?? ''])),
      };
      await api.put('/vpn', body);
      update(id, { tone: 'good', title: 'VPN details saved', body: 'It is reconnecting now. Use Test the connection in a minute to check.' });
      setValues({});
      await onSaved();
      void ov.reload();
    } catch (err) {
      update(id, { tone: 'bad', title: 'VPN details were not saved', body: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  if (!p) return <Panel title="Connection details">No VPN providers are available.</Panel>;

  return (
    <Panel title="Connection details">
      <form className="stack" onSubmit={submit} noValidate>
        <div className="form-grid two">
          <div className="field">
            <label htmlFor="vpn-provider">VPN provider</label>
            <select id="vpn-provider" className="select" value={provider} onChange={(e) => setProvider(e.target.value)}>
              {d.providers.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <span className="label" id="vpn-type-label">
              Connection type
            </span>
            {types.length > 1 ? (
              <div className="segmented" role="radiogroup" aria-labelledby="vpn-type-label">
                {types.map((t) => (
                  <label key={t}>
                    <input type="radio" name="vpn-type" value={t} checked={activeType === t} onChange={() => setType(t)} />
                    <span>{t === 'wireguard' ? 'WireGuard' : 'OpenVPN'}</span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="muted" style={{ minHeight: 44, display: 'flex', alignItems: 'center' }}>
                {activeType === 'wireguard' ? 'WireGuard' : 'OpenVPN'} (the only option for {p.name})
              </p>
            )}
          </div>
        </div>

        <div className="notice info small">
          <Info aria-hidden="true" />
          <div>
            <strong>Where to find these</strong>
            {p.help}
          </div>
        </div>

        {fields.map((f) => {
          const set = isSet(f.key);
          const err = errors[f.key];
          return (
            <div className="field" key={f.key}>
              <label htmlFor={`vpn-${f.key}`}>{f.label}</label>
              <input
                id={`vpn-${f.key}`}
                className="input mono"
                type={f.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                value={values[f.key] ?? ''}
                placeholder={set ? 'Saved. Leave blank to keep it.' : (f.placeholder ?? '')}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                aria-invalid={!!err}
                aria-describedby={`vpn-${f.key}-hint`}
              />
              <p className="hint" id={`vpn-${f.key}-hint`} style={err ? { color: 'var(--bad)' } : undefined}>
                {err ?? (set ? 'A value is saved on the box. Type a new one only if you want to change it.' : f.secret ? 'Kept on the box only, never shown again.' : 'Needed.')}
              </p>
            </div>
          );
        })}

        <div className="field">
          <label htmlFor="vpn-countries">Countries</label>
          <input id="vpn-countries" className="input" value={countries} onChange={(e) => setCountries(e.target.value)} placeholder="Netherlands, Sweden" />
          <p className="hint">Which countries to connect through, separated by commas. A nearby country is usually fastest. Leave blank to let the provider choose.</p>
        </div>

        <div className="notice warn small">
          <AlertTriangle aria-hidden="true" />
          <div>Saving reconnects the VPN, so downloads pause for about a minute.</div>
        </div>

        <div className="btn-row">
          <button className="btn primary" type="submit" disabled={saving || !dirty}>
            <Save aria-hidden="true" />
            {saving ? 'Saving' : 'Save and reconnect'}
          </button>
          {dirty && (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setProvider(d.config.provider);
                setType(d.config.type);
                setCountries(pretty(d.config.countries));
                setValues({});
                setErrors({});
              }}
            >
              Undo changes
            </button>
          )}
        </div>
      </form>
    </Panel>
  );
}
