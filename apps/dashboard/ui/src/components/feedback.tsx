// Toasts and confirm dialogs, shared by every page.
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, OctagonAlert, X } from 'lucide-react';
import { Modal } from './ui';

type ToastTone = 'good' | 'bad' | 'busy';
interface Toast {
  id: number;
  tone: ToastTone;
  title: string;
  body?: string;
}
interface ConfirmOpts {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
}

interface Feedback {
  toast: (t: Omit<Toast, 'id'>, ms?: number) => number;
  update: (id: number, t: Omit<Toast, 'id'>, ms?: number) => void;
  dismiss: (id: number) => void;
  confirm: (o: ConfirmOpts) => Promise<boolean>;
}

const Ctx = createContext<Feedback | null>(null);

export function useFeedback() {
  const c = useContext(Ctx);
  if (!c) throw new Error('FeedbackProvider missing');
  return c;
}

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Map<number, number>());
  const next = useRef(1);
  const [ask, setAsk] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);

  const dismiss = useCallback((id: number) => {
    setToasts((ts) => ts.filter((t) => t.id !== id));
    const tm = timers.current.get(id);
    if (tm) window.clearTimeout(tm);
    timers.current.delete(id);
  }, []);

  const schedule = useCallback(
    (id: number, tone: ToastTone, ms?: number) => {
      const old = timers.current.get(id);
      if (old) window.clearTimeout(old);
      const life = ms ?? (tone === 'busy' ? 0 : tone === 'bad' ? 9000 : 4500);
      if (life) timers.current.set(id, window.setTimeout(() => dismiss(id), life));
    },
    [dismiss],
  );

  const toast = useCallback(
    (t: Omit<Toast, 'id'>, ms?: number) => {
      const id = next.current++;
      setToasts((ts) => [...ts.slice(-3), { ...t, id }]);
      schedule(id, t.tone, ms);
      return id;
    },
    [schedule],
  );

  const update = useCallback(
    (id: number, t: Omit<Toast, 'id'>, ms?: number) => {
      setToasts((ts) => (ts.some((x) => x.id === id) ? ts.map((x) => (x.id === id ? { ...t, id } : x)) : [...ts, { ...t, id }]));
      schedule(id, t.tone, ms);
    },
    [schedule],
  );

  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setAsk({ ...o, resolve })), []);

  const answer = (v: boolean) => {
    ask?.resolve(v);
    setAsk(null);
  };

  const icon = { good: CheckCircle2, bad: OctagonAlert, busy: Loader2 };

  return (
    <Ctx.Provider value={{ toast, update, dismiss, confirm }}>
      {children}
      <div className="toasts" aria-live="polite" aria-atomic="false">
        {toasts.map((t) => {
          const I = icon[t.tone];
          return (
            <div key={t.id} className={`toast ${t.tone}`} role={t.tone === 'bad' ? 'alert' : 'status'}>
              <I aria-hidden="true" className={t.tone === 'busy' ? 'spin' : undefined} />
              <div>
                <strong>{t.title}</strong>
                {t.body && <p>{t.body}</p>}
              </div>
              <button onClick={() => dismiss(t.id)} aria-label="Dismiss">
                <X aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <Modal open={!!ask} onClose={() => answer(false)} labelledBy="confirm-title">
        {ask && (
          <>
            <div className="dialog-body">
              <h2 id="confirm-title">
                {ask.danger && <AlertTriangle aria-hidden="true" style={{ width: 20, height: 20, color: 'var(--bad)', verticalAlign: '-3px', marginRight: 8 }} />}
                {ask.title}
              </h2>
              <div className="muted">{ask.body}</div>
            </div>
            <div className="dialog-foot">
              <button className="btn" onClick={() => answer(false)} autoFocus>
                Cancel
              </button>
              <button className={`btn ${ask.danger ? 'danger' : 'primary'}`} onClick={() => answer(true)}>
                {ask.confirmLabel}
              </button>
            </div>
          </>
        )}
      </Modal>
    </Ctx.Provider>
  );
}
