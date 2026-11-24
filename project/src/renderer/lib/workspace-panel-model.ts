import type { OpenEntry, OpenKind, OpenRowsSnapshot } from '../stores/open-workspaces-store';
import { toolWindowKind } from './tool-windows';

export interface WorkspacePanel {
  id: string; name: string; component: string; config?: Record<string, unknown>;
}
const excluded = new Set(['terminal','agent','editor','explorer']);
export function parseWorkspacePanels(value: unknown, seen = new Set<string>()): WorkspacePanel[] {
  if (!Array.isArray(value)) return [];
  const local = new Set<string>();
  return value.slice(0,256).flatMap(p => {
    if (!p || typeof p.id !== 'string' || !/^[\w:.-]{1,256}$/.test(p.id) || local.has(p.id) || (p.component !== 'spale-swarm' && seen.has(p.id))
      || typeof p.component !== 'string' || !/^[\w:.-]{1,128}$/.test(p.component) || excluded.has(p.component)
      || typeof p.name !== 'string' || p.name.length > 256) return [];
    local.add(p.id);
    if (p.component !== 'spale-swarm') seen.add(p.id);
    const config = p.config && typeof p.config === 'object' && !Array.isArray(p.config) ? p.config : undefined;
    return [{ id:p.id, name:p.name, component:p.component, ...(config ? {config} : {}) }];
  });
}
export function workspacePanelKind(panel: WorkspacePanel): OpenKind {
  return panel.component === 'spale-swarm' ? 'swarm' : panel.component === 'spalecontest-memory' ? 'memory'
    : panel.component === 'spale-board' ? 'board' : 'windows';
}
export function workspacePanelMoveReason(source: OpenEntry, target: OpenEntry, panel: WorkspacePanel): string | undefined {
  if (target.spaceDraftId) return 'Finish setting up this workspace first.';
  if (panel.component === 'spale-swarm' && target.contents.includes('swarm') && source.key !== target.key
    && target.swarmWorkspaceId !== source.swarmWorkspaceId) return 'This workspace already has a SpaleSwarm window.';
  return undefined;
}
export function planWorkspacePanelMove(snapshot: OpenRowsSnapshot, panel: WorkspacePanel, sourceKey: string, targetKey: string): OpenRowsSnapshot {
  if (!parseWorkspacePanels([panel]).length) throw Error('This window cannot be moved.');
  const source = snapshot.entries.find(row => row.key === sourceKey), target = snapshot.entries.find(row => row.key === targetKey);
  if (!source || !target) throw Error('A workspace closed. Choose an open workspace again.');
  const reason = workspacePanelMoveReason(source,target,panel); if (reason) throw Error(reason);
  const kind = workspacePanelKind(panel), toolKind = toolWindowKind(panel.id);
  const tool = source.toolWindows?.find(w => w.id === panel.id);
  const moved = { ...panel, config: { ...panel.config, ownerRowKey:targetKey, placement:{mode:'cell',index:256} } };
  const entries: OpenEntry[] = [];
  for (const row of snapshot.entries) {
    if (row.key !== sourceKey && row.key !== targetKey) { entries.push(row); continue; }
    let workspacePanels = (row.workspacePanels ?? []).filter(p => p.id !== panel.id);
    let toolWindows = (row.toolWindows ?? []).filter(w => w.id !== panel.id);
    let contents = [...row.contents];
    let swarmWorkspaceId = row.swarmWorkspaceId;
    if (row.key === sourceKey) {
      const another = toolWindows.some(w => w.kind === kind) || workspacePanels.some(p => workspacePanelKind(p) === kind);
      if (!another) contents = contents.filter(k => k !== kind);
      if (kind === 'swarm') swarmWorkspaceId = undefined;
    }
    if (row.key === targetKey) {
      workspacePanels = [...workspacePanels,moved];
      if (toolKind) toolWindows = [...toolWindows,{...tool,id:panel.id,kind:toolKind,workspaceWindow:true}];
      if (!contents.includes(kind)) contents.push(kind);
      if (kind === 'swarm') swarmWorkspaceId = source.swarmWorkspaceId;
    }
    if (!contents.length && workspacePanels.length) contents.push('windows');
    if (!contents.length) continue;
    entries.push({...row,contents,workspacePanels,toolWindows,swarmWorkspaceId,
      frontView:'workspace', ...(contents[0] === 'windows' && !row.renamed ? {name:workspacePanels[0]?.name || 'Workspace',renamed:true} : {})});
  }
  return {entries,activeKey:targetKey};
}
export function workspacePanelCanSeparate(panel: WorkspacePanel): boolean {
  return panel.component === 'spale-swarm' || !!toolWindowKind(panel.id);
}
function withoutPanel(row: OpenEntry, panel: WorkspacePanel): OpenEntry | null {
  const kind = workspacePanelKind(panel);
  const workspacePanels = (row.workspacePanels ?? []).filter(p => p.id !== panel.id);
  const toolWindows = (row.toolWindows ?? []).filter(w => w.id !== panel.id);
  const another = toolWindows.some(w => w.kind === kind) || workspacePanels.some(p => workspacePanelKind(p) === kind);
  const contents = another ? [...row.contents] : row.contents.filter(k => k !== kind);
  if (!contents.length && workspacePanels.length) contents.push('windows');
  if (!contents.length) return null;
  return {...row,contents,workspacePanels,toolWindows,
    swarmWorkspaceId: kind === 'swarm' ? undefined : row.swarmWorkspaceId,
    frontView: row.frontView === panel.id ? 'workspace' : row.frontView};
}
export function workspacePanelSeparateReason(source: OpenEntry, panel: WorkspacePanel): string | undefined {
  if (!workspacePanelCanSeparate(panel)) return 'Only SpaleSwarm, Board and Memory can have a workspace of their own.';
  if (!withoutPanel(source, panel)) return 'This window already has its own workspace.';
  return undefined;
}
export function planWorkspacePanelSeparate(snapshot: OpenRowsSnapshot, panel: WorkspacePanel, sourceKey: string, ownKey: string): OpenRowsSnapshot {
  if (!parseWorkspacePanels([panel]).length) throw Error('This window cannot be moved.');
  const source = snapshot.entries.find(row => row.key === sourceKey);
  if (!source) throw Error('A workspace closed. Choose an open workspace again.');
  if (snapshot.entries.some(row => row.key === ownKey)) throw Error('Choose again.');
  const reason = workspacePanelSeparateReason(source, panel); if (reason) throw Error(reason);
  const rest = withoutPanel(source, panel)!;
  const toolKind = toolWindowKind(panel.id);
  let own: OpenEntry;
  if (panel.component === 'spale-swarm') {
    own = {key:ownKey,kind:'swarm',name:'SpaleSwarm',contents:['swarm'],renamed:false,
      ...(source.swarmWorkspaceId ? {swarmWorkspaceId:source.swarmWorkspaceId} : {})};
  } else {
    const {workspaceWindow:_retained,...tool} = source.toolWindows?.find(w => w.id === panel.id) ?? {id:panel.id,kind:toolKind!};
    own = {key:ownKey,kind:toolKind!,name:toolKind === 'board' ? 'SpaleBoard' : 'SpaleMemory',contents:[toolKind!],renamed:false,
      toolWindows:[{...tool,id:panel.id,kind:toolKind!}],frontView:panel.id};
  }
  return {entries:[...snapshot.entries.map(row => row.key === sourceKey ? rest : row),own],activeKey:ownKey};
}
export function withoutWorkspacePanel<T>(layout: T, id: string): T {
  const walk = (value: any): any => {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.filter(v => !(v?.type === 'tab' && v.id === id)).map(walk);
    return Object.fromEntries(Object.entries(value).map(([key,v]) => [key, key === 'config' ? v : walk(v)]));
  };
  return walk(layout);
}
