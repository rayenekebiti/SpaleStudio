import type { AutomationContext } from './automation-extended';

export type PairInterjectionSnapshot = { id: string; workspaceId: string; cwd: string; mainSessionId: string; reviewerSessionId: string; round: number; status: string; ownerRevision: string };
export interface PairInterjectionPorts {
  snapshot(workspace: string): PairInterjectionSnapshot;
  hold(workspace: string): () => void;
  screen(pair: PairInterjectionSnapshot, target: string): Record<string, { archiveId: string; seq: number }>;
  active(): Promise<void>;
  call(method: string, ...args: unknown[]): Promise<any>;
}
const plans = new Map<string, { snapshot: PairInterjectionSnapshot; session: string; at: number }>();
const epoch = crypto.randomUUID(); let version = 0, observing = false;
const same = (a: PairInterjectionSnapshot, b: PairInterjectionSnapshot) => JSON.stringify(a) === JSON.stringify(b);
function checked(value: any) { if (!value || value.error || value.ok === false) throw Error(value?.error ?? 'Pair interjection was refused.'); return value; }

export async function runPairInterjection(ports: PairInterjectionPorts, job: AutomationContext['job']): Promise<unknown> {
  const { operation, input, sessionId, requestId } = job;
  for (const [key, value] of plans) if (Date.now() - value.at > 120000) plans.delete(key);
  if (operation === 'pair_interjection_plan') {
    const snapshot = ports.snapshot(input.workspaceId);
    await ports.active();
    if (!same(snapshot, ports.snapshot(input.workspaceId))) throw Error('The Pair changed while checking its scope.');
    const result = checked(await ports.call('automationPairInterjectionPlan', sessionId, requestId, snapshot));
    if (!same(snapshot, ports.snapshot(input.workspaceId))) throw Error('The Pair changed while preparing its native witness.');
    if (typeof result.planId !== 'string') throw Error('Native Pair plan is unavailable.');
    if (plans.size >= 32) plans.delete(plans.keys().next().value!);
    plans.set(result.planId, { snapshot, session: sessionId, at: Date.now() });
    return result;
  }
  if (operation !== 'pair_interject') throw Error('Unsupported Pair operation.');
  const plan = plans.get(input.planId);
  if (!plan || plan.session !== sessionId) throw Error('Read pair_interjection_plan in this renderer and access session first.');
  if (!same(plan.snapshot, ports.snapshot(plan.snapshot.workspaceId))) throw Error('The Pair round or membership changed; read a new interjection plan.');
  const release = ports.hold(plan.snapshot.workspaceId);
  let lease: string | undefined;
  try {
    await ports.active();
    if (!same(plan.snapshot, ports.snapshot(plan.snapshot.workspaceId))) throw Error('The reviewed Pair changed before delivery.');
    const screens = ports.screen(plan.snapshot, input.target);
    const bound = checked(await ports.call('automationPairInterjectionBind', sessionId, requestId, plan.snapshot, screens));
    lease = bound.leaseId;
    if (typeof lease !== 'string') throw Error('Native Pair ownership lease is unavailable.');
    const result = await ports.call('automationNativeExecute', sessionId, requestId);
    plans.delete(input.planId);
    return checked(result);
  } finally {
    try { if (lease) await ports.call('automationPairInterjectionRelease', sessionId, requestId, lease); }
    finally { release(); }
  }
}

export async function executePairInterjection(context: AutomationContext): Promise<unknown> {
  const { job, call, active } = context;
  const [{usePairStore},{useTerminalStore,terminalInstances},{withinRoot},{holdPairInterjection},
    {appliedTerminalPosition,recentOutput,terminalArchiveId},{awaitingPermissionMenu},{stripAnsi}]=await Promise.all([
      import('../stores/pair-store'),import('../stores/terminal-store'),import('./automation-contract'),import('./pair/interjection-owner'),
      import('./terminal-io'),import('./agent-gate'),import('../../shared/agent-clis'),
    ]);
  if (!observing) { observing = true; usePairStore.subscribe(() => version++); }
  return runPairInterjection({ active, call, hold: holdPairInterjection,
    snapshot: workspace => {
      const pair = usePairStore.getState().loadWorkspace(workspace);
      if (!pair || !withinRoot(pair.cwd, job.rootPath)) throw Error('This Pair is unavailable or outside the approved project.');
      for (const id of [pair.mainSessionId, pair.reviewerSessionId]) {
        const session = useTerminalStore.getState().sessions.find(row => row.id === id);
        if (!session?.cwd || !withinRoot(session.cwd, job.rootPath)) throw Error('Both original Pair agents must be inside the approved project.');
      }
      return { id: pair.id, workspaceId: pair.workspaceId, cwd: pair.cwd, mainSessionId: pair.mainSessionId, reviewerSessionId: pair.reviewerSessionId, round: pair.round, status: pair.status, ownerRevision: `${epoch}:${version}` };
    },
    screen: (pair, target) => {
      const ids = target === 'both' ? [pair.reviewerSessionId, pair.mainSessionId] : [target === 'main' ? pair.mainSessionId : pair.reviewerSessionId];
      const result: Record<string, { archiveId: string; seq: number }> = {};
      for (const id of ids) {
        const terminal = terminalInstances.get(id), position = appliedTerminalPosition(id), archiveId = terminalArchiveId(id);
        if (!terminal || !position || !archiveId || position.archiveId !== archiveId) throw Error('Open the target Pair terminal in the main app and wait for its current output before interjecting.');
        const buffer = terminal.buffer.active;
        const lines: string[] = [];
        for (let line = Math.max(0, buffer.length - terminal.rows); line < buffer.length; line++) lines.push(buffer.getLine(line)?.translateToString(true) ?? '');
        if (awaitingPermissionMenu(id, `${stripAnsi(recentOutput(id))}\n${lines.join('\n')}`)) throw Error('The Pair target is waiting for a permission decision. Review it in the app first.');
        result[id] = { archiveId, seq: position.seq };
      }
      return result;
    },
  }, job);
}
