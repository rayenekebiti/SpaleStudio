import type { SpvTerminalConfig, TerminalSession, WorkspaceData } from '../../shared/types';

export async function withWorkspaceTerminalHistory<T extends Partial<WorkspaceData>>(data: T): Promise<T> {
  if (!data.id || !data.terminalConfigs?.some((config) => !config.historyKey)) return data;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data.id));
  const scope = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return {
    ...data,
    terminalConfigs: data.terminalConfigs.map((config, index) => config.historyKey ? config : {
      ...config,
      historyKey: `workspace-${scope}-${index}`,
    }),
  };
}

export interface WorkspaceHistoryBinding {
  sessionId: string;
  historyKey: string;
}

export interface WorkspaceHistoryBranch {
  data: Partial<WorkspaceData>;
  bindings: WorkspaceHistoryBinding[];
}

interface HistoryReader {
  terminalContinuation: (historyKey: string, fallbackArchiveId?: string) => Promise<{
    latestArchiveId: string | null;
  }>;
}

export async function prepareWorkspaceHistoryBranch(
  data: Partial<WorkspaceData>,
  sessions: readonly TerminalSession[],
  history: HistoryReader,
  newKey: () => string = () => crypto.randomUUID(),
): Promise<WorkspaceHistoryBranch> {
  const source = await withWorkspaceTerminalHistory(data);
  const bindings: WorkspaceHistoryBinding[] = [];
  const configs: SpvTerminalConfig[] = [];
  for (const [index, config] of (source.terminalConfigs ?? []).entries()) {
    const sessionId = source.terminalSessionIds?.[index];
    const session = sessionId ? sessions.find((candidate) => candidate.id === sessionId && !candidate.background) : undefined;
    const oldKey = session?.historyKey || config.historyKey;
    const fallbackArchiveId = session?.archiveId || config.archiveId;
    const archiveId = oldKey
      ? (await history.terminalContinuation(oldKey, fallbackArchiveId)).latestArchiveId ?? fallbackArchiveId
      : fallbackArchiveId;
    const historyKey = newKey();
    configs.push({ ...config, historyKey, archiveId });
    if (session) bindings.push({ sessionId: session.id, historyKey });
  }
  return { data: { ...source, terminalConfigs: configs }, bindings };
}
