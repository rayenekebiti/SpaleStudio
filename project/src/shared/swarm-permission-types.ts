import type { ExternalConnection } from './external-agent-types';
export interface SwarmPermissionRequest {
  id: string; kind: 'setting' | 'action' | 'storage' | 'external'; from: string; archive: string;
  clientName?: string; workspaceName?: string; agentName?: string;
  key: string; value: string; previous: string; target: string;
  status: 'pending' | 'approved' | 'denied' | 'cancelled'; createdAt: number;
}
export interface SwarmPermissionSnapshot {
  revision: number; values: Record<string, string>; requests: SwarmPermissionRequest[];
  connection?: { available: boolean };
  external?: { available: boolean; helperPath: string; connections: ExternalConnection[] };
}
export interface SwarmPermissionResult { ok: boolean; error?: string; warning?: string; snapshot?: SwarmPermissionSnapshot }
