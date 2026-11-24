export interface AgentSecretRequest {
  id: string;
  agent: string;
  cli: string;
  workspace: string;
  project: string;
  projectName: string;
  label: string;
  reason: string;
  openedAt: number;
  closesAt: number;
}

export interface AgentSecretSavedKey {
  name: string;
  title: string;
  forgettable: boolean;
}

export interface AgentSecretSnapshot {
  requests: AgentSecretRequest[];
  saved: AgentSecretSavedKey[];
}

export type AgentSecretAnswer =
  | { action: 'give'; value: string; keep: boolean }
  | { action: 'saved'; name: string }
  | { action: 'refuse' }
  | { action: 'close' };

export interface AgentSecretResult {
  ok: boolean;
  error?: string;
  kept?: boolean | null;
}
