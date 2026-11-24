export interface UsageSourceCount {
  source: string;
  count: number;
}

export interface WorkspaceAgentCount {
  id: string;
  agents: number;
}

declare module '../../../shared/types' {
  interface IpcApi {
    usageSummary?: (sinceMs: number) => Promise<UsageSourceCount[]>;
    workspaceAgentCounts?: (projectId?: string | null) => Promise<WorkspaceAgentCount[]>;
  }
}
