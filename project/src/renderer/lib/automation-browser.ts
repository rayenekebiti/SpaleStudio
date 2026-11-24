import { useBrowserStore } from '../components/browser/browser-store';
import { automationBrowserController, recoverAutomationBrowser } from './automation-browser-controller';
import type { AutomationContext } from './automation-extended';

const instance = crypto.randomUUID();
let version = 0;
const viewIdentity = (s: ReturnType<typeof useBrowserStore.getState>) => {
  const tab = s.tabs.find(t => t.id === s.activeTabId);
  return JSON.stringify([s.workspaceId, s.activeTabId, s.fullscreen, s.status, s.panelMounted, s.mountError, tab]);
};
useBrowserStore.subscribe((s, p) => { if (viewIdentity(s) !== viewIdentity(p)) version++; });
export function browserViewSnapshot(scope: string) {
  const s = useBrowserStore.getState();
  if (s.workspaceId !== scope) throw Error('Only the current browser workspace can be controlled.');
  const controller = automationBrowserController(scope);
  return { scope, viewRevision: `${instance}:${version}:${controller ?? 'unmounted'}`, controller, tabId: s.activeTabId, status: s.status, panelMounted: s.panelMounted, fullscreen: s.fullscreen, mountError: s.mountError };
}
export function requireBrowserView(scope: string, expected: string) {
  const current = browserViewSnapshot(scope);
  if (current.viewRevision !== expected) throw Error('Browser tab, page or panel changed; read browser_page_snapshot again.');
  return current;
}
export async function executeBrowser({ job, active, call }: AutomationContext): Promise<unknown> {
  const a = job.input;
  await active();
  switch (job.operation) {
    case 'browser_page_snapshot': {
      const view = browserViewSnapshot(a.scope);
      const page = await call('automationNativeExecute', job.sessionId, job.requestId);
      requireBrowserView(a.scope, view.viewRevision);
      return { ...view, page, note: 'Page revision binds navigation/load/title/viewport identity, not changing DOM pixels. URL credentials, query and fragment are withheld.' };
    }
    case 'browser_capture': {
      const view = requireBrowserView(a.scope, a.expectedViewRevision);
      if (!view.controller || !view.panelMounted || view.status !== 'mounted') throw Error('Open the browser panel and wait for the reviewed page to finish loading.');
      return call('automationNativeExecute', job.sessionId, job.requestId);
    }
    case 'browser_fullscreen': {
      const view = requireBrowserView(a.scope, a.expectedViewRevision);
      if (!view.controller || !view.panelMounted) throw Error('The browser panel is not active.');
      useBrowserStore.getState().setFullscreen(a.fullscreen);
      return browserViewSnapshot(a.scope);
    }
    case 'browser_recover': {
      const view = requireBrowserView(a.scope, a.expectedViewRevision);
      if (!view.controller) throw Error('Open the browser panel before recovery.');
      recoverAutomationBrowser(a.scope, view.controller);
      return { accepted: true, scope: a.scope, note: 'The existing BrowserPanel recovery controller is rebuilding this native page. In-page state may be lost. Poll browser_page_snapshot for completion.' };
    }
    default: throw Error('Unsupported browser operation.');
  }
}
