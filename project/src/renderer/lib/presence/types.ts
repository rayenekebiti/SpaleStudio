export type PresenceKind =
  | 'read'
  | 'edit'
  | 'write'
  | 'gone'
  | 'folder';

export type PresenceFidelity = 'exact' | 'save' | 'folder';

export type PresenceSource = 'hook' | 'watch';

export type PresenceConfidence = 'certain' | 'likely' | 'unattributed';

export const MUTATING_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] as const;
export type MutatingTool = (typeof MUTATING_TOOLS)[number];

export type ToolEdit =
  | { tool: 'Write'; insertedLength?: number }
  | { tool: 'Edit'; inserted: string }
  | { tool: 'MultiEdit'; inserted: string[] }
  | { tool: 'NotebookEdit'; inserted: string };

export interface PresenceAnchor {
  from: number;
  to: number;
}

export interface PresenceSignal {
  agentId: string | null;
  path: string;
  at: number;
  kind: PresenceKind;
  fidelity: PresenceFidelity;
  source: PresenceSource;
  confidence: PresenceConfidence;
  edit?: ToolEdit;
  anchor?: PresenceAnchor;
}

export interface DrawnPresence extends PresenceSignal {
  label: string;
  accent: string;
}

export interface PresenceOverflow {
  kind: 'overflow';
  dropped: number;
  at: number;
}

export type PresenceIngestResult = PresenceSignal | PresenceOverflow | null;

export function isOverflow(r: PresenceIngestResult): r is PresenceOverflow {
  return !!r && (r as PresenceOverflow).kind === 'overflow';
}

export function isSignal(r: PresenceIngestResult): r is PresenceSignal {
  return !!r && !isOverflow(r);
}
