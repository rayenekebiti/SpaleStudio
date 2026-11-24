import type { TerminalSession } from '../../../shared/types';
import { sendStudioTerminalInput, type AgentGuiInputPorts, type StudioTerminalDraft } from '../agent-session-input';
import { useSwarmStore } from '../../stores/swarm-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { ownsSwarmTerminal } from './session-continuity';
import { swarmController } from './controller';
import { swarmInputStopRevision, watchSwarmInputStop } from './terminal-operator-stop';

export interface SwarmTerminalOperatorContext {
  workspaceId: string;
  swarmCreatedAt: number;
  agentId: string;
  projectId?: string | null;
}
const keyOf = (c: SwarmTerminalOperatorContext) => JSON.stringify([c.projectId ?? '', c.workspaceId, c.swarmCreatedAt, c.agentId]);

export function swarmTerminalOperatorOwner(context: SwarmTerminalOperatorContext) {
  const state = useSwarmStore.getState();
  const swarm = state.swarms[context.workspaceId];
  if (!swarm || swarm.createdAt !== context.swarmCreatedAt
    || (swarm.projectId ?? null) !== (context.projectId ?? null)
    || (state.hydratedFor ?? null) !== (context.projectId ?? null)) return undefined;
  const agent = swarm.agents.find(a => a.id === context.agentId);
  return agent ? { swarm, agent } : undefined;
}
export const validSwarmTerminalOperator = (context: SwarmTerminalOperatorContext): boolean => !!swarmTerminalOperatorOwner(context);

type Registration = { sessionId: string; ports: AgentGuiInputPorts; onChange: () => void };
type Slot = { draft: StudioTerminalDraft; registrations: Set<Registration>; listeners: Set<() => void>; pending?: Promise<void>; reconnectArchiveId?: string; attempted?: { archiveId: string; body: string } };
const retainedSlots = import.meta.hot?.data.operatorSlots;
const slots: Map<string, Slot> = retainedSlots instanceof Map ? retainedSlots : new Map();
if (import.meta.hot) import.meta.hot.dispose(data => { data.operatorSlots = slots; });
function slotFor(context: SwarmTerminalOperatorContext): Slot {
  const key = keyOf(context);
  let slot = slots.get(key);
  if (!slot) { slot = { draft: { text: '', cursor: 0, status: '', sending: false }, registrations: new Set(), listeners: new Set() }; slots.set(key, slot); }
  return slot;
}
export const swarmTerminalDraft = (context: SwarmTerminalOperatorContext): StudioTerminalDraft => slotFor(context).draft;
const notify = (slot: Slot) => { for (const fn of [...slot.listeners, ...[...slot.registrations].map(r => r.onChange)]) { try { fn(); } catch { } } };
export const swarmTerminalReconnectArchive = (context: SwarmTerminalOperatorContext): string | undefined =>
  validSwarmTerminalOperator(context) ? slotFor(context).reconnectArchiveId : undefined;
export function clearSwarmTerminalReconnect(context: SwarmTerminalOperatorContext): void {
  const slot = slotFor(context); slot.reconnectArchiveId = undefined;
  slot.draft.status = 'Conversation connected. Press Enter to send your message.'; notify(slot);
}
export function subscribeSwarmTerminalDraft(context: SwarmTerminalOperatorContext, onChange: () => void): () => void {
  const slot = slotFor(context); slot.listeners.add(onChange); return () => { slot.listeners.delete(onChange); };
}
export function registerSwarmTerminalInput(context: SwarmTerminalOperatorContext, sessionId: string,
  ports: AgentGuiInputPorts, onChange: () => void): () => void {
  if (!validSwarmTerminalOperator(context)) return () => {};
  const slot = slotFor(context), registration = { sessionId, ports, onChange };
  slot.registrations.add(registration);
  return () => { slot.registrations.delete(registration); };
}
function matchesRegistration(context: SwarmTerminalOperatorContext, registration: Registration, liveOnly = false): boolean {
  const owner = swarmTerminalOperatorOwner(context), terminal = registration.ports.current();
  if (!owner || !terminal || terminal.id !== registration.sessionId) return false;
  if (terminal.isActive) return ownsSwarmTerminal(context.workspaceId, owner.agent, terminal);
  if (terminal.workspaceId !== context.workspaceId || terminal.cliId !== owner.agent.agentType) return false;
  if (liveOnly || !terminal.archiveId || !terminal.id.startsWith('swarm-archive:')) return false;
  try {
    const identity = JSON.parse(terminal.id.slice('swarm-archive:'.length));
    return Array.isArray(identity) && identity.length === 4 && identity[0] === context.workspaceId
      && identity[1] === context.swarmCreatedAt && identity[2] === context.agentId && identity[3] === terminal.archiveId;
  } catch { return false; }
}
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export function submitSwarmTerminalInput(context: SwarmTerminalOperatorContext): Promise<void> {
  const slot = slotFor(context);
  if (slot.pending) return slot.pending;
  if (!slot.draft.text.trim() || slot.draft.sending) return Promise.resolve();
  const stopRevision = swarmInputStopRevision(context);
  const pending = Promise.resolve().then(() => submit(context, slot, stopRevision));
  slot.pending = pending;
  return pending.finally(() => { if (slot.pending === pending) slot.pending = undefined; notify(slot); });
}
async function submit(context: SwarmTerminalOperatorContext, slot: Slot, stopRevision: number): Promise<void> {
  const draft = slot.draft, body = draft.text;
  const original = swarmTerminalOperatorOwner(context);
  if (slot.attempted?.body !== body) slot.attempted = undefined;
  const abort = new AbortController();
  const stopped = () => new Error('This agent was stopped. Your draft was kept.');
  const stopWatching = watchSwarmInputStop(context, () => abort.abort(stopped()));
  let noPanelSince: number | undefined;
  const check = () => {
    abort.signal.throwIfAborted();
    if (swarmInputStopRevision(context) !== stopRevision) throw stopped();
    const current = swarmTerminalOperatorOwner(context);
    if (!original || !current || current.swarm.rootPath !== original.swarm.rootPath
      || current.agent.agentType !== original.agent.agentType || current.agent.label !== original.agent.label) {
      throw new Error('This saved agent changed. Your draft was kept.');
    }
    if (draft.text !== body) throw new Error('Your draft changed while the agent was resuming. Send it again when ready.');
    if (slot.registrations.size) noPanelSince = undefined;
    else { noPanelSince ??= Date.now(); if (Date.now() - noPanelSince > 1500) throw new Error('The terminal view was closed. Your draft was kept.'); }
    return current;
  };
  const guard = setInterval(() => { try { check(); } catch (error) { abort.abort(error); } }, 100);
  try {
    check();
    const sources = [...slot.registrations].filter(r => matchesRegistration(context, r));
    if (!sources.length) throw new Error('Open this Swarm agent terminal before sending.');
    const source = sources.find(r => r.ports.current()?.isActive) ?? sources[0];
    const sourceArchive = draft.archiveId ?? source.ports.archiveId();
    let target: TerminalSession | undefined = source.ports.current();
    let continued = false;
    if (!target?.isActive) {
      draft.status = 'Resuming conversation. Your message is kept until its input is ready.'; notify(slot);
      target = await swarmController.resumeTerminalForOperator(context, abort.signal, target);
      check(); continued = true;
    }
    const targetArchive = continued ? target?.archiveId : source.ports.archiveId() ?? target?.archiveId;
    if (!target || !targetArchive) throw new Error('The terminal identity could not be confirmed. Your draft was kept.');
    const targetId = target.id;
    if (sourceArchive && sourceArchive !== targetArchive) {
      if (slot.attempted && slot.attempted.archiveId !== targetArchive) throw new Error('The earlier send could not be confirmed. Check its original terminal before sending to another session.');
      if (!continued || !target.historyKey) throw new Error('The agent session changed. Your draft was kept.');
      if (!swarmController.startedOnNewLine(targetId, targetArchive, target.historyKey)) {
        const lineage = await window.spalestudio.terminalContinuation(target.historyKey, targetArchive);
        check();
        if (lineage.historyBindingValid === false || lineage.latestArchiveId !== targetArchive
          || !lineage.archiveIds.includes(sourceArchive) || lineage.provider !== original!.agent.agentType) {
          throw new Error('The resumed terminal does not own this saved history. Your draft was kept.');
        }
      }
    }
    if (continued) draft.archiveId = targetArchive;
    const deadline = Date.now() + 30_000;
    let registration: Registration | undefined;
    while (Date.now() < deadline) {
      const current = check();
      const nativeOwner = useTerminalStore.getState().sessions.find(t => t.id === targetId);
      if (!nativeOwner?.isActive || (nativeOwner.archiveId && nativeOwner.archiveId !== targetArchive) || !ownsSwarmTerminal(context.workspaceId, current.agent, nativeOwner)) {
        throw new Error('The resumed agent ended or changed. Your draft was kept.');
      }
      registration = [...slot.registrations].find(r => r.sessionId === targetId && matchesRegistration(context, r, true)
        && r.ports.archiveId() === targetArchive && r.ports.parserReady());
      if (registration) break;
      await pause(75);
    }
    if (!registration) throw new Error('The agent input is still loading. Your draft was kept; send again when ready.');
    check();
    const ports = registration.ports;
    const guarded: AgentGuiInputPorts = { ...ports,
      heldReason: () => { try { check(); } catch (error) { return String((error as Error)?.message ?? error); } return ports.heldReason?.(); },
    };
    slot.attempted = { archiveId: targetArchive, body };
    await sendStudioTerminalInput(targetId, original!.agent.label, draft, guarded);
    if (!draft.text) { slot.attempted = undefined; slot.reconnectArchiveId = undefined; }
    notify(slot);
  } catch (error) {
    const failure = error as { code?: string; archiveId?: string };
    slot.reconnectArchiveId = failure?.code === 'SWARM_HISTORY_RECONNECT_REQUIRED' && typeof failure.archiveId === 'string'
      ? failure.archiveId : undefined;
    draft.status = 'Held: ' + String((error as Error)?.message ?? error); notify(slot);
  } finally { clearInterval(guard); stopWatching(); }
}
