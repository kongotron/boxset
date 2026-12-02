// Shapes from the dashboard API contract in DESIGN.md.

export type Severity = 'info' | 'warning' | 'error';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'manual';

export interface AppStatus {
  id: string;
  name: string;
  category: string;
  url: string;
  state: 'running' | 'stopped' | 'restarting' | 'missing' | 'unhealthy';
  healthy: boolean | null;
  version: string | null;
  viaVpn: boolean;
  cpuPercent: number | null;
  memMB: number | null;
  uptimeSeconds: number | null;
  warnings: string[];
  manualSteps?: string;
}

export interface Disk {
  path: string;
  label: 'Media' | 'System';
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  percent: number;
  breakdown?: { name: string; bytes: number }[];
}

export interface VpnStatus {
  connected: boolean;
  publicIp: string | null;
  country: string | null;
  provider: string;
  checkedAt: string;
}

export interface SetupStep {
  id: string;
  app: string;
  title: string;
  status: StepStatus;
  detail?: string;
  updatedAt: string;
}

export interface EventRow {
  id: number;
  at: string;
  severity: Severity;
  app: string | null;
  title: string;
  detail?: string;
  resolvedAt?: string | null;
}

export type ChannelType = 'telegram' | 'discord' | 'ntfy';

export interface Channel {
  id: string;
  type: ChannelType;
  enabled: boolean;
  name: string;
  settings: Record<string, string>;
  minSeverity: Severity;
  /** Only in API responses: the channel's secret is stored (and blanked in settings). */
  secretSet?: boolean;
}

export interface NotificationSettings {
  channels: Channel[];
  rules: { diskPercent: number; cooldownHours: number };
}
