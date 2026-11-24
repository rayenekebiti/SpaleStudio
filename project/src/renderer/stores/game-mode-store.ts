import { create } from 'zustand';
import type { GameModeState } from '../../shared/types';
import { useTerminalStore } from './terminal-store';
import { writeTerminal, pasteTerminal } from '../lib/terminal-input';

export const GAME_MODE_AGENT_NOTICE =
  "[SpaleStudio] I'm away from the keyboard — in a full-screen game right now. "
  + "Don't wait on me for an answer: keep going with whatever is safe to do on your own, "
  + "and leave a short summary of what you did (and anything you need me to decide) for when I'm back.";

interface GameModeStore extends GameModeState {
  setState: (next: GameModeState) => void;
}

export const useGameModeStore = create<GameModeStore>((set) => ({
  active: false,
  title: null,
  held: 0,
  enabled: true,
  watchlist: [],
  exes: [],
  setState: (next) => set(next),
}));

function tellAgent(sessionId: string, text: string): void {
  pasteTerminal(sessionId, text);
  setTimeout(() => writeTerminal(sessionId, '\r'), 150);
}

function noticeAgents(): void {
  const sessions = useTerminalStore.getState().sessions
    .filter((s) => s.type === 'agent' && !s.background);
  for (const session of sessions) tellAgent(session.id, GAME_MODE_AGENT_NOTICE);
}

let subscribed = false;

export function ensureGameModeSubscription(notice = true): void {
  if (subscribed) return;
  subscribed = true;

  void window.spalestudio.gameModeGet?.()
    .then((state) => { if (state) useGameModeStore.getState().setState(state); })
    .catch(() => { });

  window.spalestudio.onGameModeChanged?.((state) => {
    const wasActive = useGameModeStore.getState().active;
    useGameModeStore.getState().setState(state);
    if (notice && state.active && !wasActive) noticeAgents();
  });
}
