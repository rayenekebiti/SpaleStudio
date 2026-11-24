import { terminalArchiveId } from '../terminal-io';
import { terminalRemote } from '../../stores/terminal-remote-store';
import { useSettingsStore } from '../../stores/settings-store';
import { useToastStore } from '../../stores/toast-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { useSwarmStore } from '../../stores/swarm-store';
import { useProjectStore } from '../../stores/project-store';
import { agentBrowserOwner } from './agent-browser-owner';
import { browserWebUrl, currentBrowserWorkspace, openBlankWorkspaceBrowser, showDrivenBrowser, openWorkspaceBrowser, showWorkspaceBrowser } from './workspace-browser';
import { chatBrowserOwner, openChatBrowser } from './chat-browser';
export { urlsToOpen } from './url-intent';
export type BrowserTarget = 'app' | 'system';
export function browserTarget(): BrowserTarget {
  return useSettingsStore.getState().settings?.browserTarget === 'system' ? 'system' : 'app';
}
export function openInAppBrowser(url: string): void { openWorkspaceBrowser(url); }
export function openUrl(raw: string, target: BrowserTarget = browserTarget()): void {
  const url = browserWebUrl(raw);
  if (!url) return;
  if (target === 'system') { void window.spalestudio.openExternalUrl(url); return; }
  openInAppBrowser(url);
}

type SessionSource = (sessionId: string) => string | null;
const sources: SessionSource[] = [];
export function registerAgentSessionSource(source: SessionSource): () => void {
  sources.push(source);
  return () => { const index = sources.indexOf(source); if (index >= 0) sources.splice(index, 1); };
}

export function openAgentBrowser(sessionId: string, url: string, expectedArchiveId?: string): boolean {
  const session = useTerminalStore.getState().sessions.find(session => session.id === sessionId);
  if (!session || (expectedArchiveId !== undefined && expectedArchiveId !== (terminalArchiveId(sessionId) ?? session.archiveId))) return false;
  const owner = agentBrowserOwner(session, useOpenWorkspacesStore.getState().entries,
    Object.values(useSwarmStore.getState().swarms), useEnhancedWorkspaceStore.getState().currentWorkspaceId,
    useProjectStore.getState().currentProject?.metadata.id ?? null);
  if (!owner || !openWorkspaceBrowser(url, owner.scope)) return false;
  const label = sources.map(source => source(sessionId)).find(Boolean) || owner.label;
  useToastStore.getState().addToast('info', label + ' sent a page to its Browser.');
  return true;
}

async function bindAgentBrowser(sessionId: string, archiveId: string, nonce: string, remote = false): Promise<void> {
  const scope = sessionId.startsWith('chat-browser:') ? await chatBrowserOwner(sessionId, archiveId) : terminalBrowser(sessionId, archiveId, remote);
  if (!scope) return;
  const bound = await window.spalestudio.browserBridgeBind?.(nonce, scope);
  if (bound?.ok) showWorkspaceBrowser(scope);
}

function terminalBrowser(sessionId: string, archiveId: string, remote = false): string | null {
  const session = useTerminalStore.getState().sessions.find(session => session.id === sessionId);
  if (!session || archiveId !== (terminalArchiveId(sessionId) ?? session.archiveId)) return null;
  if (remote && !terminalRemote(sessionId)) return null;
  return agentBrowserOwner(session, useOpenWorkspacesStore.getState().entries,
    Object.values(useSwarmStore.getState().swarms), useEnhancedWorkspaceStore.getState().currentWorkspaceId,
    useProjectStore.getState().currentProject?.metadata.id ?? null, remote)?.scope ?? null;
}

let installed: (() => void) | null = null;
export function installAgentUrlWatcher(): void {
  if (installed || typeof window === 'undefined') return;
  const offRequest = window.spalestudio.onAgentWorkspaceRequest?.(request => {
    if (request.action === 'browser-bind') { void bindAgentBrowser(request.from, request.fromArchiveId, request.nonce, request.remote === true); return; }
    if (request.action === 'browser-page') {
      if (request.live) showDrivenBrowser(request.workspaceId);
      else openBlankWorkspaceBrowser(request.workspaceId, true);
      return;
    }
    if (request.action !== 'browser' || !request.fromArchiveId) return;
    if (request.from.startsWith('chat-browser:')) {
      void openChatBrowser(request.from, request.fromArchiveId, request.url);
      return;
    }
    openAgentBrowser(request.from, request.url, request.fromArchiveId);
  });
  const told = new Set<string>();
  const offAsk = window.spalestudio.onBrowserBridge?.(state => {
    for (const ask of state.asking) {
      if (told.has(ask.id)) continue;
      told.add(ask.id);
      if (state.workspaceId !== currentBrowserWorkspace()) useToastStore.getState().addToast('info', `${ask.name} wants to use its Browser. Answer it there.`, 8000);
    }
  });
  installed = () => { offRequest?.(); offAsk?.(); installed = null; };
}
export function forgetOpened(_sessionId?: string): void {}
if (import.meta.hot) import.meta.hot.dispose(() => installed?.());
