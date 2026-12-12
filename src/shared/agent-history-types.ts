export interface AgentHistoryEntry {
  id: string;
  sessionId: string;
  provider: string;
  title: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  mode: 'terminal' | 'gui';
  nativeSessionId?: string;
}

export interface AgentHistoryRecord {
  seq: number;
  kind: string;
  data?: string;
  text?: string;
  at?: number;
  cols?: number;
  rows?: number;
  endCursor?: number;
}

export interface AgentHistoryResult {
  ok: boolean;
  error?: string;
  entry?: AgentHistoryEntry;
  matchKind?: 'launch-metadata';
  entries?: AgentHistoryEntry[];
  draft?: string;
  draftRevision?: number;
  more?: boolean;
  nextBefore?: string;
  records?: AgentHistoryRecord[];
  cursor?: number;
  nextCursor?: number;
  fileBytes?: number;
  eof?: boolean;
}

export interface ProviderHistoryEntry {
  id: string;
  provider: string;
  title: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProviderHistoryResult {
  entries?: ProviderHistoryEntry[];
  /** `time`: when the CLI wrote the row, in milliseconds since 1970, when its record says. */
  messages?: Array<{ id: string; role: 'user' | 'assistant' | 'tool' | 'system'; text: string; callId?: string; failed?: boolean; model?: string; effort?: string; time?: number }>;
  more?: boolean;
  nextOffset?: number;
  cursor?: string;
  nextCursor?: string;
  title?: string;
  cwd?: string;
}
