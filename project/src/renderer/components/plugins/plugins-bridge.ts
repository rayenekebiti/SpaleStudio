import type { McpSyncResult } from '../../../shared/types';


export interface McpRemoveToolResult {
  tool: string;
  displayName: string;
  ok: boolean;
  removed: boolean;
  skipped: boolean;
  skippedReason: string | null;
  backupPath: string | null;
  error: string | null;
}

export interface McpRemoveResult {
  name: string;
  results: McpRemoveToolResult[];
}

declare module '../../../shared/types' {
  interface IpcApi {
    mcpSyncTo?: (name: string, tools: string[]) => Promise<{
      canonicalCount: number;
      results: McpSyncResult[];
      needsKey: string[];
    }>;

    mcpRemoveFromAll?: (name: string) => Promise<McpRemoveResult>;

    mcpRemoveFrom?: (name: string, tools: string[]) => Promise<McpRemoveResult>;
  }
}
