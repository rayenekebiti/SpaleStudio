export type ToolWindowKind = 'board' | 'memory';
export type MemoryWindowTab = {kind:'note';id:string} | {kind:'hub';path:string} | {kind:'graph'};
export interface BoardWindowState {
  version: 1; kind: 'board'; boardId: string | null;
  context?: {rootPath:string;projectId?:string|null;boardId?:string};
}
export interface MemoryWindowState { version:1;kind:'memory';tabs:MemoryWindowTab[];active:MemoryWindowTab|null }
export type ToolWindowState = BoardWindowState | MemoryWindowState;
export interface ToolWindow { workspaceWindow?: boolean; id: string; kind: ToolWindowKind; title?: string; state?:ToolWindowState }

function stateString(value: unknown, max = 32768): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
}
function memoryTab(value: unknown): MemoryWindowTab | null {
  if (!value || typeof value !== 'object') return null;
  const tab = value as Record<string, unknown>;
  if (tab.kind === 'graph') return {kind:'graph'};
  if (tab.kind === 'note' && stateString(tab.id)) return {kind:'note',id:tab.id};
  if (tab.kind === 'hub' && stateString(tab.path)) return {kind:'hub',path:tab.path};
  return null;
}
export function parseToolWindowState(kind:ToolWindowKind,value:unknown):ToolWindowState|undefined {
  if (!value || typeof value !== 'object') return undefined;
  const state = value as Record<string, unknown>;
  if (state.version !== 1 || state.kind !== kind) return undefined;
  if (kind === 'board') {
    if (state.boardId !== null && !stateString(state.boardId,1024)) return undefined;
    let context:BoardWindowState['context'];
    if (state.context !== undefined) {
      if (!state.context || typeof state.context !== 'object') return undefined;
      const source = state.context as Record<string, unknown>;
      if (!stateString(source.rootPath)) return undefined;
      if (source.projectId !== undefined && source.projectId !== null && !stateString(source.projectId,1024)) return undefined;
      if (source.boardId !== undefined && !stateString(source.boardId,1024)) return undefined;
      context = {rootPath:source.rootPath,
        ...(source.projectId === null || stateString(source.projectId,1024) ? {projectId:source.projectId} : {}),
        ...(stateString(source.boardId,1024) ? {boardId:source.boardId} : {})};
    }
    return {version:1,kind:'board',boardId:state.boardId,...(context ? {context} : {})};
  }
  if (!Array.isArray(state.tabs)) return undefined;
  const tabs:MemoryWindowTab[] = [];
  const seen = new Set<string>();
  for (const value of state.tabs.slice(0,64)) {
    const tab = memoryTab(value);
    if (!tab) continue;
    const key = JSON.stringify(tab);
    if (!seen.has(key)) {seen.add(key);tabs.push(tab);}
  }
  const selected = memoryTab(state.active);
  const active = selected && seen.has(JSON.stringify(selected)) ? selected : null;
  return {version:1,kind:'memory',tabs,active};
}
export function toolWindowKind(id: string): ToolWindowKind | null {
  const match = /^dock_spale_(board|memory)_[a-zA-Z0-9-]{1,128}$/.exec(id);
  return match ? match[1] as ToolWindowKind : null;
}
export function parseToolWindows(value: unknown, seen = new Set<string>()): ToolWindow[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0,256).flatMap(row => {
    if (!row || typeof row.id !== 'string' || toolWindowKind(row.id) !== row.kind || seen.has(row.id)) return [];
    seen.add(row.id);
    const state = parseToolWindowState(row.kind, row.state);
    return [{id:row.id,kind:row.kind as ToolWindowKind,
      ...(typeof row.title === 'string' && row.title.length <= 256 ? {title:row.title} : {}),
      ...(state ? {state} : {}), ...(row.workspaceWindow === true ? {workspaceWindow:true} : {})}];
  });
}

export interface ToolWindowOwner { key: string; toolWindows?: readonly ToolWindow[] }
export function toolWindowOwner(rows: readonly ToolWindowOwner[], id: string): ToolWindowOwner | undefined {
  const kind=toolWindowKind(id);
  const owners=kind ? rows.filter(row=>row.toolWindows?.some(window=>window.id===id && window.kind===kind)) : [];
  return owners.length===1 ? owners[0] : undefined;
}
export function remapToolWindowConfig(rows: readonly ToolWindowOwner[], id: string, config: unknown, preferConfigState = false): any {
  const owner=toolWindowOwner(rows,id);
  if(!owner)return config;
  const window=owner.toolWindows!.find(window=>window.id===id)!;
  const previous=config && typeof config==='object' ? config : {};
  const currentState=parseToolWindowState(window.kind,(previous as any).toolWindowState);
  return {...previous,ownerRowKey:owner.key,toolInstanceId:id,toolWindowState:preferConfigState ? currentState ?? window.state : window.state ?? currentState};
}
export function toolWindowRestoreFilter(rows: readonly ToolWindowOwner[], authoritative = false): (id: string, config?: unknown) => boolean {
  const owners = new Map(rows.map(row => [row.key, new Map((row.toolWindows ?? []).map(window => [window.id, window.kind]))]));
  return (id, config) => {
    const kind = toolWindowKind(id);
    if (!kind) return true;
    if (toolWindowOwner(rows,id)) return true;
    const owner = config && typeof config === 'object' ? (config as { ownerRowKey?: unknown }).ownerRowKey : undefined;
    const windows = typeof owner === 'string' ? owners.get(owner) : undefined;
    return windows ? windows.get(id) === kind : !authoritative;
  };
}

export function pruneClosedToolWindows(node: unknown, keep: (id: string, config?: unknown) => boolean, remapConfig?: (id:string,config:unknown)=>unknown): any {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(value => pruneClosedToolWindows(value, keep, remapConfig));
  const source = node as Record<string, any>;
  const next = { ...source };
  if(source.type==='tab' && typeof source.id==='string' && remapConfig) next.config=remapConfig(source.id,source.config);
  if (next.layout) next.layout = pruneClosedToolWindows(next.layout, keep, remapConfig);
  if (Array.isArray(next.borders)) next.borders = pruneClosedToolWindows(next.borders, keep, remapConfig);
  if (Array.isArray(next.children)) {
    const children = next.children as any[];
    const selected = typeof next.selected === 'number' ? children[next.selected] : undefined;
    next.children = children.filter(child => child?.type !== 'tab' || typeof child.id !== 'string' || keep(child.id, child.config))
      .map(child => pruneClosedToolWindows(child, keep, remapConfig))
      .filter(child => !((child?.type === 'tabset' || child?.type === 'row') && Array.isArray(child.children) && child.children.length === 0));
    if (typeof next.selected === 'number') {
      const retained = selected?.id ? next.children.findIndex((child: any) => child?.id === selected.id) : -1;
      next.selected = retained >= 0 ? retained : Math.max(0, Math.min(next.selected, next.children.length - 1));
    }
  }
  return next;
}
