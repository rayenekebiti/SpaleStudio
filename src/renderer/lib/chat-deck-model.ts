export interface DeckSession {
  id: string;
  type?: string;
  cliId?: string;
  background?: boolean;
  chatOwned?: boolean;
  chatDeck?: number;
  guiMode?: boolean;
}

export interface DeckPlan {
  places: Record<string, number | null>;
  faces: Record<string, boolean>;
}

const NOTHING: DeckPlan = { places: {}, faces: {} };

export const canChat = (session: DeckSession): boolean => session.type === 'agent' || !!session.cliId;
const inSpace = (session: DeckSession): boolean => !session.background && !session.chatOwned;
const isMember = (session: DeckSession): boolean => typeof session.chatDeck === 'number';

export function deckMembers<T extends DeckSession>(sessions: readonly T[]): T[] {
  return sessions
    .map((session, at) => ({ session, at }))
    .filter(({ session }) => inSpace(session) && isMember(session))
    .sort((a, b) => a.session.chatDeck! - b.session.chatDeck! || a.at - b.at)
    .map(({ session }) => session);
}

export function deckCandidates<T extends DeckSession>(sessions: readonly T[]): T[] {
  return sessions.filter((session) => inSpace(session) && canChat(session));
}

/** Every agent of the Space that has a GUI face, a tile or a tab: an agent, or a shell an agent CLI was started in on another computer. */
export function faceCandidates<T extends DeckSession>(sessions: readonly T[], remote: Readonly<Record<string, unknown>> = {}): T[] {
  return sessions.filter((session) => inSpace(session) && (canChat(session) || !!remote[session.id]));
}

function placed(sessions: readonly DeckSession[], order: readonly string[]): Record<string, number | null> {
  const places: Record<string, number | null> = {};
  order.forEach((id, place) => {
    if (sessions.find((session) => session.id === id)?.chatDeck !== place) places[id] = place;
  });
  return places;
}

export function planStackAll(sessions: readonly DeckSession[]): DeckPlan {
  const candidates = deckCandidates(sessions);
  if (!candidates.length) return NOTHING;
  const members = deckMembers(sessions).filter(canChat);
  const order = [...members, ...candidates.filter((session) => !isMember(session))].map((session) => session.id);
  const faces: Record<string, boolean> = {};
  for (const session of candidates) if (!session.guiMode) faces[session.id] = true;
  return { places: placed(sessions, order), faces };
}

export function planStack(sessions: readonly DeckSession[], id: string): DeckPlan {
  const session = sessions.find((candidate) => candidate.id === id);
  if (!session || !inSpace(session) || !canChat(session) || isMember(session)) return NOTHING;
  const order = [...deckMembers(sessions).map((member) => member.id), id];
  return { places: placed(sessions, order), faces: session.guiMode ? {} : { [id]: true } };
}

export function planUnstack(sessions: readonly DeckSession[], id: string, face: 'terminal' | 'chat' = 'terminal'): DeckPlan {
  const session = sessions.find((candidate) => candidate.id === id);
  if (!session || !isMember(session)) return NOTHING;
  const rest = deckMembers(sessions).filter((member) => member.id !== id).map((member) => member.id);
  const chat = face === 'chat';
  return { places: { ...placed(sessions, rest), [id]: null }, faces: !!session.guiMode === chat ? {} : { [id]: chat } };
}

export function planUnstackAll(sessions: readonly DeckSession[]): DeckPlan {
  const plan: DeckPlan = { places: {}, faces: {} };
  for (const session of deckMembers(sessions)) {
    plan.places[session.id] = null;
    if (session.guiMode) plan.faces[session.id] = false;
  }
  return plan;
}

export function planReorder(sessions: readonly DeckSession[], id: string, toIndex: number): DeckPlan {
  const order = deckMembers(sessions).map((member) => member.id);
  const from = order.indexOf(id);
  if (from < 0) return NOTHING;
  const to = Math.max(0, Math.min(order.length - 1, Math.trunc(toIndex)));
  if (to === from) return NOTHING;
  order.splice(to, 0, order.splice(from, 1)[0]);
  return { places: placed(sessions, order), faces: {} };
}

export function shownTab(memberIds: readonly string[], activeId: string | null | undefined, last: string | null | undefined): string | null {
  if (activeId && memberIds.includes(activeId)) return activeId;
  if (last && memberIds.includes(last)) return last;
  return memberIds[0] ?? null;
}

export const planIsEmpty = (plan: DeckPlan): boolean => !Object.keys(plan.places).length && !Object.keys(plan.faces).length;
