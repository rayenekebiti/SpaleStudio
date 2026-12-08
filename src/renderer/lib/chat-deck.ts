import { useTerminalStore } from '../stores/terminal-store';
import { useDockStore } from '../stores/dock-store';
import {
  deckCandidates, deckMembers, faceCandidates, planIsEmpty, planReorder, planStack, planStackAll, planUnstack, planUnstackAll, type DeckPlan,
} from './chat-deck-model';
import { useSshLaunchStore } from './ssh-launch';
import { boxesOf, flyTiles, noteGathering, tabBox, tileBox, type Box } from './chat-deck-motion';
import { roomScope, useGroupChat } from './group-chat';


export const CHAT_DECK_TAB = 'dock_chat_deck';
export const CHAT_DECK_COMPONENT = 'chat-deck';

const sessions = () => useTerminalStore.getState().sessions;
const memberIds = (): string[] => deckMembers(sessions()).map((member) => member.id);
const hasBlock = (): boolean => !!useDockStore.getState().model.getNodeById(CHAT_DECK_TAB);

function addBlock(): void {
  useDockStore.getState().addDockTab(CHAT_DECK_TAB, 'Chat tabs', CHAT_DECK_COMPONENT, { placement: { mode: 'cell', index: 0 } });
}

export function syncChatDeckBlock(): void {
  const wanted = memberIds().length > 0;
  if (wanted && !hasBlock()) addBlock();
  else if (!wanted && hasBlock()) useDockStore.getState().removeTab(CHAT_DECK_TAB);
}

function carryOut(plan: DeckPlan): boolean {
  if (planIsEmpty(plan)) return false;
  if (Object.values(plan.places).some((place) => place !== null) && !hasBlock()) addBlock();
  useTerminalStore.getState().setChatDeck(plan.places, plan.faces);
  return true;
}

export const hasChatTabs = (): boolean => memberIds().length > 0;
export const canHaveChatTabs = (): boolean => deckCandidates(sessions()).length > 0;

export function showAllAsChatTabs(showId?: string | null): boolean {
  const before = new Set(memberIds());
  const plan = planStackAll(sessions());
  const joining = Object.keys(plan.places).filter((id) => plan.places[id] !== null && !before.has(id));
  const from = boxesOf(joining, tileBox);
  if (!before.size) noteGathering();
  if (!carryOut(plan)) return false;
  if (showId && memberIds().includes(showId)) useTerminalStore.getState().setActive(showId);
  flyTiles(from, tabBox);
  return true;
}

export function addToChatTabs(id: string): boolean {
  const from = boxesOf([id], tileBox);
  if (!carryOut(planStack(sessions(), id))) return false;
  useTerminalStore.getState().setActive(id);
  flyTiles(from, tabBox);
  return true;
}

export function pullOutOfChatTabs(id: string, face: 'terminal' | 'chat' = 'terminal', from?: Box): boolean {
  const start = from ? new Map([[id, from]]) : boxesOf([id], tabBox);
  if (!carryOut(planUnstack(sessions(), id, face))) return false;
  useTerminalStore.getState().setActive(id);
  flyTiles(start, tileBox);
  return true;
}

export function backToGrid(): boolean {
  const from = boxesOf(memberIds(), tabBox);
  if (!carryOut(planUnstackAll(sessions()))) return false;
  flyTiles(from, tileBox);
  return true;
}

export function moveChatTab(id: string, toIndex: number): boolean {
  return carryOut(planReorder(sessions(), id, toIndex));
}

export function allToTerminals(): boolean {
  const moved = backToGrid();
  const chatting = deckCandidates(sessions()).filter((session) => session.guiMode);
  for (const session of chatting) useTerminalStore.getState().setGuiMode(session.id, false);
  return moved || chatting.length > 0;
}

/** Every agent of the Space shows its GUI where it stands: a tile stays a tile and a chat tab stays a tab. */
export function allToGui(): boolean {
  const terminals = faceCandidates(sessions(), useSshLaunchStore.getState().cliBySession).filter((session) => !session.guiMode);
  for (const session of terminals) useTerminalStore.getState().setGuiMode(session.id, true);
  return terminals.length > 0;
}

/** The way back: every agent shows its terminal where it stands. */
export function allToTerminalFaces(): boolean {
  const chatting = faceCandidates(sessions(), useSshLaunchStore.getState().cliBySession).filter((session) => session.guiMode);
  for (const session of chatting) useTerminalStore.getState().setGuiMode(session.id, false);
  return chatting.length > 0;
}

export function toggleChatTabs(): boolean {
  return hasChatTabs() ? backToGrid() : showAllAsChatTabs(useTerminalStore.getState().activeId);
}

export function openGroupRoom(): boolean {
  if (deckCandidates(sessions()).length < 2) return false;
  if (memberIds().length < 2) showAllAsChatTabs(useTerminalStore.getState().activeId);
  if (memberIds().length < 2) return false;
  useGroupChat.getState().show(roomScope(), true);
  return true;
}

function workingIn(): { ids: string[]; at: number } | null {
  const ids = memberIds();
  const at = ids.indexOf(useTerminalStore.getState().activeId ?? '');
  return at >= 0 ? { ids, at } : null;
}

export function stepChatTab(by: 1 | -1): boolean {
  const here = workingIn();
  if (!here || here.ids.length < 2) return false;
  useTerminalStore.getState().setActive(here.ids[(here.at + by + here.ids.length) % here.ids.length]);
  return true;
}

export function jumpToChatTab(index: number): boolean {
  const here = workingIn();
  if (!here) return false;
  if (index >= 0 && index < here.ids.length) useTerminalStore.getState().setActive(here.ids[index]);
  return true;
}
