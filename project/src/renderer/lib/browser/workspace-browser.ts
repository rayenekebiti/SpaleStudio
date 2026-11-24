import { useBrowserStore } from '../../components/browser/browser-store';
import { browserWorkspaceScope } from '../../components/browser/browser-lifecycle';
import { rightPanelWorkspaceKey, useRightPanelStore } from '../../components/right-panel/right-panel-store';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { browserWebUrl } from './web-url';
import { useChatStore } from '../../stores/chat-store';
import { useDestinationStore } from '../../stores/destination-store';
import { chatBrowserScope, chatBrowserThread } from './chat-browser-scope';
export { browserWebUrl } from './web-url';

export function currentBrowserWorkspace(): string {
  if (useDestinationStore.getState().open === 'chat') return chatBrowserScope(useChatStore.getState().selectedId);
  return browserWorkspaceScope(rightPanelWorkspaceKey(useEnhancedWorkspaceStore.getState().currentWorkspaceId,
    useFileExplorerStore.getState().rootPath, useOpenWorkspacesStore.getState().activeKey));
}

export function showWorkspaceBrowser(scope: string): void {
  const panel = useRightPanelStore.getState();
  panel.setView('browser', scope);
  if (scope === currentBrowserWorkspace()) { panel.setWorkspace(scope); panel.setCollapsed(false); }
}

export function openWorkspaceBrowser(raw: string, requestedScope?: string): boolean {
  const url = browserWebUrl(raw);
  return !!url && openTab(url, requestedScope);
}

export function showDrivenBrowser(scope: string): void {
  useBrowserStore.getState().markDriven(scope);
  showWorkspaceBrowser(scope);
}

export function openBlankWorkspaceBrowser(scope: string, driven = false): boolean {
  if (!openTab('about:blank', scope)) return false;
  if (driven) useBrowserStore.getState().markDriven(scope);
  return true;
}

function openTab(url: string, requestedScope?: string): boolean {
  const selected = currentBrowserWorkspace();
  const scope = requestedScope ?? selected;
  const row = useOpenWorkspacesStore.getState().entries.find(row => `row:${row.key}` === scope);
  const chatId = chatBrowserThread(scope);
  if (requestedScope && !row && !(chatId && useChatStore.getState().threads[chatId])) return false;
  const browser = useBrowserStore.getState();
  if (scope === selected && browser.workspaceId !== scope) browser.hydrate(scope, row?.workspaceId);
  if (!useBrowserStore.getState().openUrlForWorkspace(scope, url, row?.workspaceId)) return false;
  const panel = useRightPanelStore.getState();
  panel.setView('browser', scope);
  if (scope === selected) { panel.setWorkspace(scope); panel.setCollapsed(false); }
  return true;
}
