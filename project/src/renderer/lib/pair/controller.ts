import { usePairStore } from '../../stores/pair-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { useTerminalStore, terminalInstances } from '../../stores/terminal-store';
import { useTrustStore } from '../../stores/trust-store';
import { awaitingPermissionMenu } from '../agent-gate';
import { createMenuTailKeeper, isTurnBoundary } from '../swarm/menu-tail';
import { createWitnessProbe } from '../witness-probe';
import { pasteInstruction } from '../swarm/launcher';
import { joinPath } from '../swarm/scope';
import * as fsx from '../swarm/fs';
import {
  canOpenRound, createTurnEndTracker, foldHeuristicStop, foldHookEvent, heuristicTurnEnd,
  IDLE_READINESS, diffSignature, isFreshDiff, settleElapsed,
  TURN_END_QUIET_MS,
} from './readiness';
import type { ReadinessState, TurnEndTracker } from './readiness';
import {
  changeWord, composeReviewRequest, composeVerdictRelay, firstPartySummary, sanitizeVerdictNote,
  undeliveredVerdictRelay,
} from './request';
import { consumeReadySignals, initPairStore, pairPaths, readVerdict, writeRoundPatch, writeRoundState } from './store-fs';
import type { SpacePair, PairReadySource, PairRound } from './types';
import { PAIR_MAX_FILES, PAIR_MIN_RELAY_GAP_MS, PAIR_MAX_ROUNDS, newPairId } from './types';
import { beginPairActivity, pairActivity } from './interjection-owner';
import { resizePty } from '../pty-resize';
import { writeTerminal } from '../terminal-input';

const TICK_MS = 1000;
const NO_VERDICT_GRACE_MS = 5000;

export interface ArmPairInput {
  workspaceId: string;
  mainSessionId: string;
  reviewerSessionId: string;
  cwd: string;
}

interface PairRuntime {
  readiness: ReadinessState;
  prevDiffSignature: string | null;
  pendingSummary: string;
  relayInFlight: boolean;
  reviewerStoppedAt: number | null;
  pendingMainRelay: { n: number; text: string } | null;
  restored: boolean;
}

const freshRuntime = (): PairRuntime => ({
  readiness: IDLE_READINESS,
  prevDiffSignature: null,
  pendingSummary: '',
  relayInFlight: false,
  reviewerStoppedAt: null,
  pendingMainRelay: null,
  restored: false,
});

class PairController {
  private started = false;
  private offHooks: (() => void) | null = null;
  private offData: (() => void) | null = null;
  private offExit: (() => void) | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private runtime = new Map<string, PairRuntime>();
  private trackers = new Map<string, TurnEndTracker>();
  private quietTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastRelayAt = new Map<string, number>();
  private menuTails = createMenuTailKeeper();
  private witnessProbe = createWitnessProbe({
    witnessed: (sessionId) => this.menuTails.witnessed(sessionId),
    size: (sessionId) => {
      const t = terminalInstances.get(sessionId);
      return t ? { cols: t.cols, rows: t.rows } : null;
    },
    resize: (sessionId, cols, rows) => {
      resizePty(sessionId, cols, rows, true);
    },
  });
  private claudeHooksActive = false;
  private offWorkspace: (() => void) | null = null;

  start(): () => void {
    if (this.started) return () => {};
    this.started = true;
    void window.spalestudio.claudeHooksState?.().then((st) => {
      this.claudeHooksActive = !!st?.installed && !!st?.listening;
    });
    usePairStore.getState().loadWorkspace(useEnhancedWorkspaceStore.getState().currentWorkspaceId ?? 'default');
    this.offWorkspace = useEnhancedWorkspaceStore.subscribe((s) => {
      usePairStore.getState().loadWorkspace(s.currentWorkspaceId ?? 'default');
    });
    this.offHooks = window.spalestudio.onClaudeHookEvent?.(({ agentId, event }) => this.onHookEvent(agentId, event)) ?? null;
    this.offData = window.spalestudio.onTerminalData((id, data) => this.onTerminalData(id, data));
    this.offExit = window.spalestudio.onTerminalExit((id) => this.onTerminalExit(id));
    this.ticker = setInterval(() => void this.tick(), TICK_MS);
    return () => this.stop();
  }

  stop(): void {
    this.started = false;
    this.offWorkspace?.(); this.offWorkspace = null;
    this.offHooks?.(); this.offHooks = null;
    this.offData?.(); this.offData = null;
    this.offExit?.(); this.offExit = null;
    if (this.ticker) { clearInterval(this.ticker); this.ticker = null; }
    for (const t of this.quietTimers.values()) clearTimeout(t);
    this.quietTimers.clear();
    this.trackers.clear();
    this.menuTails.prune(new Set());
    this.runtime.clear();
  }


  async armPair(input: ArmPairInput): Promise<{ ok: boolean; error?: string }> {
    return pairActivity(input.workspaceId, () => this.armPairInner(input), { ok: false, error: 'A reviewed Pair interjection is being delivered.' });
  }
  private async armPairInner(input: ArmPairInput): Promise<{ ok: boolean; error?: string }> {
    if (!useTrustStore.getState().isInsideTrusted(input.cwd)) {
      return { ok: false, error: 'This folder is not trusted; a review round will not open here.' };
    }
    if (input.mainSessionId === input.reviewerSessionId) {
      return { ok: false, error: 'The main agent and the reviewer must be different terminals.' };
    }
    const id = newPairId();
    try {
      await initPairStore(input.cwd, id);
    } catch (e) {
      return { ok: false, error: `Could not lay down the pair folder: ${(e as Error)?.message ?? e}` };
    }
    let baseOid: string | null = null;
    try {
      const review = await window.spalestudio.gitReviewDiffs(input.cwd, { includeUntracked: true });
      baseOid = review?.head ?? null;
    } catch { }
    usePairStore.getState().setPair({
      id,
      workspaceId: input.workspaceId,
      mainSessionId: input.mainSessionId,
      reviewerSessionId: input.reviewerSessionId,
      cwd: input.cwd,
      baseOid,
      status: 'working',
      round: 0,
      maxRounds: PAIR_MAX_ROUNDS,
      rounds: [],
    });
    this.runtime.set(input.workspaceId, freshRuntime());
    return { ok: true };
  }

  disarmPair(workspaceId: string): void {
    usePairStore.getState().clearPair(workspaceId);
    this.runtime.delete(workspaceId);
  }

  pause(workspaceId: string): void {
    const pair = this.pair(workspaceId);
    if (pair && pair.status !== 'approved' && pair.status !== 'capped') {
      usePairStore.getState().patchPair(workspaceId, { status: 'paused' });
    }
  }

  resume(workspaceId: string): void {
    const pair = this.pair(workspaceId);
    if (pair?.status === 'paused') usePairStore.getState().patchPair(workspaceId, { status: 'working' });
  }

  async rearm(workspaceId: string): Promise<void> {
    return pairActivity(workspaceId, () => this.rearmInner(workspaceId), undefined);
  }
  private async rearmInner(workspaceId: string): Promise<void> {
    const pair = this.pair(workspaceId);
    if (!pair) return;
    let baseOid = pair.baseOid;
    try {
      const review = await window.spalestudio.gitReviewDiffs(pair.cwd, { includeUntracked: true });
      baseOid = review?.head ?? baseOid;
    } catch { }
    usePairStore.getState().setPair({ ...pair, status: 'working', round: 0, rounds: [], baseOid });
    this.runtime.set(workspaceId, freshRuntime());
  }

  async requestReviewNow(workspaceId: string): Promise<void> {
    return pairActivity(workspaceId, () => this.requestReviewNowInner(workspaceId), undefined);
  }
  private async requestReviewNowInner(workspaceId: string): Promise<void> {
    const pair = this.pair(workspaceId);
    if (!pair) return;
    if (pair.status === 'paused' || pair.status === 'capped' || pair.status === 'approved') return;
    await this.fireRound(pair, 'script', '', { requireFresh: false });
  }


  private onHookEvent(stampedId: string, event: Record<string, unknown>): void {
    const sessionId = stampedId.split('.')[0];
    const name = String(event?.hook_event_name ?? '');
    if (isTurnBoundary(name)) this.menuTails.retire(sessionId);
    for (const [workspaceId, pair] of this.armedPairs()) {
      const rt = this.runtimeFor(workspaceId);
      if (pair.mainSessionId === sessionId) {
        if (name === 'Stop') {
          rt.pendingSummary = firstPartySummary(event?.summary ?? event?.last_message);
        }
        rt.readiness = foldHookEvent(rt.readiness, name, Date.now());
        if (rt.readiness.stoppedAt === null) this.fallBackToWorking(workspaceId);
        this.trackers.get(sessionId)?.reset();
      } else if (pair.reviewerSessionId === sessionId) {
        if (name === 'Stop' && pair.status === 'reviewing') rt.reviewerStoppedAt = Date.now();
        else if (name === 'UserPromptSubmit' || name === 'SessionStart') rt.reviewerStoppedAt = null;
        this.trackers.get(sessionId)?.reset();
      }
    }
  }

  private onTerminalData(sessionId: string, data: string): void {
    const entry = this.memberPairOf(sessionId);
    if (!entry) return;
    const [workspaceId, pair, role] = entry;
    this.menuTails.feed(sessionId, data);
    if (role === 'main' && pair.status !== 'working' && pair.status !== 'changes-requested') return;
    if (role === 'reviewer' && pair.status !== 'reviewing') return;
    let tracker = this.trackers.get(sessionId);
    if (!tracker) { tracker = createTurnEndTracker(); this.trackers.set(sessionId, tracker); }
    if (!tracker.feed(data)) return;
    const prev = this.quietTimers.get(sessionId);
    if (prev) clearTimeout(prev);
    this.quietTimers.set(sessionId, setTimeout(() => {
      this.quietTimers.delete(sessionId);
      const cliId = useTerminalStore.getState().sessions.find((s) => s.id === sessionId)?.cliId;
      const sample = tracker!.sample(cliId, this.claudeHooksActive);
      if (!heuristicTurnEnd(sample)) return;
      tracker!.reset();
      this.menuTails.retire(sessionId);
      const rt = this.runtimeFor(workspaceId);
      if (role === 'main') {
        rt.readiness = foldHeuristicStop(rt.readiness, Date.now());
      } else if (rt.reviewerStoppedAt === null && this.pair(workspaceId)?.status === 'reviewing') {
        rt.reviewerStoppedAt = Date.now();
      }
    }, TURN_END_QUIET_MS));
  }

  private onTerminalExit(sessionId: string): void {
    const t = this.quietTimers.get(sessionId);
    if (t) { clearTimeout(t); this.quietTimers.delete(sessionId); }
    this.trackers.delete(sessionId);
    this.menuTails.retire(sessionId);
    for (const [workspaceId, pair] of this.armedPairs()) {
      if (pair.mainSessionId !== sessionId && pair.reviewerSessionId !== sessionId) continue;
      if (pair.status === 'approved' || pair.status === 'capped') continue;
      usePairStore.getState().patchPair(workspaceId, { status: 'paused' });
      this.runtimeFor(workspaceId).readiness = IDLE_READINESS;
    }
  }


  private async tick(): Promise<void> {
    for (const [workspaceId, pair] of this.armedPairs()) {
      try {
        await pairActivity(workspaceId, () => this.tickPair(workspaceId, pair), undefined);
      } catch (e) {
        console.warn('[pair] tick failed for', workspaceId, e);
      }
    }
  }

  private async tickPair(workspaceId: string, pair: SpacePair): Promise<void> {
    const rt = this.runtimeFor(workspaceId);
    if (!rt.restored) {
      rt.restored = true;
      rt.pendingMainRelay = undeliveredVerdictRelay(pair);
    }
    if (rt.pendingMainRelay !== null && pair.status !== 'paused') {
      const lastAt = this.lastRelayAt.get(pair.mainSessionId) ?? 0;
      if (Date.now() - lastAt >= PAIR_MIN_RELAY_GAP_MS) {
        const pending = rt.pendingMainRelay;
        const via = await this.deliver(pair.mainSessionId, pending.text);
        if (via !== null) {
          usePairStore.getState().patchRound(workspaceId, pending.n, { relayedAt: Date.now() });
          rt.pendingMainRelay = null;
        }
      }
    }
    if (pair.status === 'working' || pair.status === 'changes-requested' || pair.status === 'awaiting-review') {
      if (pair.status === 'awaiting-review' && rt.readiness.stoppedAt === null) {
        rt.readiness = { stoppedAt: Date.now(), source: 'hook' };
      }
      const signals = await consumeReadySignals(pair.cwd, pair.id).catch(() => []);
      if (signals.length > 0) {
        const last = signals[signals.length - 1];
        await this.fireRound(pair, 'script', firstPartySummary(last.summary), { requireFresh: true });
        return;
      }
      if (settleElapsed(rt.readiness, Date.now())) {
        const source = rt.readiness.source ?? 'hook';
        await this.fireRound(pair, source, rt.pendingSummary, { requireFresh: true });
      }
    } else if (pair.status === 'reviewing') {
      await this.pollVerdict(workspaceId, pair, rt);
    }
  }

  private async pollVerdict(workspaceId: string, pair: SpacePair, rt: PairRuntime): Promise<void> {
    const n = pair.round;
    if (n < 1) return;
    const verdict = await readVerdict(pair.cwd, pair.id, n).catch(() => null);
    if (verdict) {
      rt.reviewerStoppedAt = null;
      await this.onVerdict(workspaceId, pair, n, verdict.verdict, verdict.note);
      return;
    }
    if (rt.reviewerStoppedAt !== null && Date.now() - rt.reviewerStoppedAt >= NO_VERDICT_GRACE_MS) {
      rt.reviewerStoppedAt = null;
      const round = pair.rounds.find((r) => r.n === n);
      if (round && !round.noVerdict) usePairStore.getState().patchRound(workspaceId, n, { noVerdict: true });
    }
  }

  async recordVerdict(workspaceId: string, verdict: 'approve' | 'changes', note: string): Promise<void> {
    return pairActivity(workspaceId, () => this.recordVerdictInner(workspaceId, verdict, note), undefined);
  }
  private async recordVerdictInner(workspaceId: string, verdict: 'approve' | 'changes', note: string): Promise<void> {
    const pair = this.pair(workspaceId);
    if (!pair || pair.status !== 'reviewing' || pair.round < 1) return;
    await this.onVerdict(workspaceId, pair, pair.round, verdict, note);
  }


  private async fireRound(
    stale: SpacePair,
    source: PairReadySource,
    summary: string,
    opts: { requireFresh: boolean },
  ): Promise<void> {
    const workspaceId = stale.workspaceId;
    const pair = this.pair(workspaceId);
    if (!pair || (pair.status !== 'working' && pair.status !== 'changes-requested' && pair.status !== 'awaiting-review')) return;
    const rt = this.runtimeFor(workspaceId);
    if (rt.relayInFlight) return;
    if (!useTrustStore.getState().isInsideTrusted(pair.cwd)) return;

    if (!canOpenRound(pair.round, pair.maxRounds)) {
      rt.readiness = IDLE_READINESS;
      usePairStore.getState().patchPair(workspaceId, { status: 'capped' });
      return;
    }

    const mainPid = this.pidOf(pair.mainSessionId);
    if ((await fsx.processHasChildren(mainPid)) === false) {
      rt.readiness = IDLE_READINESS;
      this.fallBackToWorking(workspaceId);
      return;
    }

    const lastAt = this.lastRelayAt.get(pair.reviewerSessionId) ?? 0;
    if (Date.now() - lastAt < PAIR_MIN_RELAY_GAP_MS) {
      this.holdAwaitingReview(workspaceId, pair);
      return;
    }

    let review;
    try {
      review = await window.spalestudio.gitReviewDiffs(pair.cwd, { includeUntracked: true });
    } catch (e) {
      console.warn('[pair] gitReviewDiffs failed; no round opened:', e);
      rt.readiness = IDLE_READINESS;
      this.fallBackToWorking(workspaceId);
      return;
    }
    if (!review || review.error) { rt.readiness = IDLE_READINESS; this.fallBackToWorking(workspaceId); return; }
    const signature = diffSignature(review.files);
    if (opts.requireFresh && !isFreshDiff(signature, rt.prevDiffSignature)) {
      rt.readiness = IDLE_READINESS;
      this.fallBackToWorking(workspaceId);
      return;
    }
    if (review.files.length === 0) { rt.readiness = IDLE_READINESS; this.fallBackToWorking(workspaceId); return; }

    rt.relayInFlight = true;
    try {
      const n = pair.round + 1;
      await writeRoundState(pair.cwd, pair.id, n);
      const diffText = review.sections.map((s) => s.diff).filter(Boolean).join('\n');
      const patch = await writeRoundPatch(pair.cwd, pair.id, n, diffText, review.truncated);
      const files = review.files.map((f) => ({ path: f.path, changeType: f.changeType }));
      const composed = composeReviewRequest({
        round: n,
        maxRounds: pair.maxRounds,
        files,
        patchPath: patch?.path ?? null,
        patchTruncated: patch?.truncated ?? false,
        reviewScriptPath: joinPath(pairPaths(pair.cwd, pair.id).bin, 'sp-review.cjs'),
        summary,
      });

      const via = await this.deliver(pair.reviewerSessionId, composed.text);
      if (via === null) {
        rt.readiness = { stoppedAt: Date.now(), source: source === 'heuristic' ? 'heuristic' : 'hook' };
        this.holdAwaitingReview(workspaceId, this.pair(workspaceId) ?? pair);
        return;
      }
      const round: PairRound = {
        n,
        openedAt: Date.now(),
        readyAt: Date.now(),
        readySource: source,
        sentAt: Date.now(),
        deliveredVia: via,
        files: files.slice(0, PAIR_MAX_FILES).map((f) => f.path),
        changeWords: files.slice(0, PAIR_MAX_FILES).map((f) => changeWord(f.changeType)),
        fileCount: files.length,
        patchPath: patch?.path ?? null,
        patchTruncated: patch?.truncated,
        summary: summary || undefined,
        relayedAt: null,
      };
      usePairStore.getState().upsertRound(workspaceId, round);
      usePairStore.getState().patchPair(workspaceId, { status: 'reviewing' });
      rt.prevDiffSignature = signature;
      rt.pendingSummary = '';
      rt.readiness = IDLE_READINESS;
      rt.reviewerStoppedAt = null;
    } finally {
      rt.relayInFlight = false;
    }
  }

  private holdAwaitingReview(workspaceId: string, pair: SpacePair): void {
    if (pair.status === 'working' || pair.status === 'changes-requested') {
      usePairStore.getState().patchPair(workspaceId, { status: 'awaiting-review' });
    }
  }

  private fallBackToWorking(workspaceId: string): void {
    if (this.pair(workspaceId)?.status === 'awaiting-review') {
      usePairStore.getState().patchPair(workspaceId, { status: 'working' });
    }
  }


  private async onVerdict(
    workspaceId: string,
    pair: SpacePair,
    n: number,
    verdict: 'approve' | 'changes',
    rawNote: string,
  ): Promise<void> {
    const fresh = this.pair(workspaceId);
    const round = fresh?.rounds.find((r) => r.n === n);
    if (!fresh || round?.verdict) return;
    const note = sanitizeVerdictNote(rawNote);
    usePairStore.getState().patchRound(workspaceId, n, {
      verdict, verdictNote: note || undefined, verdictAt: Date.now(), noVerdict: undefined,
    });

    const relay = composeVerdictRelay({ verdict, note, round: n, maxRounds: pair.maxRounds });
    const rt = this.runtimeFor(workspaceId);

    if (verdict === 'approve') {
      usePairStore.getState().patchPair(workspaceId, { status: 'approved' });
      await this.relayToMainWhenClear(workspaceId, pair, n, relay);
      return;
    }
    if (n >= pair.maxRounds) {
      usePairStore.getState().patchPair(workspaceId, { status: 'capped' });
      await this.relayToMainWhenClear(workspaceId, pair, n, relay);
      return;
    }
    usePairStore.getState().patchPair(workspaceId, { status: 'changes-requested' });
    rt.readiness = IDLE_READINESS;
    rt.prevDiffSignature = null;
    this.trackers.get(pair.mainSessionId)?.reset();
    await this.relayToMainWhenClear(workspaceId, pair, n, relay);
  }

  private async relayToMainWhenClear(workspaceId: string, pair: SpacePair, n: number, text: string): Promise<void> {
    const rt = this.runtimeFor(workspaceId);
    const lastAt = this.lastRelayAt.get(pair.mainSessionId) ?? 0;
    if (Date.now() - lastAt >= PAIR_MIN_RELAY_GAP_MS) {
      const via = await this.deliver(pair.mainSessionId, text);
      if (via !== null) {
        usePairStore.getState().patchRound(workspaceId, n, { relayedAt: Date.now() });
        rt.pendingMainRelay = null;
        return;
      }
    }
    rt.pendingMainRelay = { n, text };
  }


  private async deliver(sessionId: string, text: string): Promise<'bus' | 'paste' | null> {
    if ((await this.witnessProbe.probe(sessionId)) === 'silent') return null;
    if (awaitingPermissionMenu(sessionId, this.menuTails.tail(sessionId))) return null;
    if ((await fsx.processHasChildren(this.pidOf(sessionId))) === false) return null;
    try {
      const r = await window.spalestudio.agentBusSend?.(sessionId, text, true);
      if (r?.ok) {
        const workspace = this.memberPairOf(sessionId)?.[0];
        const releaseDeferred = workspace ? beginPairActivity(workspace) : null;
        setTimeout(() => {
          try {
            if (awaitingPermissionMenu(sessionId, this.menuTails.tail(sessionId))) return;
            try { writeTerminal(sessionId, '\r'); } catch { }
          } finally { releaseDeferred?.(); }
        }, 150);
        this.lastRelayAt.set(sessionId, Date.now());
        return 'bus';
      }
      if (r && !r.ok) console.warn('[pair] agent bus refused the relay:', r.error);
    } catch (e) {
      console.warn('[pair] agent bus unavailable:', e);
    }
    const wrote = await pasteInstruction(sessionId, this.pidOf(sessionId), text);
    if (wrote === 'written') {
      this.lastRelayAt.set(sessionId, Date.now());
      return 'paste';
    }
    return null;
  }


  private pair(workspaceId: string): SpacePair | null {
    return usePairStore.getState().loadWorkspace(workspaceId);
  }

  private *armedPairs(): Generator<[string, SpacePair]> {
    const { pairs } = usePairStore.getState();
    for (const [workspaceId, pair] of Object.entries(pairs)) {
      if (pair && pair.status !== 'idle') yield [workspaceId, pair];
    }
  }

  private memberPairOf(sessionId: string): [string, SpacePair, 'main' | 'reviewer'] | null {
    for (const [workspaceId, pair] of this.armedPairs()) {
      if (pair.mainSessionId === sessionId) return [workspaceId, pair, 'main'];
      if (pair.reviewerSessionId === sessionId) return [workspaceId, pair, 'reviewer'];
    }
    return null;
  }

  private runtimeFor(workspaceId: string): PairRuntime {
    let rt = this.runtime.get(workspaceId);
    if (!rt) {
      rt = freshRuntime();
      this.runtime.set(workspaceId, rt);
    }
    return rt;
  }

  private pidOf(sessionId: string): number | undefined {
    return useTerminalStore.getState().sessions.find((s) => s.id === sessionId)?.pid;
  }
}

export const pairController = new PairController();

export function startPairController(): () => void {
  return pairController.start();
}
