import { confirmRightPanelClose, consumeRightPanelCloseApproval } from './lib/right-panel-owners';
import './lib/cli-names';
import { useProjectStore } from './stores/project-store';
import { useTerminalRuntime } from './hooks/useTerminalRuntime';
import type { TerminalSession } from '../shared/types';
import React, { useState, useEffect } from 'react';
import { FloatingTitleBar } from './components/dock/FloatingTitleBar';
import { renderPanelComponent, getPanelTitle } from './components/dock/panel-factory';
import { useTerminalStore, terminalSerializeAddons, pendingScrollback } from './stores/terminal-store';
import { useThemeStore } from './stores/theme-store';
import { useFileExplorerStore } from './stores/file-explorer-store';
import { useEditorAssistStore } from './stores/editor-assist-store';
import { adoptTerminalStartupScope, terminalStartupScope, beginTerminalIO, markTerminalStartupPresented, terminalStartupPresented, supersedeQueuedOutput } from './lib/terminal-io';
import { TerminalPanel } from './components/terminal/TerminalPanel';
import { FileViewer } from './components/files/FileViewer';
import { flushAllAgentDrafts, hasUnsavedAgentDrafts } from './components/terminal/agent-session-gui-drafts';
import { useToastStore } from './stores/toast-store';
import { ToastContainer } from './components/common/Toast';
import { adoptFloatingEditors } from './lib/floating-transfer';
import { freezeAgentWindowInput } from './lib/agent-draft-close';
import { startFloatingEditorResponder, floatingEditorOwner, type FloatingEditorPort } from './lib/automation-floating-editors';
import {FLOATING_GIT_COMPONENTS,bootstrapFloatingGit,captureFloatingGit,guardFloatingGitLeave} from './lib/automation-git-transfer';
import {hasAutomationNote,noteEditorRead,holdAutomationNote} from './lib/automation-note-controller';
import {FloatingOwnerView,OWNER_VIEW_COMPONENTS,ownerViewLeave} from './lib/automation-owner-views';
import type {OwnerComponent} from './lib/automation-owner-controller';
import './styles/components.css';

export { workspaceLanguageReady } from './lib/i18n-workspace';

export const FloatingApp: React.FC = () => {
  useTerminalRuntime();
  const [{ panelId, component, config }] = useState(() => window.spalestudio.getFloatingPanelInfo());
  const [alwaysOnTop, setAlwaysOnTop] = useState(!!config?.alwaysOnTop);
  const leaving = React.useRef(false);
  const pinPending = React.useRef(false);
  const mounted = React.useRef(true);
  useEffect(() => { mounted.current=true; return()=>{mounted.current=false;}; }, []);
  const theme = useThemeStore((state) => state.resolved);
  const saveBeforeLeaving = async (leave: () => void | Promise<void>,transferGitDraft=false) => {
    if (leaving.current) return;
    leaving.current = true;
    const memoryScope=component==='spalecontest-memory'?`tool:${typeof config?.toolInstanceId==='string'?config.toolInstanceId:'dock_spale_memory'}`:null;
    const projectId=useProjectStore.getState().currentProject?.metadata.id ?? null;
    const current=()=>{
      if(!mounted.current || projectId!==(useProjectStore.getState().currentProject?.metadata.id ?? null))return false;
      const info=window.spalestudio.getFloatingPanelInfo();
      return info.panelId===panelId && info.component===component
        && info.config?.toolInstanceId===config?.toolInstanceId && info.config?.ownerRowKey===config?.ownerRowKey;
    };
    const thaw=memoryScope||component==='note-editor'||OWNER_VIEW_COMPONENTS.has(component)?freezeAgentWindowInput(document.getElementById('root')):()=>{};
    let releaseNote:(()=>void)|undefined;
    let noteRevision:string|undefined;
    try {
      if(OWNER_VIEW_COMPONENTS.has(component))ownerViewLeave(panelId);
      if(component==='note-editor'&&hasAutomationNote(config?.noteId)){
        releaseNote=holdAutomationNote(config.noteId);
        const draft=noteEditorRead(config.noteId);
        if(draft.dirty||draft.saving)throw Error('Save this Note before closing or docking its window. Its unsaved draft was kept.');
        noteRevision=draft.revision;
      }
      if(FLOATING_GIT_COMPONENTS.has(component))guardFloatingGitLeave(panelId,transferGitDraft);
      if(memoryScope && (!await confirmRightPanelClose(memoryScope) || !current()))return;
      await flushAllAgentDrafts();
      if (hasUnsavedAgentDrafts()) throw new Error('An agent draft is still waiting to be saved.');
      if(memoryScope && (!current() || !consumeRightPanelCloseApproval(memoryScope)))return;
      if(noteRevision&&(!current()||noteEditorRead(config.noteId).revision!==noteRevision))throw Error('The Note owner changed while leaving. Its window was kept.');
      if(OWNER_VIEW_COMPONENTS.has(component))ownerViewLeave(panelId);
      if(FLOATING_GIT_COMPONENTS.has(component))guardFloatingGitLeave(panelId,transferGitDraft);
      await leave();
    } catch (error) {
      useToastStore.getState().addToast('error', `This window was kept open: ${String(error)}`);
    } finally { releaseNote?.();thaw(); leaving.current = false; }
  };
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedAgentDrafts()) return;
      event.preventDefault(); event.returnValue = '';
      void flushAllAgentDrafts().catch(() => { });
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);

  const [ready, setReady] = useState(false);
  const hydrated = React.useRef(false);
  useEffect(() => {
    if(!ready||!['note-editor','spalecontest-memory'].includes(component))return;
    const api=window.spalestudio as unknown as FloatingEditorPort;
    if(!api.onAutomationFloatingRequest)return;
    return startFloatingEditorResponder(api,{
      identity:()=>window.spalestudio.getFloatingPanelInfo(),owner:floatingEditorOwner,
      freeze:()=>freezeAgentWindowInput(document.getElementById('root')),
      notebooks:()=>window.spalestudio.notebooksGetAll(),copy:async text=>(await window.spalestudio.clipboardWriteText(text) as unknown)===true,now:()=>Date.now(),
    });
  },[ready,component]);

  useEffect(() => {
    if (!window.spalestudio?.onFloatTabDropDone) return;
    return window.spalestudio.onFloatTabDropDone((droppedPath, accepted) => {
      if (accepted) useFileExplorerStore.getState().closeFile(droppedPath);
    });
  }, []);

  const openCount = useFileExplorerStore((s) => s.openFiles.length);
  const everHadFile = React.useRef(false);
  useEffect(() => {
    if (component !== 'editor') return;
    if (openCount > 0) { everHadFile.current = true; return; }
    if (everHadFile.current) void saveBeforeLeaving(() => window.spalestudio.floatClose(panelId));
  }, [component, openCount, panelId]);

  useEffect(() => {
    if (hydrated.current) return;
    hydrated.current = true;
    if(FLOATING_GIT_COMPONENTS.has(component)&&config?.gitTransfer){
      void bootstrapFloatingGit(config.gitTransfer).then(()=>setReady(true)).catch(error=>useToastStore.getState().addToast('error',String(error)));
      return;
    }
    if ((component === 'terminal' || component === 'agent') && config?.session) {
      const store = useTerminalStore.getState();
      adoptTerminalStartupScope(config.startupScope);
      beginTerminalIO(config.session.id);
      if (config.startupPresented === true) markTerminalStartupPresented(config.session.id);
      const exists = store.sessions.some((s) => s.id === config.session.id);
      if (!exists) {
        store.addSession(config.session, true);
      }
      if (config.scrollback) {
        pendingScrollback.set(config.session.id, config.scrollback);
        supersedeQueuedOutput(config.session.id);
      }
    }
    if (component === 'editor' && Array.isArray(config?.editorFiles)) {
      try { adoptFloatingEditors(config); }
      catch (error) { useToastStore.getState().addToast('error', String(error)); }
    } else if (component === 'editor' && config?.filePath) {
      const path = config.filePath as string;
      void useFileExplorerStore.getState().openFile(path).then(() => {
        if (typeof config.content === 'string') {
          useFileExplorerStore.getState().updateFileContent(path, config.content);
        }
      }).catch(() => {
      });
      if (config.assist?.open) {
        const assist = useEditorAssistStore.getState();
        if (typeof config.assist.width === 'number') assist.setWidth(config.assist.width);
        assist.setOpen(path, true);
      }
    }
    setReady(true);
  }, [component, config]);

  const title = component === 'editor' && typeof config?.filePath === 'string'
    ? (config.filePath.split(/[/\\]/).pop() || getPanelTitle(component))
    : getPanelTitle(component);

  const isTerminalLike = component === 'terminal' || component === 'agent';

  const handleTogglePin = async () => {
    if (pinPending.current) return;
    pinPending.current = true;
    try {
      const next = !alwaysOnTop;
      await window.spalestudio.floatSetAlwaysOnTop(panelId, next);
      setAlwaysOnTop(next);
    } catch {
      useToastStore.getState().addToast('error', "Could not change this window's pin state. Please try again.");
    } finally { pinPending.current = false; }
  };

  const handleDockBack = (replacement?: TerminalSession) => { void saveBeforeLeaving(async () => {
    const thaw = freezeAgentWindowInput(document.getElementById('root'));
    try {
    let scrollback: string | undefined;
    if ((component === 'terminal' || component === 'agent') && config?.session?.id) {
      try {
        const addon = terminalSerializeAddons.get(config.session.id);
        if (addon) scrollback = addon.serialize();
      } catch { }
    }
    let updatedConfig = { ...config, ...(scrollback ? { scrollback } : {}), alwaysOnTop };
    if(FLOATING_GIT_COMPONENTS.has(component)&&config?.gitTransfer)updatedConfig={...updatedConfig,gitTransfer:captureFloatingGit(config.gitTransfer.repoPath,panelId,component,true)};
    if (replacement) updatedConfig = { ...updatedConfig, session: replacement, sessionId: replacement.id,
      replaceSessionId: config?.session?.id, scrollback: undefined };
    if (component === 'terminal' || component === 'agent') {
      const sessionId = replacement?.id ?? config?.session?.id ?? config?.sessionId;
      const live = replacement ?? useTerminalStore.getState().sessions.find(session => session.id === sessionId);
      updatedConfig = { ...updatedConfig, sessionId, ...(live ? { session: live } : {}),
        startupPresented: typeof sessionId === 'string' && terminalStartupPresented(sessionId), startupScope: terminalStartupScope() };
    }
    if (component === 'editor') {
      const assist = useEditorAssistStore.getState();
      updatedConfig = {
        ...updatedConfig,
        content: useFileExplorerStore.getState().openFiles.find(file => file.path === config.filePath)?.content ?? config.content,
        editorFiles: useFileExplorerStore.getState().openFiles.map(file => ({ ...file })),
        activeFilePath: useFileExplorerStore.getState().activeFilePath,
        editorAssist: { openFor: { ...assist.openFor }, width: assist.width },
        assist: { open: !!assist.openFor[config.filePath], width: assist.width },
      };
    }
    await window.spalestudio.floatDockBack(panelId, component, updatedConfig);
    } finally { thaw(); }
  },true); };

  useEffect(() => window.spalestudio.onFloatRequestDockBack?.(({ panelId: requested }) => {
    if (requested === panelId) handleDockBack();
  }), [panelId, component, config, alwaysOnTop]);

  const handleMinimize = () => {
    window.spalestudio.floatMinimize(panelId);
  };

  const handleMaximize = () => {
    window.spalestudio.floatMaximize(panelId);
  };

  const closeThisWindow = async () => {
    if (component === 'editor') {
      const dirty = useFileExplorerStore.getState().openFiles.filter(file => file.isDirty).map(file => file.path);
      for (const path of dirty) {
        if (!await useFileExplorerStore.getState().requestCloseFile(path)) return;
      }
    }
    await window.spalestudio.floatClose(panelId);
  };
  const handleClose = () => { void saveBeforeLeaving(closeThisWindow); };

  useEffect(() => window.spalestudio.onAgentDraftRequestClose(({ panelId: requested }) => {
    if (requested !== panelId) return;
    void saveBeforeLeaving(async () => {
      if (isTerminalLike && config?.session?.id) {
        try { window.spalestudio.terminalClose(config.session.id); } catch { }
      }
      await closeThisWindow();
    });
  }), [panelId, isTerminalLike, component, config]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  if (isTerminalLike && ready && config?.session) {
    const handleTerminalClose = () => { void saveBeforeLeaving(async () => {
      try { window.spalestudio.terminalClose(config.session.id); } catch { }
      await window.spalestudio.floatClose(panelId);
    }); };
    return (
      <div className="floating-window">
        <ToastContainer />
        <div className="floating-window-content" style={{ height: '100vh' }}>
          <TerminalPanel
            session={config.session}
            onRequestNewTerminal={() => { }}
            isFloating
            alwaysOnTop={alwaysOnTop}
            onTogglePin={handleTogglePin}
            onPermissionRestart={handleDockBack}
            onDockBack={() => handleDockBack()}
            onFloatingClose={handleTerminalClose}
            onFloatingMinimize={handleMinimize}
            onFloatingMaximize={handleMaximize}
          />
        </div>
      </div>
    );
  }

  if (component === 'editor' && ready) {
    return (
      <div className="floating-window">
        <ToastContainer />
        <div className="floating-window-content" style={{ height: '100vh' }}>
          <FileViewer
            filePath={typeof config?.filePath === 'string' ? config.filePath : undefined}
            isFloating
            alwaysOnTop={alwaysOnTop}
            onTogglePin={handleTogglePin}
            onDockBack={() => handleDockBack()}
            onFloatingMinimize={handleMinimize}
            onFloatingMaximize={handleMaximize}
            onFloatingClose={handleClose}
            floatingPanelId={panelId}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="floating-window">
        <ToastContainer />
      <FloatingTitleBar
        panelId={panelId}
        title={title}
        alwaysOnTop={alwaysOnTop}
        onTogglePin={handleTogglePin}
        onDockBack={() => handleDockBack()}
        onMinimize={handleMinimize}
        onMaximize={handleMaximize}
        onClose={handleClose}
      />
      <div className="floating-window-content">
        {ready && component === 'spale-chat' ? (
          <div style={{ padding: 24 }} role="status">
            <h2>Chat is in the main window</h2>
            <p>Choose a conversation from Chats. This old window does not own its history or process.</p>
          </div>
        ) : ready && component === 'spale-swarm' ? (
          <div style={{ padding: 24 }} role="status">
            <h2>SpaleSwarm belongs to the main window</h2>
            <p>Dock this panel back to restore its project, workspace and draft safely.</p>
            <button type="button" onClick={() => handleDockBack()}>Dock back</button>
          </div>
        ) : ready&&OWNER_VIEW_COMPONENTS.has(component)?<FloatingOwnerView panelId={panelId} component={component as OwnerComponent}/>:ready ? renderPanelComponent(component, config) : null}
      </div>
    </div>
  );
};
