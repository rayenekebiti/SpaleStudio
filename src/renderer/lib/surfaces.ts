import { useMemo } from 'react';
import type { MarkKind } from '../components/layout/home-marks';
import { dockFront, type DockFront } from '../components/layout/places';
import { sessionOfTab, toolOfTab } from '../components/layout/open-items';
import { useDockStore } from '../stores/dock-store';
import { useOpenWorkspacesStore, type ToolKind } from '../stores/open-workspaces-store';
import { useDestinationStore } from '../stores/destination-store';
import { PARK_SPACE_SETUP_EVENT, useSpaceStageStore } from '../stores/space-stage-store';
import { openSpaleChat, openNewSpaleChat } from './open-spale-chat';


export type SurfaceKind = 'space' | 'swarm' | 'chat' | 'board' | 'memory';

export interface Surface {
  id: SurfaceKind;
  title: string;
  label: string;
  tagline: string;
  desc: string;
  mark: MarkKind;
  hue: number;
  tag?: 'recommended' | 'advanced';
  handler: () => void;
}

export const SURFACES: Surface[] = [
  {
    id: 'space',
    title: 'SpaleSpace',
    label: 'Space',
    tagline: 'A grid of shells, with an agent in each',
    desc: 'Pick a layout, fill it with agents, and start them together.',
    mark: 'space',
    hue: 268,
    tag: 'recommended',

    handler: () => { window.dispatchEvent(new CustomEvent('spalestudio:new-workspace')); },
  },
  {
    id: 'swarm',
    title: 'SpaleSwarm',
    label: 'Swarm',
    tagline: 'One goal, handed to every agent',
    desc: 'Say what needs doing once; they build, review and report back together.',
    mark: 'swarm',
    hue: 208,
    tag: 'advanced',

    handler: () => { useOpenWorkspacesStore.getState().morphActive('swarm'); useDockStore.getState().toggleSwarm(); window.dispatchEvent(new CustomEvent('spalestudio:open-swarm-builder')); },
  },
  {
    id: 'chat',
    title: 'SpaleChat',
    label: 'Chat',
    tagline: 'A conversation with an agent, kept',
    desc: 'Threads that belong to the computer, not to one workspace.',
    mark: 'chat',
    hue: 330,

    handler: () => { openSpaleChat(); },
  },
  {
    id: 'board',
    title: 'SpaleBoard',
    label: 'Board',
    tagline: 'What is being worked on, and by whom',
    desc: 'Projects and their tasks, dragged along five columns.',
    mark: 'board',
    hue: 158,

    handler: () => { useOpenWorkspacesStore.getState().morphActive('board'); useDockStore.getState().toggleBoard(); },
  },
  {
    id: 'memory',
    title: 'SpaleMemory',
    label: 'Memory',
    tagline: 'What the agents remember between sessions',
    desc: 'One linked vault of notes they write to and read back tomorrow.',
    mark: 'memory',
    hue: 42,

    handler: () => { useOpenWorkspacesStore.getState().morphActive('memory'); useDockStore.getState().toggleMemory(); },
  },
];

export const workModes: Surface[] = SURFACES.filter((s) => s.id !== 'chat');

export function openSurface(kind: SurfaceKind, options?: { newWorkspace?: boolean }): void {
  if (kind !== 'space' && kind !== 'chat') window.dispatchEvent(new Event(PARK_SPACE_SETUP_EVENT));
  useDestinationStore.getState().close();
  switch (kind) {
    case 'space':
      window.dispatchEvent(new CustomEvent('spalestudio:new-workspace', { detail: { fresh: true } }));
      return;
    case 'swarm':
      if (useOpenWorkspacesStore.getState().createSwarmWorkspace() === null) return;
      useDockStore.getState().toggleSwarm();
      window.dispatchEvent(new CustomEvent('spalestudio:open-swarm-builder'));
      return;
    case 'chat':
      void openNewSpaleChat();
      return;
    case 'board':
    case 'memory':
      useOpenWorkspacesStore.getState().createToolWindow(kind, options);
      return;
  }
}
const TOOL_SURFACE: Partial<Record<ToolKind, SurfaceKind>> = {
  swarm: 'swarm', chat: 'chat', board: 'board', memory: 'memory',
};

export function surfaceOnScreen(front: DockFront): SurfaceKind | null {
  const visibleTools: SurfaceKind[] = [];
  let gridOnScreen = false;
  for (const id of front.visible) {
    const tool = toolOfTab(id);
    if (tool) { const s = TOOL_SURFACE[tool]; if (s) visibleTools.push(s); }
    else if (sessionOfTab(id)) gridOnScreen = true;
  }
  if (front.front) {
    const tool = toolOfTab(front.front);
    if (tool) return TOOL_SURFACE[tool] ?? null;
    return sessionOfTab(front.front) ? 'space' : null;
  }
  if (!gridOnScreen && visibleTools.length > 0) return visibleTools[0];
  if (gridOnScreen) return 'space';
  return visibleTools[0] ?? null;
}

export function activeSurface(): SurfaceKind | null {
  const destination = useDestinationStore.getState().open;
  if (destination === 'chat') return 'chat';
  if (destination !== null) return null;
  if (useSpaceStageStore.getState().stage !== null) return 'space';
  return surfaceOnScreen(dockFront());
}

export function useActiveSurface(): SurfaceKind | null {
  const open = useDestinationStore((s) => s.open);
  const stage = useSpaceStageStore((s) => s.stage);
  const dockVersion = useDockStore((s) => s._version);
  return useMemo(() => activeSurface(), [open, stage, dockVersion]);
}
