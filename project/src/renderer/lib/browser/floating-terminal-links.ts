import { useFloatingStore } from '../../stores/floating-store';
import { ensureWorkspace, useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useProjectStore } from '../../stores/project-store';
import { useSwarmStore } from '../../stores/swarm-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { floatingTerminalOwner } from './floating-terminal-owner';
import { browserWebUrl, openWorkspaceBrowser } from './workspace-browser';

type LinkRequest = Parameters<Parameters<Window['spalestudio']['onFloatTerminalLink']>[0]>[0];
const unavailable = 'This terminal’s workspace is no longer available. Open a workspace and try again.';

async function receiveTerminalLink(request: LinkRequest): Promise<void> {
  let error: string | undefined;
  try {
    const url = browserWebUrl(request.url);
    if (!url) throw Error('Only HTTP or HTTPS links can open in Browser.');
    const projectId = useProjectStore.getState().currentProject?.metadata.id ?? null;
    const owner = () => floatingTerminalOwner(request, useFloatingStore.getState().floatingPanels,
      useTerminalStore.getState().sessions, useOpenWorkspacesStore.getState().entries,
      Object.values(useSwarmStore.getState().swarms), projectId);
    const row = owner();
    if (!row || Date.now() >= request.expiresAt) throw Error(unavailable);
    if (!await ensureWorkspace(row.workspaceId)) throw Error('The workspace switch was canceled; the link was not opened.');
    if (projectId !== (useProjectStore.getState().currentProject?.metadata.id ?? null)
      || owner()?.key !== row.key || Date.now() >= request.expiresAt) throw Error(unavailable);
    useOpenWorkspacesStore.getState().activate(row.key);
    if (useOpenWorkspacesStore.getState().activeKey !== row.key) throw Error('This workspace could not be selected; the link was not opened.');
    if (!openWorkspaceBrowser(url, `row:${row.key}`)) throw Error('Browser could not open this link. Please try again.');
  } catch (reason) {
    error = reason instanceof Error ? reason.message : 'Browser could not open this link. Please try again.';
  }
  await window.spalestudio.floatTerminalLinkAck(request.requestId, error).catch(() => { });
}

export function installFloatingTerminalLinks(): (() => void) | undefined {
  if (window.spalestudio.isFloatingWindow?.()) return undefined;
  return window.spalestudio.onFloatTerminalLink?.(request => { void receiveTerminalLink(request); });
}
