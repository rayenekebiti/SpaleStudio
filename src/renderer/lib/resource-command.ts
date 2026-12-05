import type { TerminalCreateOptions, TerminalSession } from '../../shared/types';
import type { ResourceRequest } from '../../shared/resource-types';
import { awaitResourceAdmission, cancelResourceRequests } from './resource-client';
import { hasPendingTerminalClose } from './terminal-close';
import { freezeQueuedLaunch } from './resource-launch-witness';
import { writeTerminal } from './terminal-input';

const cancelled = () => new DOMException('Agent launch cancelled', 'AbortError');
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(); };
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(cancelled()); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

interface TerminalDimensions { cols: number; rows: number }
type ReadTerminalDimensions = () => TerminalDimensions | undefined;

function readDimensions(read?: ReadTerminalDimensions): TerminalDimensions | undefined {
  try {
    const value = read?.();
    if (!value || !Number.isFinite(value.cols) || !Number.isFinite(value.rows)
      || value.cols <= 0 || value.rows <= 0) return undefined;
    return { cols: Math.max(20, Math.min(500, Math.trunc(value.cols))),
      rows: Math.max(5, Math.min(200, Math.trunc(value.rows))) };
  } catch { return undefined; }
}

export interface TerminalAdmission {
  request: ResourceRequest;
  ticket?: string;
  signal?: AbortSignal;
  onQueued?: (reason: string) => void;
  getDimensions?: ReadTerminalDimensions;
}
export async function startWithResourceAdmission(
  id: string, cols: number, rows: number, admission: TerminalAdmission,
): Promise<void> {
  let ticket = admission.ticket;
  while (true) {
    if (admission.signal?.aborted || hasPendingTerminalClose(id)) throw cancelled();
    try {
      const size = readDimensions(admission.getDimensions) ?? { cols, rows };
      if (admission.signal?.aborted || hasPendingTerminalClose(id)) throw cancelled();
      await window.spalestudio.terminalStart(id, size.cols, size.rows, ticket ? {resourceTicket:ticket} : undefined);
      await cancelResourceRequests({id:admission.request.id}).catch(()=>{});
      return;
    } catch (error) {
      if (admission.signal?.aborted || hasPendingTerminalClose(id)) throw cancelled();
      const message = String((error as Error)?.message ?? error);
      if (!/RESOURCE_(?:DEFERRED|QUEUED):/.test(message)) throw error;
      admission.onQueued?.(message.replace(/^.*?RESOURCE_\w+:\s*/, ''));
      await cancelResourceRequests({id:admission.request.id}).catch(()=>{});
      ticket = await awaitResourceAdmission(admission.request, admission.signal, admission.onQueued);
    }
  }
}

export interface TerminalStartOptions {
  signal?: AbortSignal;
  onQueued?: (reason: string) => void;
  getDimensions?: ReadTerminalDimensions;
}
interface StartObservation {
  promise?: Promise<void>;
  reason?: string;
  listeners: Set<(reason: string) => void>;
  dimensions: Map<symbol, { read: ReadTerminalDimensions; signal?: AbortSignal }>;
}
const pendingStarts = new Map<string, StartObservation & {
  admission: TerminalAdmission; cleanup: () => void;
}>();
const restoredStarts = new Map<string, StartObservation>();
const deferredStart = (error: unknown) => /RESOURCE_(?:DEFERRED|QUEUED):/.test(String((error as Error)?.message ?? error));
const queuedReason = (error: unknown) => String((error as Error)?.message ?? error).replace(/^.*?RESOURCE_\w+:\s*/, '');
function notifyQueued(start: StartObservation, reason: string): void {
  start.reason = reason;
  for (const listener of start.listeners) listener(reason);
}
function observeDimensions(start: StartObservation, cols: number, rows: number, options: TerminalStartOptions): () => void {
  const token = Symbol();
  const release = () => {
    start.dimensions.delete(token);
    options.signal?.removeEventListener('abort', release);
  };
  if (!options.signal?.aborted) {
    start.dimensions.set(token, { read: options.getDimensions ?? (() => ({ cols, rows })), signal: options.signal });
    options.signal?.addEventListener('abort', release, { once: true });
  }
  return release;
}
function latestDimensions(start: StartObservation): TerminalDimensions | undefined {
  for (const source of [...start.dimensions.values()].reverse()) {
    if (source.signal?.aborted) continue;
    const size = readDimensions(source.read);
    if (size && !source.signal?.aborted) return size;
  }
  return undefined;
}
function observeStart(start: StartObservation, options: TerminalStartOptions, releaseDimensions: () => void): Promise<void> {
  const { signal, onQueued } = options;
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => { releaseDimensions(); signal?.removeEventListener('abort', abort); if (onQueued) start.listeners.delete(onQueued); };
    const abort = () => { cleanup(); reject(cancelled()); };
    if (!signal?.aborted && onQueued) { start.listeners.add(onQueued); if (start.reason) onQueued(start.reason); }
    signal?.addEventListener('abort', abort, { once: true });
    start.promise!.then(() => { cleanup(); resolve(); }, error => { cleanup(); reject(error); });
    if (signal?.aborted) abort();
  });
}

async function startRestoredTerminal(id: string, cols: number, rows: number, onQueued: (reason: string) => void, getDimensions: ReadTerminalDimensions): Promise<void> {
  let ended = false, outputSeen = false, revision = 0;
  let wake: (() => void) | undefined;
  let identity: { createdAt?: number; historyKey?: string } | undefined;
  const changed = () => { revision++; wake?.(); };
  const offResource = window.spalestudio.onResourceUpdate(changed);
  const offExit = window.spalestudio.onTerminalExit(exitId => { if (exitId === id) { ended = true; changed(); } });
  const offData = window.spalestudio.onTerminalData(terminalId => { if (terminalId === id) { outputSeen = true; changed(); } });
  const assertOpen = () => { if (ended || hasPendingTerminalClose(id)) throw cancelled(); };
  const verifyIdentity = async () => {
    const list = window.spalestudio.terminalList;
    if (!list) throw new Error('Terminal status is not available in this build.');
    const sessions = await list();
    assertOpen();
    const session = sessions.find(item => item.id === id);
    if (!session || session.isActive === false) throw cancelled();
    if (identity && (identity.createdAt !== session.createdAt || identity.historyKey !== session.historyKey)) throw cancelled();
    identity ??= { createdAt: session.createdAt, historyKey: session.historyKey };
  };
  let retry = false;
  try {
    while (true) {
      assertOpen();
      if (retry) await verifyIdentity();
      if (outputSeen) return;
      const before = revision;
      const attemptedAt = Date.now();
      try {
        const size = readDimensions(getDimensions) ?? { cols, rows };
        assertOpen();
        await window.spalestudio.terminalStart(id, size.cols, size.rows);
        assertOpen();
        return;
      } catch (error) {
        assertOpen();
        if (!deferredStart(error)) throw error;
        onQueued(queuedReason(error));
        if (!identity) await verifyIdentity();
      }
      retry = true;
      await new Promise<void>(resolve => {
        let timer: ReturnType<typeof setTimeout>;
        const done = () => { clearTimeout(timer); wake = undefined; resolve(); };
        wake = () => { clearTimeout(timer); timer = setTimeout(done, ended || hasPendingTerminalClose(id) ? 0 : Math.max(0, 500 - (Date.now() - attemptedAt))); };
        timer = setTimeout(done, 5_000);
        if (ended || outputSeen || before !== revision || hasPendingTerminalClose(id)) wake();
      });
    }
  } finally { offResource(); offExit(); offData(); }
}
export function registerTerminalAdmission(id: string, admission: TerminalAdmission, settled: () => void): void {
  pendingStarts.get(id)?.cleanup();
  const controller = new AbortController();
  let cleaned = false;
  const cleanup = () => {
    if(cleaned)return;cleaned=true;
    pendingStarts.delete(id);offExit();offData();admission.signal?.removeEventListener('abort',abort);settled();
  };
  const abort = () => {
    controller.abort();
    cleanup();
    void cancelResourceRequests({id:admission.request.id}).catch(()=>{});
  };
  const offExit = window.spalestudio.onTerminalExit(exitId=>{if(exitId===id)abort();});
  const offData = window.spalestudio.onTerminalData(terminalId=>{if(terminalId===id)cleanup();});
  pendingStarts.set(id,{admission:{...admission,signal:controller.signal},cleanup,listeners:new Set(),dimensions:new Map()});
  admission.signal?.addEventListener('abort',abort,{once:true});
  if(admission.signal?.aborted)abort();
}
export function startTerminalWithAdmission(id: string, cols: number, rows: number, options: TerminalStartOptions = {}): Promise<void> {
  if (options.signal?.aborted || hasPendingTerminalClose(id)) return Promise.reject(cancelled());
  const pending = pendingStarts.get(id);
  if (pending) {
    const releaseDimensions = observeDimensions(pending, cols, rows, options);
    if (!pending.promise) pending.promise = startWithResourceAdmission(id,cols,rows,{
      ...pending.admission,
      getDimensions: () => latestDimensions(pending),
      onQueued: reason => { pending.admission.onQueued?.(reason); notifyQueued(pending, reason); },
    }).catch(async error=>{await cancelResourceRequests({id:pending.admission.request.id}).catch(()=>{});throw error;})
      .finally(pending.cleanup);
    return observeStart(pending, options, releaseDimensions);
  }
  let start = restoredStarts.get(id);
  if (!start) {
    start = { listeners: new Set(), dimensions: new Map() };
    restoredStarts.set(id, start);
  }
  const owned = start;
  const releaseDimensions = observeDimensions(owned, cols, rows, options);
  if (!owned.promise) {
    owned.promise = startRestoredTerminal(id,cols,rows,reason=>notifyQueued(owned,reason),()=>latestDimensions(owned))
      .finally(() => { if (restoredStarts.get(id) === owned) restoredStarts.delete(id); });
  }
  return observeStart(owned, options, releaseDimensions);
}

export interface GovernedCommandOptions {
  terminal: TerminalCreateOptions;
  command: string;
  provider: string;
  owner: string;
  priority?: ResourceRequest['priority'];
  signal?: AbortSignal;
  onQueued?: (reason: string) => void;
}
export interface GovernedCommandSession {
  session: TerminalSession;
  start: (command: string, size?: { cols?: number; rows?: number; settleMs?: number }) => Promise<void>;
  close: () => Promise<void>;
}
export async function prepareGovernedCommand(
  options: GovernedCommandOptions,
  create: (payload: TerminalCreateOptions, signal?: AbortSignal) => Promise<TerminalSession> = payload => window.spalestudio.terminalCreate(payload),
): Promise<GovernedCommandSession> {
  const requestId = 'command:' + Date.now() + ':' + Math.random().toString(36).slice(2);
  const { signal, onQueued } = options;
  if(!options.command||options.command.length>65536)throw Error('A bounded complete command is required before queueing.');
  const command=options.command;
  const terminal=freezeQueuedLaunch({...options.terminal,resourceProvider:options.provider,resourceOwner:options.owner});
  const request: ResourceRequest = {
    id: requestId, owner: options.owner, provider: options.provider,
    priority: options.priority ?? 'interactive', profile: terminal.resourceProfile,
    launchWitness:Object.freeze({terminal,shellCommand:command}),
  };
  const ticket = await awaitResourceAdmission(request, signal, onQueued);
  let session: TerminalSession | undefined;
  let closed = false;
  let ended = false;
  let wake: (() => void) | undefined;
  let started = false;
  let startPromise: Promise<void> | undefined;
  const close = async () => {
    if (closed) return;
    closed = true;
    wake?.();
    signal?.removeEventListener('abort', abort);
    if (session) await Promise.resolve(window.spalestudio.terminalClose(session.id)).catch(() => {});
    await cancelResourceRequests({ id: requestId }).catch(() => {});
  };
  const abort = () => { void close(); };
  try {
    if (signal?.aborted) throw cancelled();
    session = await create({
      ...terminal, resourceTicket: ticket,
      resourceProvider: options.provider, resourceOwner: options.owner,
    }, signal);
    if (!session?.id) throw new Error('Terminal creation did not return a session');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) throw cancelled();
  } catch (error) { await close(); throw error; }
  const id = session.id;
  return {
    session, close,
    start(requestedCommand, size = {}) {
      if(requestedCommand!==command)return Promise.reject(new Error('Queued command changed; cancel it and prepare a fresh request.'));
      if (startPromise) return startPromise;
      startPromise = (async () => {
        if (closed || ended || signal?.aborted) throw cancelled();
        await startWithResourceAdmission(id, size.cols ?? 120, size.rows ?? 30, {request,ticket,signal,onQueued});
        await pause(size.settleMs ?? 900, signal);
        let revision = 0;
        const changed = () => { revision++; wake?.(); };
        const off = window.spalestudio.onResourceUpdate(changed);
        signal?.addEventListener('abort', changed);
        const offExit = window.spalestudio.onTerminalExit((exitId) => { if (exitId === id) { ended = true; changed(); } });
        try {
          while (true) {
            if (closed || ended || signal?.aborted) throw cancelled();
            const before = revision;
            const admission = await window.spalestudio.terminalCheckAgentStart(id);
            if (closed || ended || signal?.aborted) throw cancelled();
            if (admission.ok) break;
            const reason = admission.reason || 'The agent cannot safely start.';
            if (!/^RESOURCE_(?:DEFERRED|QUEUED):/.test(reason) || /reservation no longer exists/i.test(reason)) throw new Error(reason);
            onQueued?.(reason.replace(/^RESOURCE_\w+:\s*/, ''));
            if (before !== revision) continue;
            await new Promise<void>(resolve => {
              const timer = setTimeout(done, 5_000);
              function done() { clearTimeout(timer); wake = undefined; resolve(); }
              wake = done;
              if (closed || ended || signal?.aborted || before !== revision) done();
            });
          }
          if (closed || ended || signal?.aborted) throw cancelled();
          await writeTerminal(id, command + '\r');
          started = true;
        } finally { off(); offExit(); signal?.removeEventListener('abort', changed); }
      })().catch(async error => { await close(); throw error; }).finally(() => {
        if (started) signal?.removeEventListener('abort', abort);
      });
      return startPromise;
    },
  };
}
