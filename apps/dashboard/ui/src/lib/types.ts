// The dashboard API contract, mirrored from DESIGN.md ("Dashboard API").
import type { Category, VpnProvider } from '@boxset/catalog';

export type { VpnProvider, VpnField, Category } from '@boxset/catalog';

export type AppState = 'running' | 'stopped' | 'restarting' | 'missing' | 'unhealthy';

export interface AppStatus {
  id: string;
  name: string;
  category: Category | string;
  /** http://<host>:<port> as seen by the browser */
  url: string;
  state: AppState;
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
  label: string;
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

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'manual';

export interface SetupStep {
  id: string;
  app: string;
  title: string;
  status: StepStatus;
  detail?: string;
  updatedAt: string;
}

export type Severity = 'info' | 'warning' | 'error';

export interface BoxEvent {
  id: number | string;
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
  /** Secrets come back as '' and the channel carries secretSet: true. */
  settings: Record<string, string>;
  secretSet?: boolean;
  minSeverity: Severity;
}

export interface NotificationSettings {
  channels: Channel[];
  rules: { diskPercent: number; cooldownHours: number };
}

export interface Overview {
  apps: AppStatus[];
  disk: Disk[];
  vpn: VpnStatus | null;
  setup: { done: number; total: number; failed: number };
  events: BoxEvent[];
}

export interface CatalogApp {
  id: string;
  name: string;
  category: Category | string;
  description: string;
  requires?: string[];
  exclusiveGroup?: string;
  manualSteps?: string;
  default?: boolean;
}

export interface CatalogResponse {
  apps: CatalogApp[];
  installed: string[];
}

export interface VpnResponse {
  config: {
    provider: string;
    type: 'wireguard' | 'openvpn';
    countries: string;
    fields: Record<string, { set: boolean }>;
  };
  status: VpnStatus | null;
  providers: VpnProvider[];
}

export interface Credential {
  app: string;
  url: string;
  username: string;
  password: string;
}

export type AppAction = 'start' | 'stop' | 'restart' | 'update';
