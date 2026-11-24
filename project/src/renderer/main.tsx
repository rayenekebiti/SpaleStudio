import './lib/application-diagnostics';
import React from 'react';
import { StartupBoundary } from './components/common/StartupBoundary';
import { createRoot } from 'react-dom/client';
import { initGlobalTooltip } from './tooltip';
import { readThemeHint } from './stores/theme-store';
import { isFloatingWindow } from './utils/window-role';
import { installAgentDraftCloseResponder } from './lib/agent-draft-close';
import { installFreezeWatch } from './lib/freeze-watch';
import './lib/language-packs';
import { startLanguage } from './lib/language';
import { LanguageProvider } from './lib/i18n-runtime';
import 'flexlayout-react/style/dark.css';
import '@xterm/xterm/css/xterm.css';

import './styles/tokens.css';
import './styles/themes.css';
import './styles/motion.css';
import './styles/global.css';
import './styles/components.css';
import './styles/terminal.css';
import './styles/files.css';
import './styles/workspace.css';
import './styles/dock.css';
import './styles/build-modal.css';
import './styles/android-files.css';
import './styles/settings.css';
import './styles/file-picker.css';
import './styles/folder-picker.css';
import './styles/assist.css';
import './styles/primitives.css';

const DesktopBootstrap = React.lazy(() => import('./DesktopBootstrap').then(m => ({ default: m.DesktopBootstrap })));
const FloatingApp = React.lazy(() =>
  import('./extensions').then(() => import('./FloatingApp')).then(async m => { await m.workspaceLanguageReady?.(); return { default: m.FloatingApp }; })
);
const OverlayApp = React.lazy(() =>
  import('./components/overlay/OverlayApp').then(m => ({ default: m.OverlayApp }))
);

const Booting = () => <div style={{ height: '100dvh', background: 'var(--bg-primary)' }} />;

const themeHint = readThemeHint();
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
const initialTheme = themeHint ?? (prefersDark ? 'dark' : 'light');
document.documentElement.setAttribute('data-theme', initialTheme);

initGlobalTooltip();

if (import.meta.env.DEV) {
  void import('./lib/stall-log').then((m) => m.installStallLog());
}

const isFloating = isFloatingWindow();

const isOverlay = new URLSearchParams(window.location.search).has('overlay');

if (!isOverlay) installAgentDraftCloseResponder();

if (isOverlay) {
  document.documentElement.setAttribute('data-overlay', 'true');
  for (const el of [document.documentElement, document.body]) {
    el.style.setProperty('background', 'transparent', 'important');
    el.style.setProperty('background-color', 'transparent', 'important');
  }
  document.body.style.setProperty('overflow', 'hidden', 'important');
}

installFreezeWatch();

const root = createRoot(document.getElementById('root')!);
const mount = () => root.render(
  <React.StrictMode>
    <LanguageProvider>
    <StartupBoundary nativeClose={!isOverlay && !isFloating ? 'root-main' : undefined}>
    {isOverlay ? (
      <React.Suspense fallback={<Booting />}>
        <OverlayApp />
      </React.Suspense>
    ) : isFloating ? (
      <React.Suspense fallback={<Booting />}>
        <FloatingApp />
      </React.Suspense>
    ) : (
      <React.Suspense fallback={<Booting />}>
        <DesktopBootstrap />
      </React.Suspense>
    )}
    </StartupBoundary>
    </LanguageProvider>
  </React.StrictMode>
);
void startLanguage().then(mount, mount);
