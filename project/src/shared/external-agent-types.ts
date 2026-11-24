export interface ExternalAgentTarget {
  workspaceId: string; workspaceName: string; rootPath: string;
  agentId: string; agentName: string; terminalId: string; archiveId: string;
}
export interface ExternalAgentMessage {
  connectionId: string; clientName: string; target: ExternalAgentTarget; id: string; text: string;
}
export interface ExternalConnection {
  id: string; name: string; workspace: string; agent: string; status: string;
  remembered: boolean; canSend: boolean; createdAt: number; expiresAt: number;
}
