import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';
import type { DetectedShell, TerminalSession } from '../../../../shared/types';
import { terminalInstances, useTerminalStore } from '../../../stores/terminal-store';
import { useDockStore } from '../../../stores/dock-store';
import { createTerminalSession } from '../../../lib/create-terminal-session';
import { detectShellsOnce } from '../../../lib/detected-shells';
import { TerminalMenu } from './TerminalMenu';
import { HandoffOverlay, type HandoffPhase } from './HandoffOverlay';
import { WorktreeDialog, discoverRepository, type RepoDiscovery } from './WorktreeDialog';
import { useCwdStore, knownCwd, refreshCwd, trackWhenReady, untrackTerminalCwd } from './cwd-tracker';
import { useMenuPrefs, copyBufferLines } from './copy-store';
import { generateHandoff, agentLabel, HandoffError } from './handoff-engine';
import { shellKindOf, cdLineFor } from './shell-quote';
import './terminal-menu.css';
import { writeTerminal } from '../../../lib/terminal-input';

interface TerminalActionsProps {
  session: TerminalSession;
  isFloating?: boolean;
}

interface HandoffState {
  agent: string;
  phase: HandoffPhase;
  status: string;
  content: string;
  error: string | null;
}

export const TerminalActions: React.FC<TerminalActionsProps> = ({ session, isFloating }) => {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [paneEl, setPaneEl] = useState<HTMLElement | null>(null);
  const [shells, setShells] = useState<DetectedShell[] | null>(null);
  const [flash, setFlash] = useState<{ text: string; warn?: boolean } | null>(null);
  const [handoff, setHandoff] = useState<HandoffState | null>(null);
  const [worktree, setWorktree] = useState<{ cwd: string; repo: RepoDiscovery } | null>(null);
  const cwd = useCwdStore((s) => s.cwds[session.id]) || session.cwd || '';
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handoffAbort = useRef<AbortController | null>(null);
  useEffect(() => () => handoffAbort.current?.abort(), []);

  useEffect(() => {
    setPaneEl(triggerRef.current?.closest('.terminal-panel') as HTMLElement | null);
    const stop = trackWhenReady(session.id);
    return () => { stop(); untrackTerminalCwd(session.id); };
  }, [session.id]);

  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);

  const showFlash = useCallback((text: string, warn = false) => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
    setFlash({ text, warn });
    flashTimer.current = setTimeout(() => setFlash(null), warn ? 4200 : 2200);
  }, []);

  const open = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    setAnchor(el.getBoundingClientRect());
    void refreshCwd(session.id, true);
    if (shells === null) void detectShellsOnce().then(setShells);
  }, [session.id, shells]);

  const close = useCallback(() => {
    setAnchor(null);
    requestAnimationFrame(() => terminalInstances.get(session.id)?.focus());
  }, [session.id]);

  const runHandoff = useCallback(async (agentId: string) => {
    handoffAbort.current?.abort();
    const controller = new AbortController();
    handoffAbort.current = controller;
    useMenuPrefs.getState().setPreferredAgent(agentId);
    const name = agentLabel(agentId);
    setHandoff({ agent: name, phase: 'generating', status: 'Starting…', content: '', error: null });
    try {
      const text = await generateHandoff(session, agentId, {
        signal: controller.signal,
        onStatus: (status) => setHandoff((h) => (h ? { ...h, status } : h)),
        onChunk: (content) => setHandoff((h) => (h ? { ...h, content } : h)),
      });
      if (controller.signal.aborted || handoffAbort.current !== controller) return;
      setHandoff((h) => (h ? { ...h, phase: 'complete', status: '', content: text } : h));
    } catch (err) {
      if (controller.signal.aborted || handoffAbort.current !== controller) return;
      const message = err instanceof HandoffError ? err.message : `Handoff failed: ${(err as Error).message || err}`;
      setHandoff((h) => (h ? { ...h, phase: 'error', status: '', error: message } : h));
    }
  }, [session]);

  const paneKind = shellKindOf(session.shell);
  const worktreeDisabledReason = paneKind === 'wsl'
    ? 'Not available in WSL terminals yet'
    : null;

  const openWorktree = useCallback(async () => {
    const live = await refreshCwd(session.id, true);
    const repo = await discoverRepository(live);
    setWorktree({ cwd: live, repo });
  }, [session.id]);

  const onWorktreeCreated = useCallback(async ({ worktreePath }: { worktreePath: string }) => {
    let busy = false;
    try { busy = await window.spalestudio.terminalHasChild(session.id); } catch { }
    if (busy) {
      return 'The worktree is ready, but something is still running here. Quit it, then cd to the new path.';
    }
    writeTerminal(session.id, `${cdLineFor(shellKindOf(session.shell), worktreePath)}\r`);
    useCwdStore.getState().set(session.id, worktreePath);
    setTimeout(() => { void refreshCwd(session.id, true); }, 600);
    return null;
  }, [session.id, session.shell]);

  const copyPath = useCallback(() => {
    const p = knownCwd(session.id);
    if (!p) return;
    window.spalestudio.clipboardWriteText(p);
    showFlash('Path copied');
  }, [session.id, showFlash]);

  const copyOutput = useCallback((lines: number) => {
    useMenuPrefs.getState().setCopyLines(lines);
    const term = terminalInstances.get(session.id);
    if (!term) { showFlash('Nothing to copy yet', true); return; }
    const n = copyBufferLines(term, lines);
    showFlash(lines === 0 ? 'Copied' : `Copied ${n} lines`);
  }, [session.id, showFlash]);

  const openDirectory = useCallback(() => {
    const p = knownCwd(session.id);
    if (p) window.spalestudio.fsReveal(p);
  }, [session.id]);

  const reopenWith = useCallback(async (shell: DetectedShell) => {
    const live = await refreshCwd(session.id, true);
    const store = useTerminalStore.getState();
    const at = store.sessions.findIndex((s) => s.id === session.id);
    try {
      const created = await createTerminalSession({
        cwd: live,
        name: session.name,
        shell: shell.path,
        shellArgs: shell.kind === 'wsl' && shell.distro ? ['-d', shell.distro] : undefined,
      });
      useTerminalStore.getState().removeSession(session.id);
      const after = useTerminalStore.getState().sessions;
      const nowAt = after.findIndex((s) => s.id === created.id);
      if (nowAt !== -1 && at !== -1 && nowAt !== at) {
        useTerminalStore.getState().reorderSession(nowAt, Math.min(at, after.length - 1));
      }
      useTerminalStore.getState().setActive(created.id);
    } catch (err) {
      showFlash(`${shell.name} did not open: ${(err as Error).message || err}`, true);
    }
  }, [session.id, session.name, showFlash]);

  const runElevated = useCallback(async (shell: DetectedShell) => {
    const live = await refreshCwd(session.id, true);
    try {
      await window.spalestudio.terminalOpenElevated(shell.id, live);
      showFlash(`Opening ${shell.name} as administrator`);
    } catch (err) {
      showFlash(String((err as Error).message || err), true);
    }
  }, [session.id, showFlash]);

  const inPane = (node: React.ReactNode) => (paneEl ? createPortal(node, paneEl) : null);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="terminal-header-btn tmenu-trigger"
        onClick={(e) => { e.stopPropagation(); if (anchor) close(); else open(); }}
        onMouseDown={(e) => e.stopPropagation()}
        title="Terminal actions"
        aria-label="Terminal actions"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        style={isFloating ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) : undefined}
      >
        <MoreHorizontal size={14} />
      </button>

      {anchor && (
        <TerminalMenu
          session={session}
          anchor={anchor}
          cwd={cwd}
          handoffBusy={handoff?.phase === 'generating'}
          shells={shells}
          worktreeDisabledReason={worktreeDisabledReason}
          onClose={close}
          onHandoff={(id) => { void runHandoff(id); }}
          onWorktree={() => { void openWorktree(); }}
          onOpenGitPanel={() => useDockStore.getState().toggleGitPanel()}
          onCopyPath={copyPath}
          onCopyOutput={copyOutput}
          onOpenDirectory={openDirectory}
          onReopenWith={(s) => { void reopenWith(s); }}
          onRunElevated={(s) => { void runElevated(s); }}
        />
      )}

      {inPane(
        <>
          {handoff && (
            <HandoffOverlay
              agentName={handoff.agent}
              phase={handoff.phase}
              status={handoff.status}
              content={handoff.content}
              error={handoff.error}
              onClose={() => { handoffAbort.current?.abort(); setHandoff(null); }}
            />
          )}
          {flash && (
            <div className={`tmenu-flash${flash.warn ? ' warn' : ''}`} role="status">{flash.text}</div>
          )}
        </>,
      )}

      {worktree && (
        <WorktreeDialog
          cwd={worktree.cwd}
          repo={worktree.repo}
          onClose={() => setWorktree(null)}
          onCreated={onWorktreeCreated}
        />
      )}
    </>
  );
};
