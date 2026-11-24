import type { AgentPrompt } from '../../../shared/agent-prompt';


export type NotifySource = 'swarm' | 'space' | 'board' | 'emulator';


export type NotifyKind = 'needs-input' | 'error' | 'completed' | 'info';

export const KIND_RANK: Record<NotifyKind, number> = {
  'needs-input': 4,
  error: 3,
  completed: 2,
  info: 1,
};

export type NotifyTone =
  | 'coordinator'
  | 'builder'
  | 'scout'
  | 'reviewer'
  | 'verifier'
  | 'custom'
  | 'neutral';

export interface NotifyTarget {
  surface?: NotifySource;
  sessionId?: string;
  entityId?: string;
  workspaceId?: string;
  messageId?: string;
}

export interface NotifySignal {
  source: NotifySource;
  kind: NotifyKind;
  subject: string;
  actor: string;
  predicate: string;
  body?: string;
  tone?: NotifyTone;
  target?: NotifyTarget;
  bySelf?: boolean;
  collapseNoun?: string;
  extra?: NotifyPassthrough;
}

export interface NotifyPassthrough {
  prompt?: AgentPrompt;
  promptId?: string;
  actionLabel?: string;
}

export type NotifyRefusal =
  | 'source-off'
  | 'kind-off'
  | 'own-action'
  | 'duplicate'
  | 'looking-at-it'
  | 'collapsing'
  | 'same-subject';

export type NotifyDecision =
  | { deliver: true; entry: NotifyEntry }
  | { deliver: false; reason: NotifyRefusal };

export interface NotifyEntry {
  source: NotifySource;
  kind: NotifyKind;
  actor: string;
  predicate: string;
  title: string;
  body?: string;
  tone: NotifyTone;
  target?: NotifyTarget;
  count: number;
  extra?: NotifyPassthrough;
}

export interface NotifyWorld {
  now: number;
  enabled: boolean;
  sourceEnabled: (source: NotifySource) => boolean;
  isWatching: (target: NotifyTarget | undefined) => boolean;
}
