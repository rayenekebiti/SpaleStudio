import type { ResourceRequest, ResourceAdmission } from '../../shared/resource-types';

export interface ExecutionResult { ok: boolean; queued?: boolean; reason?: string }
export interface TerminalExecutionIntent {
  readonly requestId: string;
  readonly kind: 'gui' | 'paste';
  readonly text: string;
  readonly operatorPrefix?: string;
}
export interface TerminalExecutionAdmission extends ExecutionResult { lease?: string }
declare module '../../shared/types' {
  interface IpcApi {
    terminalParkExecution?: (sessionId: string, checkpointAt: number, stoppedAt: number) => Promise<ExecutionResult>;
    terminalAcquireExecution?: (sessionId: string) => Promise<ExecutionResult>;
    terminalCancelExecution?: (sessionId: string) => Promise<ExecutionResult>;
    terminalExecutionRequest: (sessionId: string, intent: TerminalExecutionIntent) => Promise<TerminalExecutionAdmission>;
    terminalExecutionCancel: (sessionId: string, requestId: string) => Promise<ExecutionResult>;
    terminalExecutionGui: (sessionId: string, lease: string, archiveId: string, text: string, requestId: string, parsedSeq: number, operatorPrefix?: string) => Promise<{ ok: true }>;
    terminalExecutionPaste: (sessionId: string, lease: string) => Promise<boolean>;
    terminalExecutionSubmit: (sessionId: string, lease: string) => Promise<boolean>;
  }
}

export function createTerminalExecutionIntent(kind: TerminalExecutionIntent['kind'], text: string,
  operatorPrefix?: string, requestId: string = crypto.randomUUID()): TerminalExecutionIntent {
  return Object.freeze({ requestId, kind, text, ...(operatorPrefix === undefined ? {} : { operatorPrefix }) });
}

export async function tryTerminalExecutionIntent(sessionId: string, intent: TerminalExecutionIntent): Promise<TerminalExecutionAdmission> {
  const api = window.spalestudio.terminalExecutionRequest;
  if (!api) throw new Error('This shell cannot bind queued execution to this exact message. Rebuild and restart before retrying.');
  const result = await api(sessionId, intent);
  if (result.ok && (typeof result.lease !== 'string' || !result.lease)) {
    throw new Error('The message execution lease could not be confirmed. Your message was kept.');
  }
  return result;
}

export async function cancelTerminalExecutionIntent(sessionId: string, intent: TerminalExecutionIntent): Promise<void> {
  const result = await window.spalestudio.terminalExecutionCancel(sessionId, intent.requestId);
  if (result && !result.ok) throw new Error(result.reason || 'The message execution request could not be cancelled.');
}

export async function awaitTerminalExecutionIntent(sessionId: string, intent: TerminalExecutionIntent,
  signal?: AbortSignal, onQueued?: (reason: string) => void, canContinue?: () => boolean): Promise<string> {
  let admitted = false;
  let wake: (() => void) | undefined;
  let revision = 0;
  let ended = false;
  const changed = () => { revision++; wake?.(); };
  const off = window.spalestudio.onResourceUpdate(changed);
  const offExit = window.spalestudio.onTerminalExit(id => { if (id === sessionId) { ended = true; changed(); } });
  const cancelled = () => ended || signal?.aborted || canContinue?.() === false;
  signal?.addEventListener('abort', changed);
  try {
    while (true) {
      if (cancelled()) throw abortError();
      const before = revision;
      const result = await tryTerminalExecutionIntent(sessionId, intent);
      if (cancelled()) throw abortError();
      if (result.ok) { admitted = true; return result.lease!; }
      if (!result.queued) throw new Error(result.reason || 'The resident CLI could not accept this message.');
      onQueued?.(result.reason || 'Waiting for a safe execution slot; the CLI remains open.');
      if (before !== revision) continue;
      await new Promise<void>(resolve => {
        const timer = setTimeout(done, 5_000);
        function done() { clearTimeout(timer); wake = undefined; resolve(); }
        wake = done;
        if (cancelled() || before !== revision) done();
      });
    }
  } finally {
    off(); offExit(); signal?.removeEventListener('abort', changed);
    if (!admitted) await cancelTerminalExecutionIntent(sessionId, intent).catch(error => {
      if (!ended) console.warn('[resources] exact message cancellation failed:', error);
    });
  }
}
declare module '../../shared/resource-types' {
  interface ResourceAgent { execution?: 'active' | 'idle' | 'queued' }
}

export async function parkTerminalExecution(sessionId: string, checkpointAt: number, stoppedAt: number): Promise<ExecutionResult> {
  const api = window.spalestudio.terminalParkExecution;
  if (!api) return { ok: false, reason: 'This shell cannot release execution capacity while retaining its CLI.' };
  return api(sessionId, checkpointAt, stoppedAt);
}

const NOT_IN_BUILD = /is not available in this build/i;

export async function tryTerminalExecution(sessionId: string): Promise<ExecutionResult> {
  const api = window.spalestudio.terminalAcquireExecution;
  if (!api) return { ok: true };
  try {
    return await api(sessionId);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (NOT_IN_BUILD.test(text)) return { ok: true };
    throw error;
  }
}

export async function awaitTerminalExecution(sessionId: string, signal?: AbortSignal,
  onQueued?: (reason: string) => void, canContinue?: () => boolean): Promise<void> {
  const api = window.spalestudio.terminalAcquireExecution;
  if (!api) return;
  let admitted = false;
  let wake: (() => void) | undefined;
  let revision = 0;
  let ended = false;
  const changed = () => { revision++; wake?.(); };
  const off = window.spalestudio.onResourceUpdate(changed);
  const offExit = window.spalestudio.onTerminalExit(id => { if (id === sessionId) { ended = true; changed(); } });
  const cancelled = () => ended || signal?.aborted || canContinue?.() === false;
  signal?.addEventListener('abort', changed);
  try {
    while (true) {
      if (cancelled()) throw abortError();
      const before = revision;
      let result: ExecutionResult;
      try {
        result = await api(sessionId);
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        if (!NOT_IN_BUILD.test(text)) throw error;
        return;
      }
      if (cancelled()) throw abortError();
      if (result.ok) { admitted = true; return; }
      if (!result.queued) throw new Error(result.reason || 'The resident CLI could not resume.');
      onQueued?.(result.reason || 'Waiting for a safe execution slot; the CLI remains open.');
      if (before !== revision) continue;
      await new Promise<void>(resolve => {
        const timer = setTimeout(done, 5_000);
        function done() { clearTimeout(timer); wake = undefined; resolve(); }
        wake = done;
        if (cancelled() || before !== revision) done();
      });
    }
  } finally {
    off(); offExit(); signal?.removeEventListener('abort', changed);
    if (!admitted) {
      try {
        const result = await window.spalestudio.terminalCancelExecution?.(sessionId);
        if (result && !result.ok && !ended) console.warn('[resources] resident execution cancellation failed:', result.reason);
      } catch (error) {
        if (!ended) console.warn('[resources] resident execution cancellation failed:', error);
      }
    }
  }
}

export function cancelResourceRequests(scope: { id?: string; owner?: string }): Promise<void> {
  return window.spalestudio.resourceCancel(scope);
}
const abortError = () => new DOMException('Resource request cancelled', 'AbortError');
export async function awaitResourceAdmission(
  request: ResourceRequest, signal?: AbortSignal, onQueued?: (reason: string) => void,
): Promise<string> {
  let admitted = false;
  let wake: (() => void) | null = null;
  let revision = 0;
  const changed = () => { revision++; wake?.(); };
  const off = window.spalestudio.onResourceUpdate(changed);
  signal?.addEventListener('abort', changed);
  try {
    while (true) {
      if (signal?.aborted) throw abortError();
      const before = revision;
      const result: ResourceAdmission = await window.spalestudio.resourceRequest(request);
      if (signal?.aborted) throw abortError();
      if (result.status === 'admitted' && result.ticket) { admitted = true; return result.ticket; }
      if (result.status !== 'queued') throw new Error(result.reason || 'The resource governor could not admit this agent.');
      onQueued?.(result.reason);
      if (before !== revision) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, 5_000);
        function done() { clearTimeout(timer); wake = null; resolve(); }
        wake = done;
        if (signal?.aborted || before !== revision) done();
      });
    }
  } finally {
    off();
    signal?.removeEventListener('abort', changed);
    if (!admitted) await cancelResourceRequests({ id: request.id }).catch(() => {});
  }
}
export const waitForResource = awaitResourceAdmission;
