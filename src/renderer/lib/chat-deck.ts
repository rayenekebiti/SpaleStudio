import { useTerminalStore } from '../stores/terminal-store';
import { useDockStore } from '../stores/dock-store';
import {
  deckCandidates, deckMembers, faceCandidates, planIsEmpty, planReorder, planStack, planStackAll, planUnstack, planUnstackAll, type DeckPlan,
} from './chat-deck-model';
import { useSshLaunchStore } from './ssh-launch';
import { settleStageMotion, stageMotion } from './chat-deck-motion';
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

// Each of these makes its change as one blended move of the Space (see chat-deck-motion): the change lands a
// frame after the call, once the picture of the old state has been taken, and `then` runs with it.

export function showAllAsChatTabs(showId?: string | null, then?: () => void): boolean {
  settleStageMotion();
  const before = new Set(memberIds());
  const plan = planStackAll(sessions());
  if (planIsEmpty(plan)) return false;
  const joining = Object.keys(plan.places).filter((id) => plan.places[id] !== null && !before.has(id));
  // The tile one was working in is the one that grows into the chat.
  const hero = showId && joining.includes(showId) ? showId : joining[0] ?? null;
  stageMotion('gather', hero, () => {
    carryOut(plan);
    if (showId && memberIds().includes(showId)) useTerminalStore.getState().setActive(showId);
    then?.();
  }, joining);
  return true;
}

export function addToChatTabs(id: string): boolean {
  settleStageMotion();
  const plan = planStack(sessions(), id);
  if (planIsEmpty(plan)) return false;
  stageMotion('gather', id, () => {
    carryOut(plan);
    useTerminalStore.getState().setActive(id);
  }, [id]);
  return true;
}

export function pullOutOfChatTabs(id: string, face: 'terminal' | 'chat' = 'terminal'): boolean {
  settleStageMotion();
  const plan = planUnstack(sessions(), id, face);
  if (planIsEmpty(plan)) return false;
  stageMotion('spread', id, () => {
    carryOut(plan);
    useTerminalStore.getState().setActive(id);
  });
  return true;
}

export function backToGrid(then?: () => void): boolean {
  settleStageMotion();
  const members = memberIds();
  const plan = planUnstackAll(sessions());
  if (planIsEmpty(plan)) return false;
  // The chat shrinks back into the tile of the tab that was on show.
  const active = useTerminalStore.getState().activeId;
  const hero = active && members.includes(active) ? active : members[0] ?? null;
  stageMotion('spread', hero, () => {
    carryOut(plan);
    then?.();
  });
  return true;
}

export function moveChatTab(id: string, toIndex: number): boolean {
  return carryOut(planReorder(sessions(), id, toIndex));
}

export function allToTerminals(): boolean {
  settleStageMotion();
  const chatting = () => deckCandidates(sessions()).filter((session) => session.guiMode);
  const toTerminals = () => { for (const session of chatting()) useTerminalStore.getState().setGuiMode(session.id, false); };
  if (backToGrid(toTerminals)) return true;
  const any = chatting().length > 0;
  toTerminals();
  return any;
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
  settleStageMotion();
  return hasChatTabs() ? backToGrid() : showAllAsChatTabs(useTerminalStore.getState().activeId);
}

export function openGroupRoom(): boolean {
  settleStageMotion();
  if (deckCandidates(sessions()).length < 2) return false;
  const show = () => { if (memberIds().length >= 2) useGroupChat.getState().show(roomScope(), true); };
  if (memberIds().length < 2) return showAllAsChatTabs(useTerminalStore.getState().activeId, show);
  show();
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
