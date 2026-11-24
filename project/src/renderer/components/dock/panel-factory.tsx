import { parseToolWindowState } from '../../lib/tool-windows';
import React from 'react';
import { PanelLifecycleOwner } from '../../lib/panel-lifecycle-owners';
import { Terminal as TerminalIcon } from 'lucide-react';
import { TerminalPanel } from '../terminal/TerminalPanel';
import { FileViewer } from '../files/FileViewer';
import { BrowserPanel } from '../browser/BrowserPanel';

const lazyPanel = <M extends Record<K, React.ComponentType<any>>, K extends keyof M>(load: () => Promise<M>, name: K) =>
  React.lazy(() => load().then(m => ({ default: m[name] })));
const Lazy = ({ children }: { children: React.ReactNode }) => <React.Suspense fallback={null}>{children}</React.Suspense>;
const ProblemsPanel = lazyPanel(() => import('../ide/ProblemsPanel'), 'ProblemsPanel');
const PlaylistPanel = lazyPanel(() => import('../media/PlaylistPanel'), 'PlaylistPanel');
const QueuePanel = lazyPanel(() => import('../media/QueuePanel'), 'QueuePanel');
const GitPanel = lazyPanel(() => import('../git/GitPanel'), 'GitPanel');
const GitDiffViewer = lazyPanel(() => import('../git/GitDiffViewer'), 'GitDiffViewer');
const GitHistoryPanel = lazyPanel(() => import('../git/GitHistoryPanel'), 'GitHistoryPanel');
const GitBranchManager = lazyPanel(() => import('../git/GitBranchManager'), 'GitBranchManager');
const SourceControlPanel = lazyPanel(() => import('../git/SourceControlPanel'), 'SourceControlPanel');
const NotesBrowserPanel = lazyPanel(() => import('../notes/NotesBrowserPanel'), 'NotesBrowserPanel');
const NoteEditorPanel = lazyPanel(() => import('../notes/NoteEditorPanel'), 'NoteEditorPanel');
const JournalPanel = lazyPanel(() => import('../notes/JournalPanel'), 'JournalPanel');
const StudyTimerPanel = lazyPanel(() => import('../notes/StudyTimerPanel'), 'StudyTimerPanel');
const ClaudeSessionsPanel = lazyPanel(() => import('../panels/ClaudeSessionsPanel'), 'ClaudeSessionsPanel');
const AgentHistoryPanel = lazyPanel(() => import('../panels/AgentHistoryPanel'), 'AgentHistoryPanel');
const AndroidToolchainPanel = lazyPanel(() => import('../android/AndroidToolchainPanel'), 'AndroidToolchainPanel');
const ExtensionsManagerPanel = lazyPanel(() => import('../extensions/ExtensionsManagerPanel'), 'ExtensionsManagerPanel');
const SpaleAssistPanel = lazyPanel(() => import('../assist/SpaleAssistPanel'), 'SpaleAssistPanel');
const BoardPanel = lazyPanel(() => import('../panels/BoardPanel'), 'BoardPanel');
const MemoryPanel = lazyPanel(() => import('../panels/MemoryPanel'), 'MemoryPanel');
const SwarmPanel = lazyPanel(() => import('../panels/SwarmPanel'), 'SwarmPanel');
const AddonsPage = lazyPanel(() => import('../addons/AddonsPage'), 'AddonsPage');
const BudsPage = lazyPanel(() => import('../bots/BudsPage'), 'BudsPage');
const DashboardPane = lazyPanel(() => import('../dashboard/DashboardPane'), 'DashboardPane');
const PluginsPane = lazyPanel(() => import('../plugins/PluginsPane'), 'PluginsPane');
const ChatDeck = lazyPanel(() => import('../terminal/ChatDeck'), 'ChatDeck');
import { getExtensionPanel, getExtensionPanelTitle } from '../../extensions/registry';
import { useTerminalStore } from '../../stores/terminal-store';
import type { DockPanelType } from '../../stores/dock-store';
import type { TerminalSession } from '../../../shared/types';


const PANEL_TITLES = {
  'terminal': 'Terminal',
  'agent': 'Agent',
  'editor': 'Editor',
  'explorer': 'File Explorer',
  'problems': 'Problems',
  'playlist': 'Playlist',
  'queue': 'Queue',
  'source-control': 'Source Control',
  'git-panel': 'Git',
  'git-diff': 'Git Diff',
  'git-history': 'Git History',
  'git-branches': 'Branches',
  'notes-browser': 'Notes',
  'note-editor': 'Note Editor',
  'journal': 'Journal',
  'study-timer': 'Study Timer',
  'android-preview': 'Emulator',
  'android-toolchain': 'Android Toolchain',
  'extensions-manager': 'Extensions',
  'spale-assist': 'SpaleAssist',
  'claude-sessions': 'Claude Sessions',
  'agent-history': 'Agent Session History',
  'spale-chat': 'SpaleChat',
  'spale-board': 'Board',
  'spalecontest-memory': 'Memory',
  'spale-skills': 'Addons',
  'spale-swarm': 'Swarm',
  'spale-browser': 'Browser',
  'spale-dashboard': 'Dashboard',
  'spale-routines': 'Spale Buds',
  'spale-plugins': 'Plugins',
  'chat-deck': 'Chat tabs',
} as const;

export type KnownPanelType = keyof typeof PANEL_TITLES;

type LiteralPanelType<T> = T extends string ? (string extends T ? never : T) : never;
type UnhandledDockPanels = Exclude<LiteralPanelType<DockPanelType>, KnownPanelType>;
type AssertNever<T extends never> = T;
export type _EveryDockPanelHasACase = AssertNever<UnhandledDockPanels>;

function isKnownPanel(component: string): component is KnownPanelType {
  return Object.prototype.hasOwnProperty.call(PANEL_TITLES, component);
}

export interface PanelFactoryDeps {
  onRequestNewTerminal?: () => void;
  onDetach?: (session: TerminalSession) => void;
  onUndockPanel?: () => void;
  missingSession?: React.ReactNode;
}


export function renderPanelComponent(
  component: string,
  config: any,
  deps: PanelFactoryDeps = {},
): React.ReactNode {
  if (isKnownPanel(component)) {
    return renderKnownPanel(component, config || {}, deps);
  }

  const ext = getExtensionPanel(component);
  if (ext) return ext.panel.render(config);
  return (
    <div className="dock-empty-panel">
      <p>Unknown panel: {component}</p>
    </div>
  );
}

function renderKnownPanel(
  component: KnownPanelType,
  config: any,
  deps: PanelFactoryDeps,
): React.ReactNode {
  const { onRequestNewTerminal, onDetach, onUndockPanel, missingSession } = deps;

  switch (component) {
    case 'terminal':
    case 'agent': {
      const sessions = useTerminalStore.getState().sessions;
      const session = sessions.find(s => s.id === config.sessionId);
      if (!session) {
        if (missingSession !== undefined) return missingSession;
        return (
          <div className="dock-empty-panel">
            <TerminalIcon size={32} opacity={0.3} />
            <p>Terminal session ended</p>
          </div>
        );
      }
      return (
        <TerminalPanel
          session={session}
          onRequestNewTerminal={onRequestNewTerminal || (() => {})}
          onDetach={onDetach ? () => onDetach(session) : undefined}
        />
      );
    }

    case 'editor':
      return <FileViewer filePath={config.filePath} onUndock={onUndockPanel} />;

    case 'explorer':
      return null;

    case 'problems':
      return <Lazy><ProblemsPanel /></Lazy>;

    case 'playlist':
      return <PanelLifecycleOwner id="dock_playlist"><Lazy><PlaylistPanel /></Lazy></PanelLifecycleOwner>;

    case 'queue':
      return <Lazy><QueuePanel /></Lazy>;

    case 'source-control':
      return <PanelLifecycleOwner id="dock_source_control"><Lazy><SourceControlPanel /></Lazy></PanelLifecycleOwner>;

    case 'git-panel':
      return <PanelLifecycleOwner id="dock_git_panel"><Lazy><GitPanel /></Lazy></PanelLifecycleOwner>;

    case 'git-diff':
      return <Lazy><GitDiffViewer /></Lazy>;

    case 'git-history':
      return <PanelLifecycleOwner id="dock_git_history"><Lazy><GitHistoryPanel /></Lazy></PanelLifecycleOwner>;

    case 'git-branches':
      return <PanelLifecycleOwner id="dock_git_branches"><Lazy><GitBranchManager /></Lazy></PanelLifecycleOwner>;


    case 'notes-browser':
      return <Lazy><NotesBrowserPanel /></Lazy>;

    case 'note-editor':
      return <Lazy><NoteEditorPanel noteId={config.noteId} /></Lazy>;

    case 'journal':
      return <Lazy><JournalPanel /></Lazy>;

    case 'study-timer':
      return <Lazy><StudyTimerPanel /></Lazy>;

    case 'android-preview':
      return null;

    case 'android-toolchain':
      return <Lazy><AndroidToolchainPanel /></Lazy>;

    case 'extensions-manager':
      return <Lazy><ExtensionsManagerPanel /></Lazy>;

    case 'spale-assist':
      return <Lazy><SpaleAssistPanel /></Lazy>;

    case 'claude-sessions':
      return <Lazy><ClaudeSessionsPanel /></Lazy>;

    case 'spale-chat':
      return null;

    case 'agent-history':
      return <Lazy><AgentHistoryPanel /></Lazy>;

    case 'spale-board': {
      const state = parseToolWindowState('board',config.toolWindowState);
      const id=typeof config.toolInstanceId === 'string' ? config.toolInstanceId : 'dock_spale_board';
      return <PanelLifecycleOwner id={id}><Lazy><BoardPanel instanceId={typeof config.toolInstanceId === 'string' ? config.toolInstanceId : undefined} restoreState={state?.kind === 'board' ? state : undefined} reviewedRestore={config.reviewedRestore===true} /></Lazy></PanelLifecycleOwner>;
    }

    case 'spalecontest-memory': {
      const state = parseToolWindowState('memory',config.toolWindowState);
      return <Lazy><MemoryPanel instanceId={typeof config.toolInstanceId === 'string' ? config.toolInstanceId : undefined} ownerRowKey={typeof config.ownerRowKey === 'string' ? config.ownerRowKey : undefined} restoreState={state?.kind === 'memory' ? state : undefined} reviewedRestore={config.reviewedRestore===true} /></Lazy>;
    }

    case 'spale-skills':
      return <Lazy><AddonsPage /></Lazy>;

    case 'spale-dashboard':
      return <Lazy><DashboardPane /></Lazy>;

    case 'spale-routines':
      return <Lazy><BudsPage /></Lazy>;

    case 'spale-plugins':
      return <Lazy><PluginsPane /></Lazy>;

    case 'spale-swarm':
      return <PanelLifecycleOwner id="dock_spale_swarm"><Lazy><SwarmPanel reviewedRestore={config.reviewedRestore===true} restoreViewsToken={config.restoreViewsToken} /></Lazy></PanelLifecycleOwner>;

    case 'chat-deck':
      return <Lazy><ChatDeck onRequestNewTerminal={onRequestNewTerminal || (() => {})} /></Lazy>;

    case 'spale-browser':
      return <BrowserPanel reviewedRestore={config.reviewedRestore===true} restoreViewsToken={config.restoreViewsToken} />;

    default: {
      const _exhaustive: never = component;
      return null;
    }
  }
}

export function getPanelTitle(component: string): string {
  if (isKnownPanel(component)) return PANEL_TITLES[component];
  return getExtensionPanelTitle(component) || component;
}
