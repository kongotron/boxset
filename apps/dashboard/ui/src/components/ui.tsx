import { useEffect, useRef, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  CircleDashed,
  CircleSlash,
  Hand,
  Info,
  Loader2,
  OctagonAlert,
  RefreshCw,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { AppStatus, Severity, StepStatus } from '../lib/types';

export type Tone = 'good' | 'warn' | 'bad' | 'idle' | 'busy';

export function Brand({ className = '' }: { className?: string }) {
  return (
    <span className={`brand ${className}`}>
      <span className="brand-mark" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      boxset
    </span>
  );
}

export function Pill({ tone, icon: Icon, children }: { tone: Tone; icon?: LucideIcon; children: ReactNode }) {
  return (
    <span className={`pill ${tone}`}>
      {Icon && <Icon aria-hidden="true" className={tone === 'busy' && Icon === Loader2 ? 'spin' : undefined} />}
      {children}
    </span>
  );
}

/** The one place app state turns into words, colour and an icon. */
export function appStatus(a: AppStatus): { tone: Tone; label: string; icon: LucideIcon } {
  switch (a.state) {
    case 'running':
      if (a.healthy === false) return { tone: 'warn', label: 'Not responding', icon: AlertTriangle };
      if (a.warnings.length) return { tone: 'warn', label: a.warnings.length === 1 ? '1 warning' : `${a.warnings.length} warnings`, icon: AlertTriangle };
      return { tone: 'good', label: 'Running', icon: CheckCircle2 };
    case 'unhealthy':
      return { tone: 'bad', label: 'Unhealthy', icon: OctagonAlert };
    case 'restarting':
      return { tone: 'busy', label: 'Restarting', icon: Loader2 };
    case 'stopped':
      return { tone: 'idle', label: 'Stopped', icon: CircleSlash };
    case 'missing':
      return { tone: 'bad', label: 'Not installed', icon: CircleDashed };
  }
}

export function AppPill({ app }: { app: AppStatus }) {
  const s = appStatus(app);
  return (
    <Pill tone={s.tone} icon={s.icon}>
      {s.label}
    </Pill>
  );
}

export const SEVERITY: Record<Severity, { icon: LucideIcon; label: string }> = {
  info: { icon: Info, label: 'Info' },
  warning: { icon: AlertTriangle, label: 'Warning' },
  error: { icon: OctagonAlert, label: 'Problem' },
};

export function SeverityIcon({ severity, resolved }: { severity: Severity; resolved?: boolean }) {
  const s = SEVERITY[severity];
  if (resolved && severity !== 'info')
    return (
      <span className="sev-icon done" title="Sorted">
        <CheckCircle2 aria-hidden="true" />
        <span className="sr-only">Sorted</span>
      </span>
    );
  return (
    <span className={`sev-icon ${severity}`} title={s.label}>
      <s.icon aria-hidden="true" />
      <span className="sr-only">{s.label}</span>
    </span>
  );
}

export const STEP: Record<StepStatus, { icon: LucideIcon; label: string; cls: string }> = {
  done: { icon: CheckCircle2, label: 'Done', cls: 'done' },
  running: { icon: Loader2, label: 'Working on it', cls: 'busy' },
  pending: { icon: Circle, label: 'Waiting', cls: 'info' },
  failed: { icon: OctagonAlert, label: 'Failed', cls: 'error' },
  manual: { icon: Hand, label: 'Your turn', cls: 'busy' },
};

export function Panel({
  title,
  action,
  children,
  className = '',
  id,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section className={`panel ${className}`} id={id} aria-label={typeof title === 'string' ? title : undefined}>
      {(title || action) && (
        <div className="panel-head">
          {title && <h2>{title}</h2>}
          {action}
        </div>
      )}
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  useEffect(() => {
    document.title = `${title} | boxset`;
  }, [title]);
  return (
    <header className="page-head">
      <div>
        <h1 className="page-title">{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      {children}
    </header>
  );
}

export function Loading({ label = 'Checking the box' }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <Loader2 className="spin" aria-hidden="true" />
      {label}
    </div>
  );
}

export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="notice bad" role="alert">
      <OctagonAlert aria-hidden="true" />
      <div style={{ flex: 1 }}>
        <strong>That didn't load</strong>
        <p className="small">{message}</p>
      </div>
      {onRetry && (
        <button className="btn sm" onClick={onRetry}>
          <RefreshCw aria-hidden="true" />
          Try again
        </button>
      )}
    </div>
  );
}

/** Loading / error / content in one place, keeping stale data visible if a refresh fails. */
export function Async<T>({
  q,
  children,
  label,
}: {
  q: { data: T | undefined; error: string | null; reload: () => void };
  children: (d: T) => ReactNode;
  label?: string;
}) {
  if (q.data === undefined) {
    if (q.error) return <ErrorNotice message={q.error} onRetry={q.reload} />;
    return <Loading label={label} />;
  }
  return (
    <>
      {q.error && (
        <div className="notice warn" role="status" style={{ marginBottom: 14 }}>
          <AlertTriangle aria-hidden="true" />
          <div>
            <strong>Showing the last thing the box told us</strong>
            <p className="small">{q.error}</p>
          </div>
        </div>
      )}
      {children(q.data)}
    </>
  );
}

/** A native <dialog>, so focus trapping and Escape come for free. */
export function Modal({
  open,
  onClose,
  className = '',
  labelledBy,
  children,
}: {
  open: boolean;
  onClose: () => void;
  className?: string;
  labelledBy: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby={labelledBy}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open && children}
    </dialog>
  );
}

export function CloseButton({ onClick, label = 'Close' }: { onClick: () => void; label?: string }) {
  return (
    <button className="btn ghost icon" onClick={onClick} aria-label={label}>
      <X aria-hidden="true" />
    </button>
  );
}
