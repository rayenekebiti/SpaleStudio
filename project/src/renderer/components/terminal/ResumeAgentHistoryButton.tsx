import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { canResumeAgentHistory, resumeAgentHistory, type ResumableAgentHistory } from '../../lib/resume-agent-history';
import { watchAgentHistoryContext } from '../../lib/resume-agent-history-context';
import { useProjectStore } from '../../stores/project-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { isAgentDraftCloseLocked, subscribeAgentDraftCloseLock } from './agent-session-gui-drafts';

export function ResumeAgentHistoryButton({ history }: { history: ResumableAgentHistory }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const attempt = useRef<{ abort: AbortController; transferred: boolean } | null>(null);
  const closed = useSyncExternalStore(subscribeAgentDraftCloseLock, isAgentDraftCloseLocked, isAgentDraftCloseLocked);
  useEffect(() => {
    setBusy(false); setStatus(''); setError('');
    return () => {
      const pending = attempt.current;
      if (pending && !pending.transferred) pending.abort.abort();
      attempt.current = null;
    };
  }, [history.provider, history.nativeSessionId, history.cwd]);
  if (!canResumeAgentHistory(history)) return null;
  const resume = async () => {
    if (attempt.current || isAgentDraftCloseLocked()) return;
    const pending = { abort: new AbortController(), transferred: false };
    const releaseContext = watchAgentHistoryContext(pending.abort, {
      read: () => ({ projectId: useProjectStore.getState().currentProject?.metadata.id ?? null,
        workspaceId: useEnhancedWorkspaceStore.getState().currentWorkspaceId }),
      subscribe: changed => {
        const offProject = useProjectStore.subscribe(changed);
        const offWorkspace = useEnhancedWorkspaceStore.subscribe(changed);
        return () => { offProject(); offWorkspace(); };
      },
    });
    attempt.current = pending; setBusy(true); setError(''); setStatus('Preparing session...');
    try {
      await resumeAgentHistory(history, {
        signal: pending.abort.signal,
        onQueued: reason => { if (attempt.current === pending) setStatus('Queued: ' + reason); },
        onStarting: () => { pending.transferred = true; },
      });
    } catch (failure) {
      if (attempt.current === pending && !pending.abort.signal.aborted) setError(String(failure));
    } finally {
      releaseContext();
      if (attempt.current === pending) { attempt.current = null; setBusy(false); setStatus(''); }
    }
  };
  return <span className="asg-resume">
    {busy ? <><span role="status">{status}</span><button type="button" onClick={() => attempt.current?.abort.abort()}>Cancel</button></>
      : <button type="button" disabled={closed} onClick={() => { void resume(); }}>Continue session</button>}
    {error && <span role="alert">{error}</span>}
  </span>;
}
