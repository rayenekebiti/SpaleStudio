import { useFileExplorerStore } from '../stores/file-explorer-store';
import { pathKey, withinRoot } from './automation-contract';
import type { AutomationContext } from './automation-extended';

const instance = crypto.randomUUID();
let version = 0;
useFileExplorerStore.subscribe((next, previous) => {
  if (next.rootPath !== previous.rootPath || next.showHidden !== previous.showHidden || next.showIgnored !== previous.showIgnored) version++;
});

export function explorerViewSnapshot(root: string, path: string) {
  const state = useFileExplorerStore.getState();
  if (!withinRoot(path, root)) throw Error('Explorer path is outside the approved project.');
  if (!state.rootPath || pathKey(state.rootPath) !== pathKey(path)) throw Error('The selected Explorer root changed; read explorer_view again.');
  return { path: state.rootPath, showHidden: state.showHidden, showIgnored: state.showIgnored, revision: `${instance}:${version}` };
}

export async function executeExplorer({ job, active, call }: AutomationContext): Promise<unknown> {
  const { operation, input: a, rootPath: root } = job;
  await active();
  if (operation === 'file_search') return call('automationNativeExecute', job.sessionId, job.requestId);
  if (operation !== 'explorer_view' && operation !== 'explorer_display') throw Error('Unsupported Explorer operation.');
  const current = () => {
    const view = explorerViewSnapshot(root, a.path);
    if (operation === 'explorer_display' && view.revision !== a.expectedRevision) throw Error('Explorer display preferences changed; read explorer_view again.');
    return view;
  };
  current();
  const checked = await call('automationCheckPaths', job.sessionId, job.requestId, [a.path]);
  if (checked === false || checked?.ok === false || checked?.success === false || checked?.error) throw Error('The application refused this Explorer path.');
  await active();
  const before = current();
  if (operation === 'explorer_view') return before;
  if (typeof a.showHidden !== 'boolean' || typeof a.showIgnored !== 'boolean') throw Error('Both display preferences must be explicit booleans.');
  if (before.showHidden !== a.showHidden) useFileExplorerStore.getState().toggleHidden();
  if (before.showIgnored !== a.showIgnored) useFileExplorerStore.getState().toggleShowIgnored();
  return { ...explorerViewSnapshot(root, a.path), refreshRequested: before.showHidden !== a.showHidden || before.showIgnored !== a.showIgnored };
}
