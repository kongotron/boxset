import { useState } from 'react';
import { AlertTriangle, CheckCircle2, OctagonAlert } from 'lucide-react';
import type { Disk } from '../lib/types';
import { bytes } from '../lib/format';
import { Pill } from './ui';

/** Severity of a disk, shared by meter colour, pill and advice. */
export function diskLevel(percent: number): 'ok' | 'warn' | 'bad' {
  return percent >= 90 ? 'bad' : percent >= 80 ? 'warn' : 'ok';
}

export function DiskPill({ percent }: { percent: number }) {
  const l = diskLevel(percent);
  if (l === 'bad')
    return (
      <Pill tone="bad" icon={OctagonAlert}>
        Nearly full
      </Pill>
    );
  if (l === 'warn')
    return (
      <Pill tone="warn" icon={AlertTriangle}>
        Getting full
      </Pill>
    );
  return (
    <Pill tone="good" icon={CheckCircle2}>
      Plenty of room
    </Pill>
  );
}

/** A meter: fill carries severity, the track is a lighter step of the same hue. */
export function DiskMeter({ disk, size = 'md' }: { disk: Disk; size?: 'md' | 'lg' }) {
  const pct = Math.max(0, Math.min(100, disk.percent));
  const level = diskLevel(pct);
  return (
    <div className="disk">
      <div className="disk-head">
        <h3>
          {disk.label} <span className="faint small mono">{disk.path}</span>
        </h3>
        <DiskPill percent={pct} />
      </div>
      <div className="disk-figure">
        <span className="pct" style={size === 'lg' ? { fontSize: 44 } : undefined}>
          {Math.round(pct)}%
        </span>
        <span className="muted">
          used, <b style={{ color: 'var(--ink)' }}>{bytes(disk.freeBytes)}</b> free of {bytes(disk.totalBytes)}
        </span>
      </div>
      <div
        className={`meter ${level}`}
        role="meter"
        aria-label={`${disk.label} disk used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-valuetext={`${Math.round(pct)}% used, ${bytes(disk.freeBytes)} free`}
      >
        <i style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// Colour follows the folder, never its rank, so TV is always slot 1 on every disk and every day.
const FOLDERS: Record<string, { label: string; slot: string }> = {
  'media/tv': { label: 'TV', slot: 'var(--s1)' },
  'media/movies': { label: 'Films', slot: 'var(--s2)' },
  'media/music': { label: 'Music', slot: 'var(--s3)' },
  torrents: { label: 'Downloads', slot: 'var(--s4)' },
  'media/books': { label: 'Books', slot: 'var(--s5)' },
  'media/audiobooks': { label: 'Audiobooks', slot: 'var(--s6)' },
  'media/comics': { label: 'Comics', slot: 'var(--s7)' },
};
const ORDER = Object.keys(FOLDERS);

export interface Slice {
  key: string;
  label: string;
  color: string;
  bytes: number;
}

export function slices(disk: Disk): Slice[] {
  const known: Slice[] = [];
  let other = 0;
  for (const b of disk.breakdown ?? []) {
    const f = FOLDERS[b.name] ?? FOLDERS[b.name.replace(/^\/?data\//, '')];
    if (f) known.push({ key: b.name, label: f.label, color: f.slot, bytes: b.bytes });
    else other += b.bytes;
  }
  known.sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
  if (other > 0) known.push({ key: 'other', label: 'Everything else', color: 'var(--s-other)', bytes: other });
  return known;
}

/** Stacked bar of what is using the disk, plus free space as a hatched track. */
export function Breakdown({ disk }: { disk: Disk }) {
  const parts = slices(disk);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  if (!parts.length) return <p className="small muted">A breakdown by folder shows up here within the hour.</p>;
  const total = disk.totalBytes || 1;
  const pctOf = (n: number) => `${((n / total) * 100).toFixed(n / total < 0.01 ? 1 : 0)}%`;
  const show = (el: HTMLElement, text: string) => {
    const r = el.getBoundingClientRect();
    setTip({ x: Math.min(Math.max(r.left + r.width / 2, 90), window.innerWidth - 90), y: r.top, text });
  };

  return (
    <div className="disk" style={{ gap: 14 }}>
      <div className="breakdown" role="img" aria-label={`What uses the ${disk.label} disk: ${parts.map((p) => `${p.label} ${bytes(p.bytes)}`).join(', ')}, ${bytes(disk.freeBytes)} free`}>
        {parts.map((p) => {
          const text = `${p.label}: ${bytes(p.bytes)} (${pctOf(p.bytes)} of the disk)`;
          return (
            <span
              key={p.key}
              style={{ width: `${(p.bytes / total) * 100}%`, background: p.color }}
              tabIndex={0}
              aria-label={text}
              onMouseEnter={(e) => show(e.currentTarget, text)}
              onFocus={(e) => show(e.currentTarget, text)}
              onMouseLeave={() => setTip(null)}
              onBlur={() => setTip(null)}
            />
          );
        })}
        <span
          className="free"
          style={{ flex: 1 }}
          tabIndex={0}
          aria-label={`Free: ${bytes(disk.freeBytes)}`}
          onMouseEnter={(e) => show(e.currentTarget, `Free: ${bytes(disk.freeBytes)}`)}
          onFocus={(e) => show(e.currentTarget, `Free: ${bytes(disk.freeBytes)}`)}
          onMouseLeave={() => setTip(null)}
          onBlur={() => setTip(null)}
        />
      </div>
      {tip && (
        <div className="chart-tip" style={{ left: tip.x, top: tip.y }} aria-hidden="true">
          {tip.text}
        </div>
      )}
      <ul className="legend">
        {parts.map((p) => (
          <li key={p.key}>
            <i style={{ background: p.color }} aria-hidden="true" />
            <span>{p.label}</span>
            <span className="val">{bytes(p.bytes)}</span>
          </li>
        ))}
        <li>
          <i className="free" aria-hidden="true" />
          <span>Free</span>
          <span className="val">{bytes(disk.freeBytes)}</span>
        </li>
      </ul>
    </div>
  );
}
