import { isChatDockTab } from '../lib/chat-dock-layout';
import { create } from 'zustand';
import { useToastStore } from './toast-store';
import { terminalStartupPresented, terminalStartupScope } from '../lib/terminal-io';
import { captureFloatingTerminalOwner } from '../lib/browser/floating-terminal-owner';

export function refuseSwarmUndock(component: string): boolean {
  if (component !== 'spale-swarm') return false;
  useToastStore.getState().addToast('info', 'Use Detach in the SpaleSwarm header to open it in a window of its own.', 6500);
  return true;
}

export interface ProjectFloatingPanel {
  panelId: string;
  component: string;
  config?: any;
  alwaysOnTop: boolean;
}

interface FloatingStore {
  floatingPanels: Record<string, ProjectFloatingPanel>;

  undockPanel: (panelId: string, component: string, config?: any) => Promise<void>;
  dockBackPanel: (panelId: string) => void;
  isFloating: (panelId: string) => boolean;
  setAlwaysOnTop: (panelId: string, value: boolean) => void;

  _handleFloatClosed: (panelId: string) => void;
  _handleDockBackReceived: (panelId: string, component: string, config: any) => void;
}

const returnedPanels = new Map<string, ProjectFloatingPanel>();
function panelMetadata(panelId: string, component: string, config: any): ProjectFloatingPanel {
  const { editorFiles, content, scrollback, session, startupPresented, startupScope, ...rest } = config ?? {};
  return { panelId, component, alwaysOnTop: !!config?.alwaysOnTop, config: {
    ...rest, ...(session?.id ? { sessionId: session.id } : {}),
    ...(Array.isArray(editorFiles) ? { editorFilePaths: editorFiles.map((file: any) => file.path) } : {}),
  } };
}

export function snapshotProjectFloatingPanels(): ProjectFloatingPanel[] {
  return Object.values(useFloatingStore.getState().floatingPanels).filter(panel => !isChatDockTab(panel.panelId,panel.component)).map(panel =>
    panelMetadata(panel.panelId, panel.component, { ...panel.config, alwaysOnTop: panel.alwaysOnTop }));
}

export async function dockProjectFloatingPanels(): Promise<ProjectFloatingPanel[]> {
  const panels: ProjectFloatingPanel[] = [];
  const ids = await window.spalestudio.floatGetIds();
  for (const panelId of ids) {
    returnedPanels.delete(panelId);
    await window.spalestudio.floatRequestDockBack(panelId);
    const received = returnedPanels.get(panelId);
    if (!received) throw new Error('A detached panel closed without returning its state. The project was kept open.');
    if (!isChatDockTab(received.panelId,received.component)) panels.push(received);
    returnedPanels.delete(panelId);
  }
  if ((await window.spalestudio.floatGetIds()).length) throw new Error('Another detached panel opened. Close it before switching projects.');
  return panels;
}

export async function restoreProjectFloatingPanels(panels: ProjectFloatingPanel[], idMap: Record<string, string> = {}): Promise<void> {
  panels = panels?.filter(panel => panel && !isChatDockTab(panel.panelId,panel.component));
  if (!panels?.length) return;
  const [{ useDockStore }, { useTerminalStore, terminalSerializeAddons }, { useFileExplorerStore }, { useEditorAssistStore }] = await Promise.all([
    import('./dock-store'), import('./terminal-store'), import('./file-explorer-store'), import('./editor-assist-store'),
  ]);
  for (const panel of panels ?? []) {
    if (!panel || typeof panel.panelId !== 'string' || typeof panel.component !== 'string') continue;
    const dock = useDockStore.getState();
    let config = { ...panel.config, floatingBoundsKey: panel.panelId };
    let panelId = panel.panelId;
    let paths: string[] = [];
    if (panel.component === 'terminal' || panel.component === 'agent') {
      const oldId = config.sessionId;
      const sessionId = idMap[oldId] ?? oldId;
      const session = useTerminalStore.getState().sessions.find(value => value.id === sessionId);
      if (!session) continue;
      if (oldId && panelId.endsWith(oldId)) panelId = panelId.slice(0, -oldId.length) + sessionId;
      let scrollback: string | undefined;
      try { scrollback = terminalSerializeAddons.get(sessionId)?.serialize(); } catch { }
      config = { ...config, sessionId, session, scrollback };
    }
    if (config.placement?.hostSessionId) config.placement = { ...config.placement, hostSessionId: idMap[config.placement.hostSessionId] ?? config.placement.hostSessionId };
    if (panel.component === 'editor') {
      paths = Array.isArray(config.editorFilePaths) ? config.editorFilePaths : [config.filePath];
      const editorFiles = useFileExplorerStore.getState().openFiles.filter(file => paths.includes(file.path));
      if (!editorFiles.length) continue;
      const assist = useEditorAssistStore.getState();
      config = { ...config, editorFiles: editorFiles.map(file => ({ ...file })),
        filePath: editorFiles.some(file => file.path === config.filePath) ? config.filePath : editorFiles[0].path,
        activeFilePath: useFileExplorerStore.getState().activeFilePath,
        editorAssist: { openFor: { ...assist.openFor }, width: assist.width }, alwaysOnTop: panel.alwaysOnTop };
    }
    await useFloatingStore.getState().undockPanel(panelId, panel.component, config);
    if (!useFloatingStore.getState().isFloating(panelId)) throw new Error('A saved detached panel could not be restored. Its content remains in the workspace.');
    if (panel.alwaysOnTop) useFloatingStore.getState().setAlwaysOnTop(panelId, true);
    const remove: string[] = [];
    dock.getModel().visitNodes(node => {
      if (node.getType() !== 'tab') return;
      const tab = node as import('flexlayout-react').TabNode;
      const cfg = tab.getConfig() ?? {};
      if (tab.getId() === panelId || ((panel.component === 'terminal' || panel.component === 'agent') && cfg.sessionId === config.sessionId)
        || (panel.component === 'editor' && paths.includes(cfg.filePath))) remove.push(tab.getId());
    });
    for (const id of remove) dock.removeTab(id);
    if (panel.component === 'editor') for (const path of paths) useFileExplorerStore.getState().closeFile(path);
  }
}

export const useFloatingStore = (import.meta.hot?.data.floatingStore as ReturnType<typeof makeFloatingStore> | undefined) ?? makeFloatingStore();
function makeFloatingStore() { return create<FloatingStore>((set, get) => ({
  floatingPanels: {},

  undockPanel: async (panelId, component, config) => {
    if (isChatDockTab(panelId,component)) return;
    if (refuseSwarmUndock(component)) return;
    if (component === 'terminal' || component === 'agent') {
      const sessionId = config?.session?.id ?? config?.sessionId;
      const [{ useTerminalStore }, { useOpenWorkspacesStore }, { useEnhancedWorkspaceStore }, { useProjectStore }] = await Promise.all([
        import('./terminal-store'), import('./open-workspaces-store'), import('./enhanced-workspace-store'), import('./project-store'),
      ]);
      const rows = useOpenWorkspacesStore.getState();
      const terminalLinkOwner = window.spalestudio.isFloatingWindow?.() ? null : captureFloatingTerminalOwner(
        useTerminalStore.getState().sessions.find(session => session.id === sessionId), rows.entries, rows.activeKey,
        useEnhancedWorkspaceStore.getState().currentWorkspaceId, useProjectStore.getState().currentProject?.metadata.id ?? null,
      );
      config = { ...config, terminalLinkOwner, startupPresented: typeof sessionId === 'string' && terminalStartupPresented(sessionId),
        startupScope: terminalStartupScope() };
    }
    const success = await window.spalestudio.floatCreate({ panelId, component, config });
    if (success) {
      set((state) => ({
        floatingPanels: {
          ...state.floatingPanels,
          [panelId]: { panelId, component, config, alwaysOnTop: false },
        },
      }));
    }
  },

  dockBackPanel: (panelId) => {
    void window.spalestudio.floatRequestDockBack(panelId).catch(error => useToastStore.getState().addToast('error', String(error)));
  },

  isFloating: (panelId) => !!get().floatingPanels[panelId],

  setAlwaysOnTop: (panelId, value) => {
    void window.spalestudio.floatSetAlwaysOnTop(panelId, value).then(() => set((state) => {
      const panel = state.floatingPanels[panelId];
      if (!panel) return state;
      return {
        floatingPanels: {
          ...state.floatingPanels,
          [panelId]: { ...panel, alwaysOnTop: value },
        },
      };
    })).catch(() => useToastStore.getState().addToast('error', "Could not change this window's pin state. Please try again."));
  },

  _handleDockBackReceived: (panelId, component, config) => {
    returnedPanels.set(panelId, panelMetadata(panelId, component, config));
    if (returnedPanels.size > 256) returnedPanels.delete(returnedPanels.keys().next().value!);
  },

  _handleFloatClosed: (panelId) => {
    set((state) => {
      const { [panelId]: _, ...rest } = state.floatingPanels;
      return { floatingPanels: rest };
    });
  },
})); }
if (import.meta.hot) import.meta.hot.data.floatingStore = useFloatingStore;

if (typeof window !== 'undefined' && window.spalestudio?.onFloatClosed) {
  const offClosed = window.spalestudio.onFloatClosed((panelId) => {
    useFloatingStore.getState()._handleFloatClosed(panelId);
  });
  if (import.meta.hot) import.meta.hot.dispose(() => offClosed?.());
}
