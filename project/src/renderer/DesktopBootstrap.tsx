import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { StartupBoundary } from './components/common/StartupBoundary';
import { SplashScreen } from './components/common/SplashScreen';
import { WindowDragStrip } from './components/common/WindowDragStrip';
import { useThemeStore } from './stores/theme-store';
import { hasStartupWorkspaceCommitted, markStartupWorkspaceCommitted } from './lib/startup-recovery';
import { markStartup } from './lib/startup-metrics';

markStartup('boot');

const Workspace = React.lazy(async () => {
  await import('./extensions');
  const app = await import('./App');
  await app.workspaceLanguageReady?.();
  markStartup('loaded');
  return { default: app.App };
});

export function DesktopBootstrap() {
  const [workspaceMounted, setWorkspaceMounted] = useState(false);
  const workspaceOwnsClose = useRef(false);
  const resolved = useThemeStore(s => s.resolved);
  const canRecoverStartup = useCallback(() => !hasStartupWorkspaceCommitted(), []);
  const mounted = useCallback(() => {
    workspaceOwnsClose.current = true;
    setWorkspaceMounted(true);
  }, []);
  useEffect(() => {
    if (workspaceMounted) return;
    return window.spalestudio?.onBeforeClose?.(() => {
      if (!workspaceOwnsClose.current && !hasStartupWorkspaceCommitted()) void window.spalestudio.confirmClose().catch(() => {});
    });
  }, [workspaceMounted]);
  useEffect(() => {
    if (!window.spalestudio) return;
    void import('./stores/settings-store').then(({ useSettingsStore }) => {
      if (!useSettingsStore.getState().loaded) void useSettingsStore.getState().loadSettings();
    }).catch(() => { });
  }, []);
  useEffect(() => { document.documentElement.setAttribute('data-theme', resolved); }, [resolved]);
  useEffect(() => {
    if (workspaceMounted) return;
    const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const apply = () => document.documentElement.toggleAttribute('data-low-cpu', preference?.matches === true);
    apply();
    preference?.addEventListener?.('change', apply);
    return () => preference?.removeEventListener?.('change', apply);
  }, [workspaceMounted]);
  if (!window.spalestudio) {
    return <section role="alert" style={{padding:32,color:'var(--text-primary)',background:'var(--bg-primary)'}}>
      <h1>SpaleStudio could not connect to the desktop</h1>
      <p>The desktop connection is unavailable. Reopen this window to retry.</p>
    </section>;
  }
  return <StartupBoundary canReloadAutomatically={canRecoverStartup} nativeClose="workspace">
    <React.Suspense fallback={<><WindowDragStrip /><SplashScreen /></>}>
      <WorkspaceHandoff onMounted={mounted} />
    </React.Suspense>
  </StartupBoundary>;
}

function WorkspaceHandoff({ onMounted }: { onMounted: () => void }) {
  useLayoutEffect(markStartupWorkspaceCommitted, []);
  useEffect(onMounted, [onMounted]);
  return <Workspace />;
}
