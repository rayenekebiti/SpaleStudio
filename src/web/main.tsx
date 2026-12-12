import React from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../renderer/lib/i18n-runtime';
import { startLanguage } from './locale';
import { startWeb } from './store';
import { WebApp } from './WebApp';
import '@xterm/xterm/css/xterm.css';
import '../renderer/styles/tokens.css';
import '../renderer/styles/themes.css';
import '../renderer/styles/terminal.css';
import '../renderer/components/terminal/agent-session-gui.css';
import '../renderer/components/chat/chat-pane.css';
import './web.css';

// The page a browser gets from SpaleStudio's web link. It runs with no app around it: nothing here may reach for
// window.spalestudio.

const light = window.matchMedia('(prefers-color-scheme: light)');
const paint = () => document.documentElement.setAttribute('data-theme', light.matches ? 'light' : 'dark');
paint();
light.addEventListener('change', paint);

startWeb();
const root = createRoot(document.getElementById('root')!);
void startLanguage().finally(() => root.render(
  <React.StrictMode>
    <LanguageProvider>
      <WebApp />
    </LanguageProvider>
  </React.StrictMode>,
));
