import { DatabaseSync } from 'node:sqlite';
import type { EventRow, Severity } from './types.ts';

export interface ProblemRow {
  key: string;
  eventId: number | null;
  firstSeen: string;
  lastNotified: string | null;
  seenCount: number;
}

/** events.db: the event log plus the open-problem table the alert cooldown works from. */
export class EventStore {
  readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        severity TEXT NOT NULL,
        app TEXT,
        title TEXT NOT NULL,
        detail TEXT,
        resolved_at TEXT,
        key TEXT
      );
      CREATE TABLE IF NOT EXISTS problems (
        key TEXT PRIMARY KEY,
        event_id INTEGER,
        first_seen TEXT NOT NULL,
        last_notified TEXT,
        seen_count INTEGER NOT NULL DEFAULT 1
      );
    `);
  }

  add(e: { severity: Severity; app?: string | null; title: string; detail?: string; key?: string; at?: string }): EventRow {
    const at = e.at ?? new Date().toISOString();
    const r = this.db
      .prepare('INSERT INTO events (at, severity, app, title, detail, key) VALUES (?, ?, ?, ?, ?, ?)')
      .run(at, e.severity, e.app ?? null, e.title, e.detail ?? null, e.key ?? null);
    return { id: Number(r.lastInsertRowid), at, severity: e.severity, app: e.app ?? null, title: e.title, detail: e.detail, resolvedAt: null };
  }

  resolve(id: number, at = new Date().toISOString()): void {
    this.db.prepare('UPDATE events SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL').run(at, id);
  }

  list(limit = 50, before?: number): EventRow[] {
    const rows = before
      ? this.db.prepare('SELECT * FROM events WHERE id < ? ORDER BY id DESC LIMIT ?').all(before, limit)
      : this.db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT ?').all(limit);
    return rows.map(toEvent);
  }

  get(id: number): EventRow | null {
    const row = this.db.prepare('SELECT * FROM events WHERE id = ?').get(id);
    return row ? toEvent(row) : null;
  }

  problems(): ProblemRow[] {
    return this.db.prepare('SELECT * FROM problems').all().map((r) => ({
      key: String(r.key),
      eventId: r.event_id === null ? null : Number(r.event_id),
      firstSeen: String(r.first_seen),
      lastNotified: r.last_notified === null ? null : String(r.last_notified),
      seenCount: Number(r.seen_count),
    }));
  }

  upsertProblem(p: ProblemRow): void {
    this.db
      .prepare(
        `INSERT INTO problems (key, event_id, first_seen, last_notified, seen_count) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET event_id = excluded.event_id, last_notified = excluded.last_notified, seen_count = excluded.seen_count`,
      )
      .run(p.key, p.eventId, p.firstSeen, p.lastNotified, p.seenCount);
  }

  deleteProblem(key: string): void {
    this.db.prepare('DELETE FROM problems WHERE key = ?').run(key);
  }

  close(): void {
    this.db.close();
  }
}

function toEvent(r: Record<string, unknown>): EventRow {
  return {
    id: Number(r.id),
    at: String(r.at),
    severity: r.severity as Severity,
    app: (r.app as string | null) ?? null,
    title: String(r.title),
    ...(r.detail ? { detail: String(r.detail) } : {}),
    resolvedAt: (r.resolved_at as string | null) ?? null,
  };
}
