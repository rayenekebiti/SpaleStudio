import { flushSync } from 'react-dom';
import { installCrossWindowObservers } from './cross-window-observers';
import { useOpenWorkspacesStore } from '../stores/open-workspaces-store';
import { useProjectStore } from '../stores/project-store';
import { useToastStore } from '../stores/toast-store';
import { panelLifecycleOwner } from './panel-lifecycle-owners';
import { useSwarmPopoutStore, type SwarmPopout } from './swarm-popout-state';

export { useSwarmPopoutStore, swarmPoppedOutElsewhere, type SwarmPopout } from './swarm-popout-state';

const bridge = () => window.spalestudio as unknown as { popoutClose?: (id: string) => Promise<unknown> };
let disposeWatchers: (() => void) | null = null;

const toast = (kind: 'info' | 'error' | 'warning', text: string) => useToastStore.getState().addToast(kind, text);
const currentProjectId = () => useProjectStore.getState().currentProject?.metadata.id ?? null;

export function swarmPopout(): SwarmPopout | null {
  return useSwarmPopoutStore.getState().popout;
}

export function focusSwarmPopout(): void {
  try { swarmPopout()?.win.focus(); } catch { }
}

function closeWindow(win: Window, id: string): void {
  const close = bridge().popoutClose;
  if (close) void close(id).catch(() => { try { win.close(); } catch { } });
  else try { win.close(); } catch { }
}

async function whenBlankReady(win: Window, id: string): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < 4000) {
    if (win.closed) return false;
    try {
      const doc = win.document;
      if (doc?.body && doc.readyState === 'complete'
        && (win.location.hash === `#spale-popout:${id}` || Date.now() - started > 1500)) return true;
    } catch { }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return false;
}

function buildDocument(win: Window): HTMLElement {
  const doc = win.document;
  doc.title = 'SpaleSwarm';
  const base = doc.createElement('base');
  base.href = document.baseURI;
  doc.head.prepend(base);
  doc.documentElement.style.height = '100%';
  doc.body.style.cssText = 'margin:0;height:100%;overflow:hidden;background:var(--bg-primary);color:var(--text-primary)';
  const container = doc.createElement('div');
  container.className = 'swarm-popout-root';
  container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;min-width:0;min-height:0';
  doc.body.append(container);
  return container;
}

function copyAttributes(from: Element, to: Element, skip: ReadonlySet<string> = new Set()): void {
  for (const attr of Array.from(to.attributes)) if (!skip.has(attr.name) && !from.hasAttribute(attr.name)) to.removeAttribute(attr.name);
  for (const attr of Array.from(from.attributes)) if (!skip.has(attr.name) && to.getAttribute(attr.name) !== attr.value) to.setAttribute(attr.name, attr.value);
}

function mirrorStyles(doc: Document): () => void {
  const clones = new Map<Node, Node>();
  const isSheet = (node: Node) => node.nodeName === 'STYLE'
    || (node.nodeName === 'LINK' && /(^|\s)stylesheet(\s|$)/i.test((node as HTMLLinkElement).rel));
  const add = (node: Node) => {
    if (!isSheet(node) || clones.has(node)) return;
    const clone = doc.importNode(node, true);
    clones.set(node, clone);
    let next = node.nextSibling;
    while (next && !clones.has(next)) next = next.nextSibling;
    doc.head.insertBefore(clone, next ? clones.get(next)! : null);
  };
  const remove = (node: Node) => { (clones.get(node) as ChildNode | undefined)?.remove(); clones.delete(node); };
  const topOf = (node: Node | null) => { while (node && node.parentNode !== document.head) node = node.parentNode; return node; };
  document.head.childNodes.forEach(add);
  copyAttributes(document.documentElement, doc.documentElement, new Set(['style']));
  doc.body.className = document.body.className;
  const heads = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'childList' && record.target === document.head) {
        record.removedNodes.forEach(remove);
        record.addedNodes.forEach(add);
        continue;
      }
      const top = topOf(record.target);
      const clone = top ? clones.get(top) as Element | undefined : undefined;
      if (!top || !clone) continue;
      if (record.type === 'attributes') copyAttributes(top as Element, clone);
      else clone.textContent = top.textContent;
    }
  });
  heads.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true });
  const roots = new MutationObserver(() => {
    copyAttributes(document.documentElement, doc.documentElement, new Set(['style']));
    doc.body.className = document.body.className;
  });
  roots.observe(document.documentElement, { attributes: true });
  roots.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  return () => { heads.disconnect(); roots.disconnect(); };
}

function watch(popout: SwarmPopout): () => void {
  const gone = () => { if (swarmPopout() === popout) attachSwarm({ reason: 'closed' }); };
  popout.win.addEventListener('pagehide', gone);
  const timer = window.setInterval(() => {
    if (swarmPopout() !== popout) return;
    if (popout.win.closed) { gone(); return; }
    try {
      if (popout.container.ownerDocument !== popout.win.document && popout.win.document?.body) {
        disposeMirror();
        const container = buildDocument(popout.win);
        disposeMirror = mirrorStyles(popout.win.document);
        popout = { ...popout, container };
        useSwarmPopoutStore.setState({ popout });
      }
    } catch { }
  }, 400);
  const check = () => {
    if (swarmPopout() !== popout) return;
    if (currentProjectId() !== popout.projectId) { attachSwarm({ reason: 'gone' }); return; }
    const row = useOpenWorkspacesStore.getState().entries.find(entry => entry.key === popout.rowKey);
    if (!row?.contents.includes('swarm') || (row.swarmWorkspaceId ?? null) !== popout.scope) attachSwarm({ reason: 'gone' });
  };
  const offRows = useOpenWorkspacesStore.subscribe(check);
  const offProject = useProjectStore.subscribe(check);
  const unload = () => closeWindow(popout.win, popout.id);
  window.addEventListener('pagehide', unload);
  let disposeMirror = mirrorStyles(popout.win.document);
  const stop = () => {
    window.clearInterval(timer);
    offRows(); offProject();
    window.removeEventListener('pagehide', unload);
    try { popout.win.removeEventListener('pagehide', gone); } catch { }
  };
  return () => { stop(); disposeMirror(); };
}

export async function detachSwarm(): Promise<boolean> {
  if (window.spalestudio?.isFloatingWindow?.()) return false;
  const state = useSwarmPopoutStore.getState();
  if (state.popout) { focusSwarmPopout(); return true; }
  if (state.opening) return false;
  const rows = useOpenWorkspacesStore.getState();
  const row = rows.entries.find(entry => entry.key === rows.activeKey);
  if (!row?.contents.includes('swarm')) { toast('info', 'Open the SpaleSwarm workspace first.'); return false; }
  const blocker = panelLifecycleOwner('dock_spale_swarm').blocker;
  if (blocker) { toast('info', blocker); return false; }
  const projectId = currentProjectId();
  const scope = row.swarmWorkspaceId ?? null;
  installCrossWindowObservers();
  const width = Math.round(Math.min(1400, Math.max(760, window.outerWidth * 0.7)));
  const height = Math.round(Math.min(960, Math.max(540, window.outerHeight * 0.8)));
  const left = Math.round(window.screenX + Math.max(0, (window.outerWidth - width) / 2) + 32);
  const top = Math.round(window.screenY + Math.max(0, (window.outerHeight - height) / 2) + 24);
  useSwarmPopoutStore.setState({ opening: true });
  const id = `swarm-${Date.now().toString(36)}`;
  let win: Window | null = null;
  try { win = window.open(`about:blank#spale-popout:${id}`, '_blank', `popup=yes,width=${width},height=${height},left=${left},top=${top}`); }
  catch { win = null; }
  const fail = (text: string) => {
    if (win) closeWindow(win, id);
    useSwarmPopoutStore.setState({ opening: false });
    toast('error', text);
    return false;
  };
  if (!win) return fail('SpaleSwarm could not open in its own window.');
  if (!await whenBlankReady(win, id)) return fail('SpaleSwarm could not open in its own window.');
  const now = useOpenWorkspacesStore.getState().entries.find(entry => entry.key === row.key);
  if (currentProjectId() !== projectId || !now?.contents.includes('swarm') || (now.swarmWorkspaceId ?? null) !== scope) {
    return fail('The workspace changed while SpaleSwarm was opening. Try again.');
  }
  const popout: SwarmPopout = { win, id, container: buildDocument(win), rowKey: row.key, scope, projectId };
  disposeWatchers = watch(popout);
  useSwarmPopoutStore.setState({ popout, opening: false });
  return true;
}

export function attachSwarm({ reason = 'user' }: { reason?: 'user' | 'closed' | 'gone' } = {}): void {
  const popout = swarmPopout();
  if (!popout) return;
  const blocker = reason === 'user' ? panelLifecycleOwner('dock_spale_swarm').blocker : null;
  if (blocker) { toast('info', blocker); return; }
  disposeWatchers?.();
  disposeWatchers = null;
  flushSync(() => useSwarmPopoutStore.setState({ popout: null, opening: false }));
  setTimeout(() => closeWindow(popout.win, popout.id), 0);
  if (reason !== 'user') return;
  const rows = useOpenWorkspacesStore.getState();
  if (rows.entries.some(entry => entry.key === popout.rowKey) && rows.activeKey !== popout.rowKey) rows.activate(popout.rowKey);
  window.focus();
}

export function toggleSwarmPopout(): void {
  if (swarmPopout()) attachSwarm();
  else void detachSwarm();
}
