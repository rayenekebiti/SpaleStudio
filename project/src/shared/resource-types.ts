export type ResourceMode = 'auto' | 'low-memory' | 'balanced' | 'performance' | 'custom';
export type ResourcePriority = 'responsive' | 'balanced' | 'swarm-speed';
export type ResourcePressure = 'green' | 'yellow' | 'red' | 'critical';
export interface ResourceSettings {
  lowCpu: boolean;
  mode: ResourceMode;
  priority: ResourcePriority;
  concurrentAgents: number | null;
  maxLogicalAgents: number;
  queueAgents: boolean;
  autoStartQueued: boolean;
  reduceUnderPressure: boolean;
  standbyWorkers: 'auto' | 'disabled' | 'custom';
  standbyCount: number;
  safetyMultiplier: number | null;
  memoryTargetMb: number | null;
  systemReserveMb: number | null;
  indexCacheMb: number | null;
  indexingWorkers: number | null;
  releaseInactive: boolean;
  moveToDisk: boolean;
  reduceCaches: boolean;
  pauseIndexing: boolean;
  hiddenTerminalAfterSec: number;
  completedTerminalRetention: 'disk' | 'recent' | 'full';
  completedTerminalMinutes: number;
  backgroundScrollback: number | null;
  browserInactive: 'auto' | 'active' | 'suspend';
  browserSuspendAfterSec: number;
}
export const DEFAULT_RESOURCE_SETTINGS: ResourceSettings = {
  lowCpu: false, mode: 'auto', priority: 'balanced', concurrentAgents: null,
  maxLogicalAgents: 100, queueAgents: true, autoStartQueued: true, reduceUnderPressure: true,
  standbyWorkers: 'auto', standbyCount: 0, safetyMultiplier: null,
  memoryTargetMb: null, systemReserveMb: null, indexCacheMb: null, indexingWorkers: null,
  releaseInactive: true, moveToDisk: true, reduceCaches: true, pauseIndexing: true,
  hiddenTerminalAfterSec: 120, completedTerminalRetention: 'disk', completedTerminalMinutes: 5,
  backgroundScrollback: null, browserInactive: 'auto', browserSuspendAfterSec: 30,
};
export interface ResourceSystem {
  physicalTotalBytes: number;
  physicalAvailableBytes: number;
  commitUsedBytes: number;
  commitLimitBytes: number;
  commitHeadroomBytes: number;
  cpuPercent: number | null;
  logicalCpus: number;
  valid: boolean;
  sampledAt: number;
}
export interface ResourceBudgets {
  safeConcurrency: number;
  indexCacheBytes: number;
  editorCacheBytes?: number;
  hiddenTerminalAfterSec?: number;
  terminalCacheBytes: number;
  swarmCacheBytes: number;
  feedCacheBytes: number;
  debugCacheBytes: number;
  cpuTargetPercent: number;
  backgroundAllowed: boolean;
}
export type ResourceKind = 'terminal' | 'editor' | 'browser' | 'swarm' | 'cache' | 'feed' | 'debug';
export interface ResourceDescriptor {
  id: string;
  owner: string;
  kind: ResourceKind;
  estimatedBytes: number;
  priority: 'pinned' | 'high' | 'normal' | 'low' | 'disposable';
  lastAccessed: number;
  visible: boolean;
  focused: boolean;
  dirty: boolean;
  reconstructable: boolean;
  durable: boolean;
}
export interface ResourceProcessMember { pid: number; parentPid: number; name: string }
export interface ResourceProviderProfile {
  verified?: boolean;
  provider: string;
  contextId: string;
  estimatedBytes: number;
  samples: number;
  ewmaBytes: number;
  recentPeakBytes: number;
  startupPeakBytes: number;
  averageProcessCount: number;
  peakProcessCount: number;
  cpuPercent?: number | null;
  readBytes?: number;
  writeBytes?: number;
  updatedAt: number;
}
export interface ResourceProviderContextInput {
  executable?: string;
  args?: string[];
  cwd?: string;
  version?: string;
  variant?: string;
  configFiles?: string[];
  configJsonPointers?: Record<string, string[]>;
}
export interface ResourceMemoryIndex {
  active: boolean;
  cacheBytes: number;
  cacheLimitBytes?: number;
  indexedNotes?: number;
  reindexedNotes?: number;
  truncatedNotes?: number;
  pendingNotes?: number;
  partial?: boolean;
  diskBytes?: number;
  error?: string;
}
export interface ResourceAgent {
  state?: 'running' | 'reserved';
  infrastructure?: boolean;
  startupReservation?: boolean;
  accountingComplete?: boolean;
  contextVerified?: boolean;
  startupPeakBytes?: number;
  peakProcessCount?: number;
  id: string;
  owner: string;
  provider: string;
  pid?: number;
  processCount: number;
  privateBytes: number;
  workingSetBytes: number;
  peakBytes: number;
  estimatedBytes: number;
  contextId?: string;
  startedAt?: number;
  runtimeMs?: number;
  cpuPercent?: number | null;
  readBytes?: number;
  writeBytes?: number;
  members?: ResourceProcessMember[];
  membersComplete?: boolean;
}
export interface ResourceRequest {
  id: string;
  owner: string;
  provider: string;
  priority: 'interactive' | 'swarm' | 'background';
  profile?: ResourceProviderContextInput;
  launchWitness?: import('./types').TerminalCreateOptions | { terminal: import('./types').TerminalCreateOptions; shellCommand: string }
    | { terminal: import('./types').TerminalCreateOptions; swarm: Record<string, unknown>; shellCommand?: never };
}
export interface ResourceQueueEntry extends ResourceRequest { reason: string; queuedAt: number }
export interface ResourceAdmission { status: 'admitted' | 'queued' | 'rejected'; ticket?: string; reason: string }
export interface ResourceAction { at: number; action: string; reason: string; resourceId?: string }
export interface ResourceSnapshot {
  pressure: ResourcePressure;
  behavior: 'low-memory' | 'balanced' | 'performance' | 'custom';
  managed?: boolean;
  settings: ResourceSettings;
  system: ResourceSystem;
  budgets: ResourceBudgets;
  agents: ResourceAgent[];
  queue: ResourceQueueEntry[];
  resources: ResourceDescriptor[];
  actions: ResourceAction[];
  shellPrivateBytes?: number;
  rendererPrivateBytes?: number;
  processTreePrivateBytes?: number;
  monitorCostMs?: number;
  memoryIndex?: ResourceMemoryIndex;
  providerProfiles?: ResourceProviderProfile[];
  browser?: { active: number; suspended: number; resident: number; suspendPending: boolean };
  storage?: { availableBytes: number; totalBytes: number; level: 'normal' | 'low' | 'critical' | 'unknown'; pathLabel: string; sampledAt: number };
}

export interface TerminalArchivePosition { archiveId: string; seq: number; cursor: number; archiveError?: string }
export interface TerminalArchiveStatus { archiveId: string; writtenSeq: number | null; durableSeq: number | null; writtenBytes: number; outputBytes?: number; closed?: boolean | null; writerActive?: boolean; error?: string | null; checkpointSeq?: number | null }
export interface TerminalArchiveCheckpoint extends TerminalArchivePosition { version?: number; cols: number; rows: number; data: string; historyArchiveIds?: string[] }
export interface TerminalArchivePage { records: Array<{ seq: number; endCursor?: number; kind: 'start' | 'output' | 'resize' | 'end'; data?: string; cols?: number; rows?: number }>; nextCursor: number; eof: boolean; requiredBytes?: number | null }
