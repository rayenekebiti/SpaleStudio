import { captureApplicationError } from '../../lib/application-diagnostics';
import React, { useEffect, useState } from 'react';
import { hasStartupWorkspaceCommitted, isStartupModuleNetworkError, scheduleStartupRecovery } from '../../lib/startup-recovery';

interface Props {
  children: React.ReactNode;
  canReloadAutomatically?: () => boolean;
  nativeClose?: 'root-main' | 'workspace';
}

export class StartupBoundary extends React.Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { captureApplicationError(error, 'renderer', 'startup'); }
  render() {
    return this.state.error
      ? <StartupFailure error={this.state.error} canReloadAutomatically={this.props.canReloadAutomatically} nativeClose={this.props.nativeClose} />
      : this.props.children;
  }
}

function StartupFailure({ error, canReloadAutomatically, nativeClose }: Omit<Props, 'children'> & { error: Error }) {
  const [reloadError, setReloadError] = useState('');
  useEffect(() => scheduleStartupRecovery(error, {
    allowed: () => canReloadAutomatically?.() === true,
    storage: () => window.sessionStorage,
    now: Date.now,
    reload: () => window.location.reload(),
    later: callback => { const timer = window.setTimeout(callback, 1200); return () => window.clearTimeout(timer); },
  }), [error, canReloadAutomatically]);
  useEffect(() => {
    if (!nativeClose || (nativeClose === 'workspace' && !hasStartupWorkspaceCommitted())) return;
    let closing = false;
    return window.spalestudio?.onBeforeClose?.(() => {
      if (closing) return;
      closing = true;
      void (async () => {
        if (hasStartupWorkspaceCommitted()) {
          const [{ useProjectStore }, { useFileExplorerStore }, drafts] = await Promise.all([
            import('../../stores/project-store'), import('../../stores/file-explorer-store'), import('../terminal/agent-session-gui-drafts'),
          ]);
          const requireCleanSnapshot = () => {
            if (useFileExplorerStore.getState().openFiles.some(file => file.isDirty))
              throw new Error('Unsaved editor files are still held in memory. Closing was blocked to preserve them.');
            const project = useProjectStore.getState();
            if (project.isDirty || (project.currentProject && !project.currentFilePath))
              throw new Error('The workspace has unsaved changes and its live save view is unavailable. Closing was blocked.');
          };
          const saveDrafts = async () => {
            requireCleanSnapshot();
            await drafts.flushAllAgentDrafts();
            if (drafts.hasUnsavedAgentDrafts()) throw new Error('An agent draft is still waiting to be saved.');
            requireCleanSnapshot();
          };
          await saveDrafts();
          await useProjectStore.getState().handleBeforeClose(saveDrafts);
        } else if (await window.spalestudio.showConfirmDialog('Close SpaleStudio?', 'The window could not start. Unsaved form input may be lost. Close this window?', 'Close')) {
          await window.spalestudio.confirmClose();
        }
      })().catch(failure => setReloadError(`The window was kept open: ${String(failure)}`))
        .finally(() => { closing = false; });
    });
  }, [nativeClose]);
  const retry = async () => {
    setReloadError('');
    try {
      if (canReloadAutomatically?.() !== true) {
        const message = 'Reloading this window can discard unsaved work. Reload only if it is safe to restart this view.';
        const approved = window.spalestudio?.showConfirmDialog
          ? await window.spalestudio.showConfirmDialog('Reload SpaleStudio?', message, 'Reload')
          : window.confirm(message);
        if (!approved) return;
      }
      window.location.reload();
    } catch (failure) { setReloadError(String(failure)); }
  };
  return <section role="alert" style={{ position: 'fixed', inset: 0, zIndex: 99999, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 32, background: 'var(--bg-primary, #131211)', color: 'var(--text-primary, #eee)', textAlign: 'center' }}>
    <div className="window-drag-strip" aria-hidden="true" />
    <h1 style={{ fontSize: 22 }}>SpaleStudio could not finish loading</h1>
    <p style={{ maxWidth: 560 }}>{isStartupModuleNetworkError(error) ? 'A connection interruption prevented startup files from loading. Check the connection, then retry.' : 'The window encountered a startup error. Reload it when your work is safe.'}</p>
    <button type="button" className="btn btn-primary" onClick={() => { void retry(); }}>Reload window</button>
    <details style={{ maxWidth: 660, overflowWrap: 'anywhere', fontSize: 12 }}><summary>Error details</summary>{error.message || String(error)}</details>
    {reloadError && <p>{reloadError}</p>}
  </section>;
}
