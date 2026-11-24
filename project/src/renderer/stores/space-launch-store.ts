import { create } from 'zustand';
import type { CliPreparationProgress } from '../../shared/types';

export type SpaceTerminalPhase = 'pending' | 'preparing' | 'queued' | 'starting' | 'conversation' | 'history' | 'ready' | 'failed' | 'closed' | 'detached';
export interface SpaceLaunchRow { key: string; name: string; cliId?: string; sessionId?: string; phase: SpaceTerminalPhase; detail?: string; preparation?: CliPreparationProgress }
export interface SpaceLaunch { ownerRowKey?: string | null; finishedAt?: number; token: number; workspaceId: string | null; projectId: string | null; name: string; startedAt: number; opening: boolean; rows: SpaceLaunchRow[] }
export function spaceLaunchVisible(launch: SpaceLaunch | null, context: {
  projectId: string | null;
  destination: string | null;
  activeRow: { key: string; kind: string; workspaceId?: string } | null | undefined;
}): boolean {
  if (!launch || launch.projectId !== context.projectId || context.destination !== null) return false;
  const row = context.activeRow;
  if (!row || row.kind !== 'terminals') return false;
  if (launch.ownerRowKey) return row.key === launch.ownerRowKey;
  return !!launch.workspaceId && row.workspaceId === launch.workspaceId;
}
export const useSpaceLaunchStore = create<{ launch: SpaceLaunch | null }>(() => ({ launch: null }));
let sequence = 0;
const views = new Map<string, { owner: object; phase: SpaceTerminalPhase }>();
const settled = (phase: SpaceTerminalPhase) => ['ready', 'closed', 'detached'].includes(phase);
const step: Partial<Record<SpaceTerminalPhase, number>> = { pending: 0, preparing: 1, queued: 2, history: 2, starting: 3, conversation: 4, ready: 5 };
const backwards = (row: SpaceLaunchRow, patch: Partial<Omit<SpaceLaunchRow, 'key'>>): boolean => {
  const from = step[row.phase], to = patch.phase === undefined ? undefined : step[patch.phase];
  return !!row.sessionId && (patch.sessionId === undefined || patch.sessionId === row.sessionId)
    && from !== undefined && to !== undefined && to < from;
};
function change(token: number, update: (launch: SpaceLaunch) => SpaceLaunch): void {
  useSpaceLaunchStore.setState(state => {
    if (state.launch?.token !== token) return state;
    const launch = update(state.launch);
    if (!launch.opening && launch.rows.every(row => settled(row.phase))) return { launch: null };
    const working = launch.opening || launch.rows.some(row => !settled(row.phase) && row.phase !== 'failed');
    return { launch: { ...launch, finishedAt: working ? undefined : launch.finishedAt ?? Date.now() } };
  });
}
export function beginSpaceLaunch(input: Pick<SpaceLaunch, 'workspaceId' | 'projectId' | 'name' | 'ownerRowKey'> & { rows: Omit<SpaceLaunchRow, 'phase'>[] }): number {
  const token = ++sequence;
  useSpaceLaunchStore.setState({ launch: { ...input, token, startedAt: Date.now(), opening: true, rows: input.rows.map(row => ({ ...row, phase: 'pending' })) } });
  return token;
}
export function updateSpaceLaunchRow(token: number, key: string, patch: Partial<Omit<SpaceLaunchRow, 'key'>>): void {
  change(token, launch => ({ ...launch, rows: launch.rows.map(row => row.key !== key ? row
    : backwards(row, patch) ? { ...row, ...patch, phase: row.phase, detail: row.detail } : { ...row, ...patch }) }));
}
export function updateSpaceCliPreparation(token: number, preparation: CliPreparationProgress, key?: string): void {
  change(token, launch => ({ ...launch, rows: launch.rows.map<SpaceLaunchRow>(row => {
    if (row.sessionId || (row.cliId !== preparation.agent && row.key !== key)) return row;
    if (preparation.state === 'ready') return { ...row, phase: 'pending', preparation: undefined, detail: undefined };
    return { ...row, cliId: row.cliId || preparation.agent, preparation,
      phase: preparation.state === 'failed' ? 'failed' : 'preparing',
      detail: preparation.state === 'failed' ? preparation.message || 'CLI preparation failed' : undefined };
  }) }));
}
export function bindSpaceTerminal(token: number, key: string, session: { id: string; name?: string; type?: string; cliId?: string; restoringConversation?: boolean }): void {
  const checking = useSpaceLaunchStore.getState().launch?.token === token
    && useSpaceLaunchStore.getState().launch?.rows.find(row => row.key === key)?.phase === 'history';
  updateSpaceLaunchRow(token, key, { sessionId: session.id, name: session.name || undefined, cliId: session.cliId, detail: undefined, preparation: undefined,
    phase: views.get(session.id)?.phase ?? (checking ? 'history' : session.restoringConversation ? 'conversation' : 'starting') });
}
export function claimSpaceTerminal(sessionId: string, owner: object): void {
  views.set(sessionId, { owner, phase: 'starting' });
}
export function publishSpaceTerminal(sessionId: string, owner: object, phase: SpaceTerminalPhase): void {
  if (views.get(sessionId)?.owner !== owner) return;
  views.set(sessionId, { owner, phase });
  const launch = useSpaceLaunchStore.getState().launch;
  if (!launch) return;
  const row = launch.rows.find(row => row.sessionId === sessionId);
  if (row && row.phase !== 'detached' && row.phase !== phase) updateSpaceLaunchRow(launch.token, row.key, { phase, ...(phase !== 'failed' ? { detail: undefined } : {}) });
}
export function releaseSpaceTerminal(sessionId: string, owner: object): void {
  if (views.get(sessionId)?.owner === owner) views.delete(sessionId);
}
export function finishSpaceLaunch(token: number, workspaceId?: string | null): void {
  change(token, launch => ({ ...launch, opening: false, ...(workspaceId !== undefined ? { workspaceId } : {}),
    rows: launch.rows.map(row => !row.sessionId && row.phase !== 'failed' && row.phase !== 'closed' ? { ...row, phase: 'failed', detail: 'Could not open terminal' } : row) }));
}
export function dismissSpaceLaunch(token: number): void {
  if (useSpaceLaunchStore.getState().launch?.token === token) useSpaceLaunchStore.setState({ launch: null });
}
