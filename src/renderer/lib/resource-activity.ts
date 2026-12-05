import './resource-notices';
import { swarmDebugBytes } from './swarm/debug-log';
import { focusCacheBytes } from './swarm/agent-focus';
import { useTerminalStore, terminalInstances, pendingScrollback } from '../stores/terminal-store';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { reportResources, useResourceStore } from '../stores/resource-store';
import { terminalIOResources } from './terminal-io';
import { stringBytes } from './byte-budget';
import type { ResourceDescriptor } from '../../shared/resource-types';

const accessed = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;
function measure(): void {
  timer = null;
  const now = Date.now();
  const live = new Set<string>();
  const terminalIO = new Map(terminalIOResources().map(r => [r.id, r]));
  const resources: ResourceDescriptor[] = [];
  for (const session of useTerminalStore.getState().sessions) {
    const id = `terminal:${session.id}`;
    live.add(id);
    const element = terminalInstances.get(session.id)?.element;
    const rect = element?.getBoundingClientRect();
    const style = element ? getComputedStyle(element) : null;
    const visible = !document.hidden && !!rect && rect.width > 0 && rect.height > 0 && style?.visibility !== 'hidden' && !element?.closest('[hidden], [inert]');
    const focused = visible && !!element?.contains(document.activeElement);
    if (visible || !accessed.has(id)) accessed.set(id, now);
    resources.push({ id, owner: session.id, kind: 'terminal', estimatedBytes: (terminalIO.get(session.id)?.bytes ?? 0) + stringBytes(pendingScrollback.get(session.id) ?? ''),
      priority: visible ? 'pinned' : session.isActive ? 'high' : 'normal', lastAccessed: accessed.get(id)!, visible, focused,
      dirty: false, reconstructable: false, durable: false });
  }
  const files = useFileExplorerStore.getState();
  for (const file of files.openFiles) {
    const id = `editor:dock:${file.path}`;
    live.add(id);
    const visible = !document.hidden && files.activeFilePath === file.path;
    if (visible || !accessed.has(id)) accessed.set(id, now);
    resources.push({ id, owner: file.path, kind: 'editor', estimatedBytes: stringBytes(file.content) + (file.content === file.originalContent ? 0 : stringBytes(file.originalContent)),
      priority: file.isDirty || visible ? 'pinned' : 'normal', lastAccessed: accessed.get(id)!, visible, focused: visible,
      dirty: file.isDirty, reconstructable: !file.isDirty, durable: !file.isDirty });
  }
  for (const id of accessed.keys()) if (!live.has(id)) accessed.delete(id);
  if (swarmDebugBytes() > 0) resources.push({ id: 'cache:swarm-debug', owner: 'renderer', kind: 'debug', estimatedBytes: swarmDebugBytes(), priority: 'disposable',
    lastAccessed: now, visible: false, focused: false, dirty: false, reconstructable: true, durable: false });
  resources.push({ id: 'cache:focus', owner: 'renderer', kind: 'cache', estimatedBytes: focusCacheBytes(), priority: 'low',
    lastAccessed: now, visible: false, focused: false, dirty: false, reconstructable: true, durable: false });
  reportResources('working-state', resources);
}
function schedule(): void { if (!timer) timer = setTimeout(measure, 500); }
if (typeof window !== 'undefined' && window.spalestudio) {
  const offTerminal = useTerminalStore.subscribe(schedule);
  const offFiles = useFileExplorerStore.subscribe(schedule);
  const offResources = useResourceStore.subscribe(schedule);
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('focus', schedule);
  const fallback = setInterval(schedule, 5_000);
  schedule();
  window.addEventListener('pagehide', () => {
    offTerminal(); offFiles(); offResources(); clearInterval(fallback);
    if (timer) clearTimeout(timer);
    document.removeEventListener('visibilitychange', schedule); window.removeEventListener('focus', schedule);
  }, { once: true });
}
