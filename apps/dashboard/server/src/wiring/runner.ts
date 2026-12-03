import type { BoxConfig } from '@boxset/catalog';
import type { StateStore } from '../state.ts';
import type { SetupStep } from '../types.ts';
import { buildSteps, type StepDef, type WireContext } from './steps.ts';

export interface WiringOptions {
  state: StateStore;
  steps?: (config: BoxConfig) => StepDef[];
  context: (config: BoxConfig) => WireContext;
  config: () => BoxConfig;
  /** Called after each pass that ran something. */
  onFinished?: (summary: { done: number; failed: number; manual: number }) => void;
  stepTimeoutMs?: number;
  /** Called when a step finishes (done, manual or failed). */
  onStep?: (def: StepDef, status: 'done' | 'manual' | 'failed', detail?: string) => void;
}

/**
 * Runs the setup checklist: every step whose dependencies are done, at most one step per
 * app at a time. Progress lives in state.json, so a restart carries on where it stopped.
 */
export class Wiring {
  private readonly opts: WiringOptions;
  private defs: StepDef[] = [];
  private running: Promise<void> | null = null;
  private again = false;

  constructor(opts: WiringOptions) {
    this.opts = opts;
    this.defs = (opts.steps ?? buildSteps)(opts.config());
  }

  /** On boot: anything interrupted or failed gets another go. */
  resume(): void {
    for (const def of this.defs) {
      const s = this.opts.state.data.wiring[def.id];
      if (!s) continue;
      if (s.status === 'running' || s.status === 'failed' || (s.status === 'manual' && def.recheck)) {
        this.opts.state.setStep(def.id, 'pending', s.detail);
      }
    }
    this.kick();
  }

  /** Apps were added or removed: rebuild the list; new steps start pending. */
  reload(): void {
    this.defs = (this.opts.steps ?? buildSteps)(this.opts.config());
    this.kick();
  }

  list(): SetupStep[] {
    return this.defs.map((d) => {
      const s = this.opts.state.data.wiring[d.id];
      return { id: d.id, app: d.app, title: d.title, status: s?.status ?? 'pending', ...(s?.detail ? { detail: s.detail } : {}), updatedAt: s?.updatedAt ?? new Date(0).toISOString() };
    });
  }

  summary(): { done: number; total: number; failed: number } {
    const steps = this.list();
    return {
      // Manual steps are handed to the user; they count as done for the progress bar.
      done: steps.filter((s) => s.status === 'done' || s.status === 'manual').length,
      total: steps.length,
      failed: steps.filter((s) => s.status === 'failed').length,
    };
  }

  retry(id: string): boolean {
    if (!this.defs.some((d) => d.id === id)) return false;
    const cur = this.opts.state.data.wiring[id];
    if (cur?.status === 'running') return true;
    this.opts.state.setStep(id, 'pending');
    this.kick();
    return true;
  }

  /** Failed steps get another go (called on a timer and after VPN changes). */
  retryFailed(): void {
    if (this.running) return;
    let any = false;
    for (const def of this.defs) {
      if (this.status(def.id) === 'failed') {
        this.opts.state.setStep(def.id, 'pending', this.opts.state.data.wiring[def.id]?.detail);
        any = true;
      }
    }
    if (any) void this.kick();
  }

  isRunning(): boolean {
    return this.running !== null;
  }

  /** Starts a pass if none is running, or queues one more after the current pass. */
  kick(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.pass();
      } while (this.again);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private status(id: string) {
    return this.opts.state.data.wiring[id]?.status ?? 'pending';
  }

  private async pass(): Promise<void> {
    const config = this.opts.config();
    const ctx = this.opts.context(config);
    const defs = this.defs;
    const known = new Set(defs.map((d) => d.id));
    const busyApps = new Set<string>();
    const inFlight = new Map<string, Promise<void>>();
    let ranAny = false;

    const satisfied = (dep: string) => !known.has(dep) || this.status(dep) === 'done' || this.status(dep) === 'manual';
    for (;;) {
      for (const def of defs) {
        if (this.status(def.id) !== 'pending' || inFlight.has(def.id) || busyApps.has(def.app)) continue;
        if (!def.deps.every(satisfied)) {
          const blocking = def.deps.filter((d) => !satisfied(d));
          const failed = blocking.filter((d) => this.status(d) === 'failed');
          if (failed.length && inFlight.size === 0) {
            const detail = `Waiting for: ${failed.join(', ')}`;
            if (this.opts.state.data.wiring[def.id]?.detail !== detail) this.opts.state.setStep(def.id, 'pending', detail);
          }
          continue;
        }
        busyApps.add(def.app);
        ranAny = true;
        const p = this.runStep(def, ctx).finally(() => {
          busyApps.delete(def.app);
          inFlight.delete(def.id);
        });
        inFlight.set(def.id, p);
      }
      if (inFlight.size === 0) break;
      await Promise.race(inFlight.values());
    }

    if (ranAny && this.opts.onFinished) {
      const steps = this.list();
      this.opts.onFinished({
        done: steps.filter((s) => s.status === 'done').length,
        failed: steps.filter((s) => s.status === 'failed').length,
        manual: steps.filter((s) => s.status === 'manual').length,
      });
    }
  }

  private async runStep(def: StepDef, ctx: WireContext): Promise<void> {
    this.opts.state.setStep(def.id, 'running');
    const timeout = this.opts.stepTimeoutMs ?? 20 * 60_000;
    let timer: NodeJS.Timeout | undefined;
    try {
      const outcome = await Promise.race([
        def.run(ctx),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Timed out')), timeout);
        }),
      ]);
      const o = typeof outcome === 'string' ? { detail: outcome } : (outcome ?? {});
      this.opts.state.setStep(def.id, o.status ?? 'done', o.detail);
      this.opts.onStep?.(def, o.status ?? 'done', o.detail);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.state.setStep(def.id, 'failed', msg);
      this.opts.onStep?.(def, 'failed', msg);
    } finally {
      clearTimeout(timer);
    }
  }
}
