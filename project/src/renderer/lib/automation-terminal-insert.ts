import type { AutomationContext } from './automation-extended';
import {holdTerminalInsertOwner,requireTerminalInsertOwner} from './automation-terminal-insert-owner';
type Plan = { planId: string; operation: string; target: {terminalId: string; archiveId: string; cwd: string}; [key: string]: unknown };
export interface TerminalInsertPorts {
  active(): Promise<void>;
  call(method: string, ...args: unknown[]): Promise<any>;
  screen(plan: Plan): {archiveId: string; seq: number};
  hold(plan: Plan): () => void;
}
const plans = new Map<string, {session: string; plan: Plan; at: number}>();
function checked(value: any) { if (!value || value.error || value.ok === false) throw Error(value?.error ?? 'Selected paste was refused.'); return value; }
export async function runTerminalInsert(ports: TerminalInsertPorts, job: AutomationContext['job']): Promise<unknown> {
  const { operation, input, sessionId, requestId } = job;
  for (const [id, value] of plans) if (Date.now() - value.at > 120000) plans.delete(id);
  await ports.active();
  if (operation === 'browser_captures') return checked(await ports.call('automationNativeExecute', sessionId, requestId));
  if (operation === 'browser_capture_insert_plan' || operation === 'skill_paste_plan') {
    const plan = checked(await ports.call('automationTerminalInsertPlan', sessionId, requestId)) as Plan;
    if (typeof plan.planId !== 'string' || !plan.target?.terminalId || !plan.target.archiveId) throw Error('Native paste target is unavailable.');
    ports.screen(plan);
    if (plans.size >= 32) plans.delete(plans.keys().next().value!);
    plans.set(plan.planId, {session: sessionId, plan: structuredClone(plan), at: Date.now()});
    return plan;
  }
  if (operation !== 'browser_capture_insert' && operation !== 'skill_paste') throw Error('Unsupported selected paste action.');
  if (Object.keys(input).length !== 1 || typeof input.planId !== 'string') throw Error('Paste accepts only the reviewed planId.');
  const cached = plans.get(input.planId);
  if (!cached || cached.session !== sessionId || cached.plan.operation !== operation) throw Error('Read a current paste plan in this renderer and access session first.');
  const release = ports.hold(cached.plan);
  let lease: string | undefined;
  try {
    await ports.active();
    const screen = ports.screen(cached.plan);
    const bound = checked(await ports.call('automationTerminalInsertBind', sessionId, requestId, screen));
    lease = bound.leaseId;
    if (typeof lease !== 'string') throw Error('Native paste ownership is unavailable.');
    plans.delete(input.planId);
    const outcome=await ports.call('automationNativeExecute', sessionId, requestId);
    if(outcome&&['flushed','refused','uncertain'].includes(outcome.status)&&outcome.submitted===false)return outcome;
    return checked(outcome);
  } finally {
    try { if (lease) await ports.call('automationTerminalInsertRelease', sessionId, requestId, lease); }
    finally { release(); }
  }
}
export async function executeTerminalInsert(context: AutomationContext): Promise<unknown> {
  const [{useTerminalStore,terminalInstances},{withinRoot},{appliedTerminalPosition,recentOutput,terminalArchiveId},
    {awaitingPermissionMenu},{stripAnsi},{terminalComposerHasDraft}] = await Promise.all([
    import('../stores/terminal-store'),import('./automation-contract'),import('./terminal-io'),
    import('./agent-gate'),import('../../shared/agent-clis'),import('./agent-session-input'),
  ]);
  const target = (plan: Plan) => {
    const id=plan.target.terminalId,session=useTerminalStore.getState().sessions.find(row=>row.id===id),terminal=terminalInstances.get(id);
    if (!session?.cliId || !session.cwd || !withinRoot(session.cwd,context.job.rootPath) || !terminal?.element?.isConnected) throw Error('Open the reviewed agent terminal in the main app; shell and unmounted targets cannot receive this action.');
    if (session.cwd!==plan.target.cwd && !withinRoot(session.cwd,plan.target.cwd)) throw Error('The target working folder changed.');
    return terminal;
  };
  return runTerminalInsert({active:context.active,call:context.call,
    screen: plan => {
      const terminal=target(plan),id=plan.target.terminalId,position=appliedTerminalPosition(id),archiveId=terminalArchiveId(id);
      requireTerminalInsertOwner(id);
      if (!position || !archiveId || archiveId!==plan.target.archiveId || position.archiveId!==archiveId) throw Error('Wait for the exact current agent archive to finish parsing.');
      const buffer=terminal.buffer.active,lines:string[]=[];
      for(let line=Math.max(0,buffer.length-terminal.rows);line<buffer.length;line++)lines.push(buffer.getLine(line)?.translateToString(true)??'');
      if(awaitingPermissionMenu(id,`${stripAnsi(recentOutput(id))}\n${lines.join('\n')}`))throw Error('The agent is waiting for a permission decision. Review it in the app first.');
      if(terminalComposerHasDraft(terminal))throw Error('The target has an unsent composer draft. Preserve or clear it explicitly before inserting a Skill or capture path.');
      return {archiveId,seq:position.seq};
    },
    hold: plan => {
      target(plan);
      return holdTerminalInsertOwner(plan.target.terminalId);
    },
  },context.job);
}
