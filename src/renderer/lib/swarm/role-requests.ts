import type {
  NativeWorkflowClaim, TrustedWorkflowContext, WorkflowActor, WorkflowAuthorityBridge,
  WorkflowCapabilities, WorkflowChangePlanV1, WorkflowCommitResult, WorkflowPublication,
  WorkflowRequest, WorkflowResult,
} from '../../../shared/types';
import { useSwarmStore } from '../../stores/swarm-store';
import { useTerminalStore } from '../../stores/terminal-store';
import type { SwarmRecord } from './types';

type Checked<T> = { ok: true; value: T } | { ok: false; code: string };
export interface WorkflowAuthorityPorts {
  workflowContext: (swarm: SwarmRecord) => Checked<TrustedWorkflowContext>;
  validateWorkflowPlan: (swarm: SwarmRecord, plan: WorkflowChangePlanV1) => Checked<WorkflowChangePlanV1>;
  commitAuthorizedWorkflowChange: (claim: NativeWorkflowClaim) => Promise<WorkflowCommitResult>;
  reconcileWorkflowContext: (workspaceId: string, scopeId: string, swarmCreatedAt: number) => Promise<{ ok: boolean; code?: string }>;
  reconcileWorkflowRequest: (requestId: string) => Promise<WorkflowResult>;
}
interface World {
  hydrated: boolean;
  swarms: Record<string, SwarmRecord>;
  sessions: ReadonlyArray<{ id: string; archiveId?: string | null }>;
}
export interface WorkflowAuthorityDependencies {
  bridge: () => WorkflowAuthorityBridge;
  ports: () => WorkflowAuthorityPorts | undefined;
  world: () => World;
  subscribe: (changed: () => void) => () => void;
  now?: () => number;
  timeoutMs?: number;
}
const disabled = (): WorkflowCapabilities => ({ schema: 1, roles: false, taskOwnerBundles: false });
const roles = new Set(['coordinator', 'builder', 'scout', 'reviewer', 'verifier', 'custom']);
const states = new Set(['pending', 'authorized', 'denied', 'revoked', 'expired', 'applying', 'applied', 'applied_sync_pending', 'failed']);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\u0000-\u001f\u007f]/.test(v);
const revision = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 4 * 1024 * 1024;
const nullableId = (v: unknown) => v === null || id(v);
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).length === allowed.length && Object.keys(v).every(k => allowed.includes(k));
const code = (v: unknown, fallback: string) => typeof v === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(v) ? v : fallback;
function failure(requestId: string, reason: string, state: 'unavailable' | 'stale' | 'failed' = 'unavailable'): WorkflowResult {
  return { ok: false, state, requestId, code: reason };
}
function plan(value: unknown): WorkflowChangePlanV1 | null {
  if (!object(value) || !keys(value, ['schema', 'workspaceId', 'scopeId', 'rosterRevision', 'taskRevision', 'roles', 'taskOwners', 'coordinator'])
    || value.schema !== 1 || !id(value.workspaceId) || !id(value.scopeId) || !revision(value.rosterRevision) || !revision(value.taskRevision)
    || !Array.isArray(value.roles) || !Array.isArray(value.taskOwners) || value.roles.length > 128 || value.taskOwners.length > 1024
    || !value.roles.length && !value.taskOwners.length || !object(value.coordinator)
    || !keys(value.coordinator, ['expectedAgentId', 'newAgentId']) || !nullableId(value.coordinator.expectedAgentId) || !nullableId(value.coordinator.newAgentId)) return null;
  let previous = '';
  for (const row of value.roles) {
    if (!object(row) || !keys(row, ['agentId', 'expectedRole', 'newRole']) || !id(row.agentId) || row.agentId <= previous
      || typeof row.expectedRole !== 'string' || typeof row.newRole !== 'string'
      || !roles.has(row.expectedRole) || !roles.has(row.newRole) || row.expectedRole === row.newRole) return null;
    previous = row.agentId;
  }
  previous = '';
  for (const row of value.taskOwners) {
    if (!object(row) || !keys(row, ['taskId', 'expectedOwnerAgentId', 'newOwnerAgentId']) || !id(row.taskId) || row.taskId <= previous
      || !nullableId(row.expectedOwnerAgentId) || !nullableId(row.newOwnerAgentId) || row.expectedOwnerAgentId === row.newOwnerAgentId) return null;
    previous = row.taskId;
  }
  return Object.freeze({ schema: 1, workspaceId: value.workspaceId, scopeId: value.scopeId,
    rosterRevision: value.rosterRevision, taskRevision: value.taskRevision,
    roles: Object.freeze(value.roles.map(r => Object.freeze({ agentId: r.agentId, expectedRole: r.expectedRole, newRole: r.newRole }))),
    taskOwners: Object.freeze(value.taskOwners.map(r => Object.freeze({ taskId: r.taskId, expectedOwnerAgentId: r.expectedOwnerAgentId, newOwnerAgentId: r.newOwnerAgentId }))),
    coordinator: Object.freeze({ expectedAgentId: value.coordinator.expectedAgentId, newAgentId: value.coordinator.newAgentId }),
  }) as WorkflowChangePlanV1;
}
function actor(value: unknown): value is WorkflowActor {
  return object(value) && (value.kind === 'operator' ? keys(value, ['kind']) : value.kind === 'agent'
    && keys(value, ['kind', 'agentId', 'sessionId', 'archiveId', 'generation'])
    && [value.agentId, value.sessionId, value.archiveId, value.generation].every(id));
}
function request(value: unknown): WorkflowRequest | null {
  if (!object(value) || value.schema !== 1 || !id(value.requestId) || !actor(value.actor) || !states.has(String(value.state))
    || !Number.isSafeInteger(value.createdAt) || !Number.isSafeInteger(value.expiresAt)
    || Number(value.createdAt) < 0 || Number(value.expiresAt) <= Number(value.createdAt)) return null;
  const safe = plan(value.plan);
  return safe ? { ...value, plan: safe } as unknown as WorkflowRequest : null;
}
function result(value: unknown, requestId: string): WorkflowResult | null {
  if (!object(value) || value.requestId !== requestId) return null;
  if (value.ok === true && (value.state === 'applied' || value.state === 'applied_sync_pending')
    && id(value.commitId) && revision(value.rosterRevision) && revision(value.taskRevision)) {
    return { ok: true, state: value.state, requestId, commitId: value.commitId, rosterRevision: value.rosterRevision,
      taskRevision: value.taskRevision, ...(value.code ? { code: code(value.code, 'projection_sync_pending') } : {}) };
  }
  if (value.ok === false && ['unavailable', 'stale', 'failed', 'pending', 'authorized', 'denied', 'revoked', 'expired', 'applying'].includes(String(value.state))) {
    return { ok: false, state: value.state, requestId, code: code(value.code, 'request_unconfirmed') } as WorkflowResult;
  }
  return null;
}
const samePlan = (a: WorkflowChangePlanV1, b: WorkflowChangePlanV1) => JSON.stringify(a) === JSON.stringify(b);
const actorKey = (a: WorkflowActor) => JSON.stringify(a.kind === 'operator' ? ['operator'] : ['agent', a.agentId, a.sessionId, a.archiveId, a.generation]);
function sameIncarnation(value: WorkflowChangePlanV1, context: TrustedWorkflowContext): boolean {
  try {
    return [[value.rosterRevision, 'roster-v1:'], [value.taskRevision, 'tasks-v1:']].every(([revision, prefix]) => {
      if (!revision.startsWith(prefix)) return false;
      const binding: unknown = JSON.parse(revision.slice(prefix.length));
      return object(binding) && binding.workspaceId === context.workspaceId && binding.scopeId === context.scopeId
        && binding.swarmCreatedAt === context.swarmCreatedAt;
    });
  } catch { return false; }
}

export function createWorkflowAuthorityAdapter(deps: WorkflowAuthorityDependencies) {
  let references = 0, epoch = 0, dirty = false, disposed = false;
  let unsubscribe: (() => void) | undefined;
  let pumping: Promise<void> | undefined;
  const now = deps.now ?? Date.now;
  const ready = new Map<string, { fingerprint: string; publication: WorkflowPublication }>();
  const retiring = new Map<string, WorkflowPublication>();
  const errors = new Map<string, string>();
  const busy = new Set<string>();
  async function bounded<T>(operation: () => Promise<T> | T, reason: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([Promise.resolve().then(operation), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(reason)), deps.timeoutMs ?? 5000);
    })]); } finally { if (timer !== undefined) clearTimeout(timer); }
  }
  async function workflowCapabilities(): Promise<WorkflowCapabilities> {
    if (disposed || !deps.ports()) return disabled();
    try {
      const caps = await bounded(() => deps.bridge().swarmWorkflowCapabilities?.(), 'capability_unavailable');
      return caps?.schema === 1 && typeof caps.roles === 'boolean' && typeof caps.taskOwnerBundles === 'boolean'
        && (!caps.taskOwnerBundles || caps.roles) ? { schema: 1, roles: caps.roles, taskOwnerBundles: caps.taskOwnerBundles } : disabled();
    } catch { return disabled(); }
  }
  function capture(workspaceId: string) {
    const world = deps.world(), ports = deps.ports(), swarm = world.swarms[workspaceId];
    if (!references || !world.hydrated || !ports || !swarm || swarm.historyCold || swarm.historyFallback || swarm.historyError) return null;
    try {
      const checked = ports.workflowContext(swarm);
      if (!checked.ok || checked.value.workspaceId !== workspaceId || checked.value.swarmCreatedAt !== swarm.createdAt) return null;
      const context = structuredClone(checked.value);
      const sessions = context.agents.filter(a => a.sessionId).map(a => [a.sessionId,
        world.sessions.find(s => s.id === a.sessionId)?.archiveId ?? null]).sort((a, b) => String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0);
      const rootPath = swarm.rootPath, projectId = swarm.projectId ?? null;
      const bindingFingerprint = JSON.stringify([context.schema, context.workspaceId, context.scopeId, context.swarmCreatedAt,
        context.agents.map(a => [a.id, a.workspaceId, a.createdAt, a.label, a.sessionId]), sessions, rootPath, projectId]);
      return { context, swarm, ports, rootPath, projectId, bindingFingerprint,
        fingerprint: JSON.stringify([context, sessions, rootPath, projectId]), epoch };
    } catch { return null; }
  }
  function isCurrent(captured: NonNullable<ReturnType<typeof capture>>) {
    return captured.epoch === epoch && capture(captured.context.workspaceId)?.fingerprint === captured.fingerprint;
  }
  function isCurrentBinding(captured: NonNullable<ReturnType<typeof capture>>) {
    return captured.epoch === epoch && capture(captured.context.workspaceId)?.bindingFingerprint === captured.bindingFingerprint;
  }
  function publication(value: unknown, context: TrustedWorkflowContext): value is WorkflowPublication {
    return object(value) && value.schema === 1 && id(value.publicationId) && value.workspaceId === context.workspaceId
      && value.scopeId === context.scopeId && value.swarmCreatedAt === context.swarmCreatedAt
      && value.rosterRevision === context.rosterRevision && value.taskRevision === context.taskRevision;
  }
  function retire(workspaceId: string) {
    const prior = ready.get(workspaceId); ready.delete(workspaceId);
    if (prior) retiring.set(prior.publication.publicationId, prior.publication);
  }
  async function flushRetired() {
    for (const [key, old] of retiring) {
      try {
        const reply = await bounded(() => deps.bridge().swarmWorkflowWithdraw?.(old), 'withdraw_unconfirmed');
        if (reply?.schema !== 1 || reply.ok !== true) throw new Error('withdraw_unconfirmed');
        retiring.delete(key);
      } catch { errors.set(old.workspaceId, 'withdraw_unconfirmed'); }
    }
  }
  function synchronize(): Promise<void> {
    dirty = true;
    if (pumping) return pumping;
    pumping = Promise.resolve().then(async () => {
      do {
        dirty = false;
        const caps = await workflowCapabilities();
        for (const workspaceId of ready.keys()) {
          const current = capture(workspaceId);
          if (!caps.roles || !current || current.fingerprint !== ready.get(workspaceId)?.fingerprint) retire(workspaceId);
        }
        await flushRetired();
        if (!references || !caps.roles) continue;
        for (const workspaceId of Object.keys(deps.world().swarms)) {
          const current = capture(workspaceId);
          if (!current || ready.get(workspaceId)?.fingerprint === current.fingerprint) continue;
          if ([...retiring.values()].some(p => p.workspaceId === workspaceId)) continue;
          try {
            const reconciled = await bounded(() => current.ports.reconcileWorkflowContext(workspaceId, current.context.scopeId, current.context.swarmCreatedAt), 'recovery_unconfirmed');
            if (!reconciled?.ok) throw new Error(code(reconciled?.code, 'recovery_unconfirmed'));
            if (!isCurrent(current)) { dirty = true; continue; }
            const operation = Promise.resolve().then(() => deps.bridge().swarmWorkflowPublish?.({ context: current.context,
              rootPath: current.rootPath, projectId: current.projectId }));
            let accepted = false;
            try {
              const reply = await bounded(() => operation, 'publish_unconfirmed');
              if (!publication(reply, current.context)) throw new Error('publish_unconfirmed');
              if (!isCurrent(current)) throw new Error('context_changed');
              ready.set(workspaceId, { fingerprint: current.fingerprint, publication: structuredClone(reply) });
              errors.delete(workspaceId); accepted = true;
            } finally {
              if (!accepted) void operation.then(reply => {
                if (publication(reply, current.context)) { retiring.set(reply.publicationId, structuredClone(reply)); void synchronize(); }
              }, () => {});
            }
          } catch (error) { errors.set(workspaceId, code(error instanceof Error ? error.message : '', 'publication_unavailable')); }
        }
      } while (dirty);
    }).catch(() => { errors.set('*', 'authority_unavailable'); }).finally(() => { pumping = undefined; });
    return pumping;
  }
  function acquireWorkflowAuthority() {
    if (disposed) return () => {};
    references++;
    if (references === 1) { epoch++; unsubscribe = deps.subscribe(() => { void synchronize(); }); void synchronize(); }
    let released = false;
    return () => {
      if (released || disposed) return; released = true; references--;
      if (!references) { epoch++; unsubscribe?.(); unsubscribe = undefined; for (const key of ready.keys()) retire(key); void synchronize(); }
    };
  }
  async function publishWorkflowContext(snapshot: TrustedWorkflowContext): Promise<void> {
    const current = capture(snapshot.workspaceId);
    if (!current || JSON.stringify(current.context) !== JSON.stringify(snapshot)) throw new Error('context_unavailable');
    await synchronize();
    if (!isCurrent(current) || ready.get(snapshot.workspaceId)?.fingerprint !== current.fingerprint) throw new Error(errors.get(snapshot.workspaceId) ?? 'publication_unavailable');
  }
  async function prepare(value: WorkflowChangePlanV1): Promise<{ plan: WorkflowChangePlanV1; captured: NonNullable<ReturnType<typeof capture>> } | WorkflowResult> {
    const exact = plan(value);
    if (!exact) return failure('', 'invalid_plan', 'failed');
    const caps = await workflowCapabilities();
    if (!caps.roles) return failure('', 'durable_workflow_unavailable');
    if (exact.taskOwners.length && !caps.taskOwnerBundles) return failure('', 'unsupported_bundle');
    const current = capture(exact.workspaceId);
    if (!current) return failure('', 'context_unavailable');
    const checked = current.ports.validateWorkflowPlan(current.swarm, exact);
    const validated = checked.ok ? plan(checked.value) : null;
    if (!checked.ok || !validated || !samePlan(validated, exact)) return failure('', checked.ok ? 'validator_changed_plan' : code(checked.code, 'invalid_plan'), 'stale');
    try { await publishWorkflowContext(current.context); }
    catch { return failure('', isCurrent(current) ? 'publication_unavailable' : 'context_changed', isCurrent(current) ? 'unavailable' : 'stale'); }
    if (!isCurrent(current)) return failure('', 'context_changed', 'stale');
    return { plan: exact, captured: current };
  }
  async function reconcile(requestId: string): Promise<WorkflowResult> {
    try {
      const ports = deps.ports();
      if (!ports) return failure(requestId, 'durable_workflow_unavailable');
      return result(await bounded(() => ports.reconcileWorkflowRequest(requestId), 'reconciliation_unconfirmed'), requestId)
        ?? { ok: false, state: 'applying', requestId, code: 'reconciliation_unconfirmed' };
    } catch { return { ok: false, state: 'applying', requestId, code: 'reconciliation_unconfirmed' }; }
  }
  async function apply(current: WorkflowRequest, expected?: WorkflowChangePlanV1): Promise<WorkflowResult> {
    if (expected && !samePlan(current.plan, expected)) return failure(current.requestId, 'approved_snapshot_mismatch', 'failed');
    if (['applied', 'applied_sync_pending', 'applying'].includes(current.state)) {
      const captured = capture(current.plan.workspaceId);
      if (!captured) return failure(current.requestId, 'context_unavailable');
      if (!sameIncarnation(current.plan, captured.context)) return failure(current.requestId, 'request_incarnation_changed', 'stale');
      const reconciled = await reconcile(current.requestId);
      return (reconciled.ok ? isCurrentBinding(captured) : isCurrent(captured))
        ? reconciled : failure(current.requestId, 'context_changed', 'stale');
    }
    if (current.state !== 'authorized') return { ok: false, state: current.state, requestId: current.requestId, code: code(current.code, 'not_authorized') } as WorkflowResult;
    if (current.expiresAt <= now()) return { ok: false, state: 'expired', requestId: current.requestId, code: 'authorization_expired' };
    const prepared = await prepare(current.plan);
    if ('ok' in prepared) return { ...prepared, requestId: current.requestId };
    if (current.expiresAt <= now()) return { ok: false, state: 'expired', requestId: current.requestId, code: 'authorization_expired' };
    let reply: NativeWorkflowClaim | undefined;
    try { reply = await bounded(() => deps.bridge().swarmWorkflowClaim?.(current.requestId, prepared.plan), 'claim_unconfirmed'); }
    catch { return reconcile(current.requestId); }
    const claimedPlan = plan(reply?.plan);
    if (!reply || reply.schema !== 1 || !id(reply.claimId) || reply.requestId !== current.requestId || !actor(reply.actor)
      || actorKey(reply.actor) !== actorKey(current.actor) || !claimedPlan || !samePlan(claimedPlan, prepared.plan)) return failure(current.requestId, 'invalid_native_claim', 'failed');
    if (!isCurrent(prepared.captured)) return { ok: false, state: 'applying', requestId: current.requestId, code: 'context_changed_after_claim' };
    const claim = Object.freeze({ schema: 1 as const, claimId: reply.claimId, requestId: reply.requestId,
      plan: claimedPlan, actor: Object.freeze(structuredClone(reply.actor)) });
    try {
      const committed = await bounded(() => prepared.captured.ports.commitAuthorizedWorkflowChange(claim), 'commit_unconfirmed');
      return result(committed, current.requestId) ?? reconcile(current.requestId);
    } catch { return reconcile(current.requestId); }
  }
  async function approveWorkflowPlan(finalPlan: WorkflowChangePlanV1, requestId?: string): Promise<WorkflowResult> {
    const exact = plan(finalPlan);
    if (!exact || requestId !== undefined && !id(requestId)) return failure(requestId ?? '', 'invalid_plan', 'failed');
    const key = exact.workspaceId;
    if (busy.has(key)) return { ok: false, state: 'applying', requestId: requestId ?? '', code: 'operation_in_progress' };
    busy.add(key);
    try {
      let expectedActor: WorkflowActor = { kind: 'operator' };
      if (requestId) {
        const prior = request(await bounded(() => deps.bridge().swarmWorkflowRead?.(requestId), 'request_unavailable'));
        if (!prior || prior.requestId !== requestId || prior.plan.workspaceId !== exact.workspaceId || prior.plan.scopeId !== exact.scopeId) return failure(requestId, 'request_mismatch', 'failed');
        expectedActor = prior.actor;
        if (['pending', 'authorized'].includes(prior.state) && prior.expiresAt <= now()) return { ok: false, state: 'expired', requestId, code: 'authorization_expired' };
        if (prior.state !== 'pending') {
          if (samePlan(prior.plan, exact)) return await apply(prior, exact);
          if (prior.state !== 'authorized') return failure(requestId, 'request_not_editable', 'stale');
        }
      }
      const prepared = await prepare(exact); if ('ok' in prepared) return { ...prepared, requestId: requestId ?? '' };
      if (!isCurrent(prepared.captured)) return failure(requestId ?? '', 'context_changed', 'stale');
      const approved = request(await bounded(() => deps.bridge().swarmWorkflowApprove?.(exact, requestId), 'authorization_unconfirmed'));
      if (!approved || requestId && approved.requestId !== requestId || actorKey(approved.actor) !== actorKey(expectedActor)
        || !samePlan(approved.plan, exact)) return failure(requestId ?? '', 'authorization_unconfirmed');
      if (!isCurrent(prepared.captured)) return failure(approved.requestId, 'context_changed', 'stale');
      return await apply(approved, exact);
    } catch { return failure(requestId ?? '', 'authorization_unconfirmed'); }
    finally { busy.delete(key); }
  }
  async function applyAuthorizedWorkflowRequest(requestId: string): Promise<WorkflowResult> {
    if (!id(requestId)) return failure('', 'invalid_request', 'failed');
    try {
      const current = request(await bounded(() => deps.bridge().swarmWorkflowRead?.(requestId), 'request_unavailable'));
      if (!current || current.requestId !== requestId) return failure(requestId, 'request_unavailable');
      const key = current.plan.workspaceId;
      if (busy.has(key)) return { ok: false, state: 'applying', requestId, code: 'operation_in_progress' };
      busy.add(key);
      try { return await apply(current); } catch { return reconcile(requestId); } finally { busy.delete(key); }
    } catch { return failure(requestId, 'request_unavailable'); }
  }
  async function decide(requestId: string, decision: 'deny' | 'revoke'): Promise<WorkflowResult> {
    if (!id(requestId)) return failure('', 'invalid_request', 'failed');
    try {
      const updated = request(await bounded(() => deps.bridge().swarmWorkflowDecide?.(requestId, decision), 'decision_unconfirmed'));
      if (!updated || updated.requestId !== requestId || updated.state !== (decision === 'deny' ? 'denied' : 'revoked')) return failure(requestId, 'decision_unconfirmed');
      return { ok: false, state: updated.state, requestId, code: decision === 'deny' ? 'operator_denied' : 'operator_revoked' } as WorkflowResult;
    } catch { return failure(requestId, 'decision_unconfirmed'); }
  }
  async function listWorkflowRequests(workspaceId: string, scopeId: string): Promise<WorkflowRequest[]> {
    const current = capture(workspaceId);
    if (!current || current.context.scopeId !== scopeId) throw new Error('context_unavailable');
    await publishWorkflowContext(current.context);
    const reply = await bounded(() => deps.bridge().swarmWorkflowList?.(workspaceId, scopeId), 'requests_unavailable');
    if (!reply || reply.schema !== 1 || !Array.isArray(reply.requests) || reply.requests.length > 128 || !isCurrent(current)) throw new Error('requests_unavailable');
    const requests = reply.requests.map(request);
    if (requests.some(r => !r || r.plan.workspaceId !== workspaceId || r.plan.scopeId !== scopeId)) throw new Error('request_context_mismatch');
    return requests as WorkflowRequest[];
  }
  return { acquireWorkflowAuthority, workflowCapabilities, publishWorkflowContext, listWorkflowRequests, approveWorkflowPlan,
    denyWorkflowRequest: (requestId: string) => decide(requestId, 'deny'),
    revokeWorkflowRequest: (requestId: string) => decide(requestId, 'revoke'), applyAuthorizedWorkflowRequest,
    invalidate: () => { epoch++; for (const key of ready.keys()) retire(key); void synchronize(); },
    dispose: () => {
      disposed = true; references = 0; epoch++; unsubscribe?.(); unsubscribe = undefined;
      for (const key of ready.keys()) retire(key); void synchronize();
    },
  };
}

let installedPorts: WorkflowAuthorityPorts | undefined;
const application = createWorkflowAuthorityAdapter({
  bridge: () => window.spalestudio,
  ports: () => installedPorts,
  world: () => ({ hydrated: useSwarmStore.getState().hydrated, swarms: useSwarmStore.getState().swarms, sessions: useTerminalStore.getState().sessions }),
  subscribe: changed => {
    const offSwarm = useSwarmStore.subscribe((state, previous) => {
      if (state.swarms !== previous.swarms || state.hydrated !== previous.hydrated || state.hydratedFor !== previous.hydratedFor) changed();
    });
    const sessions = (state: ReturnType<typeof useTerminalStore.getState>) => JSON.stringify(state.sessions.map(s => [s.id, s.archiveId ?? null]));
    const offTerminal = useTerminalStore.subscribe((state, previous) => { if (sessions(state) !== sessions(previous)) changed(); });
    return () => { offSwarm(); offTerminal(); };
  },
});
export function installWorkflowAuthorityPorts(ports: WorkflowAuthorityPorts): () => void {
  if (installedPorts && installedPorts !== ports) throw new Error('workflow_ports_already_installed');
  installedPorts = ports; application.invalidate();
  return () => { if (installedPorts === ports) { installedPorts = undefined; application.invalidate(); } };
}
export const invalidateWorkflowAuthority = () => application.invalidate();
export const { acquireWorkflowAuthority, workflowCapabilities, publishWorkflowContext, listWorkflowRequests,
  approveWorkflowPlan, denyWorkflowRequest, revokeWorkflowRequest, applyAuthorizedWorkflowRequest } = application;
if (import.meta.hot) import.meta.hot.dispose(() => { installedPorts = undefined; application.dispose(); });
