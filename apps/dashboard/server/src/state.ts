import type { NotificationSettings, StepStatus } from './types.ts';
import { readJson, writeJson } from './fsx.ts';

export interface StepState {
  status: StepStatus;
  detail?: string;
  updatedAt: string;
}

export interface DashboardState {
  wiring: Record<string, StepState>;
  notifications: NotificationSettings;
  watchdog: { gluetunId?: string; gluetunStartedAt?: string };
  /** Apps the user stopped from the dashboard: not reported as down. */
  stopped: string[];
  setupFinishedAt?: string;
}

export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  channels: [],
  rules: { diskPercent: 90, cooldownHours: 6 },
};

/** config/dashboard/state.json: wiring progress, notification settings, watchdog memory. */
export class StateStore {
  readonly file: string;
  data: DashboardState;

  constructor(file: string) {
    this.file = file;
    const raw = readJson<Partial<DashboardState>>(file, {});
    this.data = {
      wiring: raw.wiring ?? {},
      notifications: {
        channels: raw.notifications?.channels ?? [],
        rules: { ...DEFAULT_NOTIFICATIONS.rules, ...raw.notifications?.rules },
      },
      watchdog: raw.watchdog ?? {},
      stopped: raw.stopped ?? [],
      ...(raw.setupFinishedAt ? { setupFinishedAt: raw.setupFinishedAt } : {}),
    };
  }

  save(): void {
    writeJson(this.file, this.data, 0o600);
  }

  setStep(id: string, status: StepStatus, detail?: string): StepState {
    const s: StepState = { status, updatedAt: new Date().toISOString(), ...(detail ? { detail } : {}) };
    this.data.wiring[id] = s;
    this.save();
    return s;
  }
}
