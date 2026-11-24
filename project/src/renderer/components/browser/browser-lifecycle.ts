import { reportResources } from '../../stores/resource-store';

export function browserWorkspaceScope(key: string): string {
  return key.startsWith('row:') ? key : `row:unowned:${key}`;
}

const owners = new Map<string, symbol>();
export function claimBrowserView(workspaceId: string) {
  const token = Symbol(workspaceId);
  owners.set(workspaceId, token);
  return {
    current: () => owners.get(workspaceId) === token,
    release: () => { if (owners.get(workspaceId) === token) owners.delete(workspaceId); },
  };
}
export function reportBrowserView(workspaceId: string, visible: boolean): void {
  reportResources(`browser:${workspaceId}`, [{ id: `browser:${workspaceId}`, owner: workspaceId,
    kind: 'browser', estimatedBytes: 0, priority: visible ? 'pinned' : 'normal', lastAccessed: Date.now(),
    visible, focused: visible, dirty: true, reconstructable: false, durable: false }]);
}
export function forgetBrowserView(workspaceId: string): void {
  reportResources(`browser:${workspaceId}`, []);
}
export function retireBrowserView(workspaceId: string): void {
  owners.delete(workspaceId);
  forgetBrowserView(workspaceId);
  void window.spalestudio.browserDestroy?.(workspaceId).catch(error => {
    console.warn('[browser] Could not close the workspace browser', error);
  });
}

export function visibleBrowserSlot(el: HTMLElement | null): boolean {
  if (!el?.isConnected || document.visibilityState === 'hidden') return false;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.hidden || node.inert || node.getAttribute('aria-hidden') === 'true') return false;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'
      || Number(style.opacity) <= 0) return false;
  }
  return true;
}
