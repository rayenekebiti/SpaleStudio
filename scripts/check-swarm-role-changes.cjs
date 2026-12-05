const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');
let passed = 0, failed = 0;
function check(name, run) {
  try { run(); passed++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name, error); }
}
const copy = value => JSON.parse(JSON.stringify(value));
const snapshot = () => ({
  workspaceId: 'ws', createdAt: 100, rootPath: 'D:/fixture', status: 'running',
  name: 'Fixture', goal: 'Safe role changes', projectId: 'project',
  supportingKnowledge: [], selectedSkills: [], messages: [{ id: 'old-message', content: 'keep history' }],
  goals: [], planEventIds: ['old-event'], removedTaskIds: ['removed-task'],
  agents: [
    ['coord', 'Coordinator 1', 'coordinator'], ['builder', 'Builder 1', 'builder'],
    ['scout', 'Scout 1', 'scout'], ['reviewer', 'Reviewer 1', 'reviewer'],
  ].map(([id, label, role], index) => ({ id, label, role, workspaceId: 'ws', createdAt: 100 + index,
    swarmScopeId: '1234567890abcd', sessionId: 'terminal-' + id, nativeSessionId: 'native-' + id,
    lastSessionId: 'last-' + id, paneId: 'pane-' + id, status: 'running', scheduling: 'admitted',
    currentTaskId: 'task-a', currentGoalId: 'goal', model: 'keep-model', effort: 'keep-effort',
    agentType: 'codex', launchMode: 'interactive', autoApprove: false, roleBrief: 'keep brief',
    draft: 'keep draft', lastActivityAt: 100, resourceNonce: 'keep-slot' })),
  tasks: [{ id: 'task-a', workspaceId: 'ws', createdAt: 200, updatedAt: 250,
    goalId: 'goal', title: 'Pending implementation', status: 'building', ownerAgentLabel: 'Builder 1',
    dependsOn: [], ownedFiles: ['file.ts'], acceptanceCriteria: ['preserve edits'], notes: [],
    review: { reviewerAgentLabel: 'Reviewer 1', state: 'queued', assignedAt: 240, updatedAt: 240, updatedBy: 'Operator' },
    authorAgentIds: ['builder'], authorHistoryComplete: true }],
});
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
async function main() {
  const build = await esbuild.build({ entryPoints: [path.resolve(__dirname, '../src/renderer/lib/swarm/role-changes.ts')],
    bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20' });
  const module = { exports: {} };
  vm.runInNewContext(build.outputFiles[0].text, { module, exports: module.exports,
    window: new Proxy({}, { get() { throw Error('Unexpected native/window access'); } }) });
  const { workflowContext, validateWorkflowPlan, workflowChangeEffects } = module.exports;
  const context = s => { const result = workflowContext(s); assert.equal(result.ok, true, JSON.stringify(result)); return result.value; };
  const plan = (s, changes = {}) => {
    const c = context(s);
    return { schema: 1, workspaceId: c.workspaceId, scopeId: c.scopeId, rosterRevision: c.rosterRevision, taskRevision: c.taskRevision,
      roles: [{ agentId: 'builder', expectedRole: 'builder', newRole: 'scout' }], taskOwners: [],
      coordinator: { expectedAgentId: 'coord', newAgentId: 'coord' }, ...changes };
  };
  const rejects = (s, p, code) => assert.equal(validateWorkflowPlan(s, p).code, code);
  const transfer = s => plan(s, { roles: [], taskOwners: [{ taskId: 'task-a', expectedOwnerAgentId: 'builder', newOwnerAgentId: 'scout' }] });

  check('valid plan returns the exact original plan without mutation or authority', () => {
    const s = freeze(snapshot()), p = freeze(plan(s)), before = JSON.stringify(s);
    assert.equal(validateWorkflowPlan(s, p).value, p); assert.equal(JSON.stringify(s), before);
    assert.equal('commitAuthorizedWorkflowChange' in module.exports, false, 'no fake commit is exported');
  });
  for (const [status, scheduling] of [['running', 'admitted'], ['idle', 'admitted'], ['idle', 'queued'], ['idle', 'parked']]) {
    check('role validation preserves ' + status + '/' + scheduling + ' identity, session, draft and execution data', () => {
      const s = snapshot(); Object.assign(s.agents[1], { status, scheduling }); const p = plan(s), before = JSON.stringify(s);
      assert.equal(validateWorkflowPlan(s, p).ok, true); assert.equal(JSON.stringify(s), before);
    });
  }
  check('context is detached from runtime arrays and does not expose unrelated settings', () => {
    const s = snapshot(), c = context(s); c.agents[0].label = 'changed copy'; c.tasks[0].dependsOn.push('another');
    assert.equal(s.agents.some(a => a.label === 'changed copy'), false); assert.equal(s.tasks[0].dependsOn.length, 0);
    assert.equal('autoApprove' in c.agents[0], false); assert.equal('nativeSessionId' in c.agents[0], false);
  });
  check('canonical revisions ignore ordering of roster, tasks and dependency/removal sets', () => {
    const s = snapshot(); s.tasks[0].dependsOn = ['z', 'a']; s.removedTaskIds = ['z', 'a'];
    s.tasks.push({ ...copy(s.tasks[0]), id: 'task-b' }); const c = context(s);
    s.agents.reverse(); s.tasks.reverse(); s.tasks.forEach(t => t.dependsOn.reverse()); s.removedTaskIds.reverse();
    assert.equal(context(s).rosterRevision, c.rosterRevision); assert.equal(context(s).taskRevision, c.taskRevision);
  });
  check('status/activity/slot ticks do not stale an unchanged role snapshot', () => {
    const s = snapshot(), c = context(s); Object.assign(s.agents[1], { status: 'idle', scheduling: 'parked', lastActivityAt: 999, activityText: 'tick' });
    assert.equal(context(s).rosterRevision, c.rosterRevision); assert.equal(context(s).taskRevision, c.taskRevision);
  });
  check('native session generation has its own context field, not a roster tick', () => {
    const s = snapshot(), c = context(s); s.agents[1].sessionId = 'new-terminal'; const changed = context(s);
    assert.equal(changed.rosterRevision, c.rosterRevision); assert.equal(changed.agents.find(a => a.id === 'builder').sessionId, 'new-terminal');
  });
  for (const [name, change] of [
    ['identity', s => s.agents[1].createdAt++], ['label', s => s.agents[1].label = 'Renamed'],
    ['role', s => s.agents[2].role = 'verifier'], ['incarnation', s => s.createdAt++],
  ]) check(name + ' changes reject an old plan', () => {
    const s = snapshot(), p = plan(s); change(s);
    if (name === 'label') s.tasks[0].ownerAgentLabel = 'Renamed';
    rejects(s, p, 'stale_revision');
  });
  for (const [name, change] of [
    ['task status', t => t.status = 'planning'], ['task owner', t => t.ownerAgentLabel = 'Scout 1'],
    ['reviewer identity', t => t.review.reviewerAgentLabel = 'Scout 1'], ['review state', t => t.review.state = 'active'],
    ['note timestamp', t => t.updatedAt++], ['dependencies', t => t.dependsOn.push('other-task')],
    ['retained author', t => t.authorAgentIds.push('former-author')], ['history completeness', t => t.authorHistoryComplete = false],
  ]) check(name + ' is bound by task revision', () => { const s = snapshot(), p = plan(s); change(s.tasks[0]); rejects(s, p, 'stale_revision'); });
  check('task removal tombstones stale previous plans', () => { const s = snapshot(), p = plan(s); s.removedTaskIds.push('another'); rejects(s, p, 'stale_revision'); });
  check('legacy scope fallback is stable when no agent carries a scope', () => {
    const s = snapshot(); s.agents.forEach(a => delete a.swarmScopeId); const c = context(s);
    assert.match(c.scopeId, /^[0-9a-f]{14}$/); assert.equal(context(s).scopeId, c.scopeId);
  });
  for (const [name, change, code] of [
    ['cold', s => s.historyCold = true, 'incomplete_history'], ['fallback', s => s.historyFallback = true, 'incomplete_history'],
    ['incomplete tasks', s => s.historyTaskCount = 2, 'incomplete_history'],
    ['duplicate agent', s => s.agents.push(copy(s.agents[1])), 'ambiguous_agent'],
    ['duplicate label', s => s.agents[2].label = s.agents[1].label, 'ambiguous_agent'],
    ['duplicate session', s => s.agents[2].sessionId = s.agents[1].sessionId, 'ambiguous_session'],
    ['foreign agent', s => s.agents[1].workspaceId = 'foreign', 'invalid_agent'],
    ['invalid role', s => s.agents[1].role = 'administrator', 'invalid_agent'],
    ['invalid scope', s => s.agents[1].swarmScopeId = '../other', 'invalid_scope'],
    ['mixed scopes', s => s.agents[1].swarmScopeId = 'aaaaaaaaaaaaaa', 'ambiguous_scope'],
    ['multiple coordinators', s => s.agents[1].role = 'coordinator', 'ambiguous_coordinator'],
    ['duplicate task', s => s.tasks.push(copy(s.tasks[0])), 'ambiguous_task'],
    ['removed task present', s => s.removedTaskIds.push('task-a'), 'ambiguous_task'],
    ['unknown owner', s => s.tasks[0].ownerAgentLabel = 'Removed agent', 'unknown_owner'],
    ['unknown reviewer', s => s.tasks[0].review.reviewerAgentLabel = 'Removed agent', 'unknown_reviewer'],
    ['foreign task', s => s.tasks[0].workspaceId = 'foreign', 'invalid_task'],
    ['invalid task status', s => s.tasks[0].status = 'invented', 'invalid_task'],
    ['sparse dependency list', s => s.tasks[0].dependsOn = new Array(2), 'invalid_dependencies'],
    ['null author list', s => s.tasks[0].authorAgentIds = null, 'invalid_author_history'],
    ['false completeness claim', s => delete s.tasks[0].authorAgentIds, 'invalid_author_history'],
  ]) check('context rejects ' + name + ' without guessing', () => { const s = snapshot(); change(s); assert.equal(workflowContext(s).code, code); });
  for (const [name, change, code] of [
    ['unknown operation field', p => p.approved = true, 'invalid_plan'],
    ['changed workspace', p => p.workspaceId = 'other', 'stale_binding'],
    ['changed scope', p => p.scopeId = 'other', 'stale_binding'],
    ['missing revision', p => delete p.taskRevision, 'invalid_plan'],
    ['empty plan', p => p.roles = [], 'empty_plan'],
    ['unknown role field', p => p.roles[0].autoApprove = true, 'invalid_role_change'],
    ['invalid role value', p => p.roles[0].newRole = 'admin', 'invalid_role_change'],
    ['duplicate operation', p => p.roles.push(copy(p.roles[0])), 'invalid_role_change'],
    ['no-op role', p => p.roles[0].newRole = 'builder', 'unchanged_role'],
    ['old expected role', p => p.roles[0].expectedRole = 'custom', 'stale_role'],
    ['removed target', p => p.roles[0].agentId = 'removed', 'removed_agent'],
    ['wrong old coordinator', p => p.coordinator.expectedAgentId = 'builder', 'stale_coordinator'],
    ['silent coordinator choice', p => p.coordinator.newAgentId = 'builder', 'invalid_coordinator'],
  ]) check('plan rejects ' + name, () => { const s = snapshot(), p = plan(s); change(p); rejects(s, p, code); });
  check('operation arrays must already be sorted before approval', () => {
    const s = snapshot(), p = plan(s, { roles: [
      { agentId: 'scout', expectedRole: 'scout', newRole: 'builder' }, { agentId: 'builder', expectedRole: 'builder', newRole: 'scout' },
    ] }); rejects(s, p, 'invalid_role_change');
  });
  check('coordinator replacement requires the approved old demotion and new promotion', () => {
    const s = snapshot(), p = plan(s, { roles: [
      { agentId: 'builder', expectedRole: 'builder', newRole: 'coordinator' }, { agentId: 'coord', expectedRole: 'coordinator', newRole: 'custom' },
    ], coordinator: { expectedAgentId: 'coord', newAgentId: 'builder' } });
    assert.equal(validateWorkflowPlan(s, p).ok, true); p.roles.pop(); rejects(s, p, 'invalid_coordinator');
  });
  check('intentional no-coordinator state is explicit', () => {
    const s = snapshot(), p = plan(s, { roles: [{ agentId: 'coord', expectedRole: 'coordinator', newRole: 'custom' }],
      coordinator: { expectedAgentId: 'coord', newAgentId: null } }); assert.equal(validateWorkflowPlan(s, p).ok, true);
  });
  for (const status of ['open', 'assigned', 'planning', 'building']) check('transfer from ' + status + ' produces Assigned without changing the record', () => {
    const s = snapshot(); s.tasks[0].status = status; const p = transfer(s), before = JSON.stringify(s);
    const result = workflowChangeEffects(s, p); assert.equal(result.ok, true);
    assert.equal(result.value.taskOwners[0].status, 'assigned'); assert.equal(result.value.taskOwners[0].ownerAgentId, 'scout');
    assert.equal(result.value.taskOwners[0].ownerAgentLabel, 'Scout 1');
    assert.deepEqual(copy(result.value.taskOwners[0].authorAgentIds), ['builder', 'scout']);
    assert.equal(JSON.stringify(s), before);
  });
  for (const status of ['review', 'done', 'cancelled', 'blocked']) check(status + ' tasks are never reopened by owner transfer', () => {
    const s = snapshot(); s.tasks[0].status = status; rejects(s, transfer(s), 'task_not_transferable');
  });
  for (const [name, change, code] of [
    ['status smuggling', p => p.taskOwners[0].newStatus = 'building', 'invalid_owner_change'],
    ['old owner mismatch', p => p.taskOwners[0].expectedOwnerAgentId = 'coord', 'stale_owner'],
    ['owner clear', p => p.taskOwners[0].newOwnerAgentId = null, 'unsupported_owner_clear'],
    ['unchanged owner', p => p.taskOwners[0].newOwnerAgentId = 'builder', 'unchanged_owner'],
    ['removed task', p => p.taskOwners[0].taskId = 'removed-task', 'removed_task'],
    ['removed owner', p => p.taskOwners[0].newOwnerAgentId = 'missing', 'removed_agent'],
    ['duplicate transfer', p => p.taskOwners.push(copy(p.taskOwners[0])), 'invalid_owner_change'],
    ['assigned reviewer', p => p.taskOwners[0].newOwnerAgentId = 'reviewer', 'self_review'],
  ]) check('owner plan rejects ' + name, () => { const s = snapshot(), p = transfer(s); change(p); rejects(s, p, code); });
  check('demoting the recorded reviewer does not permit self-review ownership', () => {
    const s = snapshot(), p = transfer(s); p.taskOwners[0].newOwnerAgentId = 'reviewer';
    p.roles = [{ agentId: 'reviewer', expectedRole: 'reviewer', newRole: 'builder' }]; rejects(s, p, 'self_review');
  });
  check('giving implementation to the newly promoted reviewer is rejected', () => {
    const s = snapshot(), p = transfer(s); p.roles = [{ agentId: 'scout', expectedRole: 'scout', newRole: 'reviewer' }]; rejects(s, p, 'self_review');
  });
  check('reviewer promotion excludes the current and retained prior author', () => {
    const s = snapshot(); s.tasks[0].status = 'review'; let p = plan(s); p.roles[0].newRole = 'reviewer'; rejects(s, p, 'self_review');
    s.tasks[0].ownerAgentLabel = 'Scout 1'; p = plan(s); p.roles[0].newRole = 'reviewer'; rejects(s, p, 'self_review');
  });
  check('legacy author history stays unknown, never inferred from createdBy', () => {
    const s = snapshot(); delete s.tasks[0].authorAgentIds; delete s.tasks[0].authorHistoryComplete;
    s.tasks[0].createdBy = 'Coordinator 1'; s.tasks[0].status = 'review';
    const c = context(s); assert.equal(c.tasks[0].authorHistoryComplete, false); assert.deepEqual(copy(c.tasks[0].authorAgentIds), ['builder']);
    const p = plan(s, { roles: [{ agentId: 'scout', expectedRole: 'scout', newRole: 'reviewer' }] }); rejects(s, p, 'author_history_unknown');
  });
  check('unknown history does not block unrelated role changes or pretend to become complete after a transfer', () => {
    const s = snapshot(); delete s.tasks[0].authorAgentIds; delete s.tasks[0].authorHistoryComplete;
    assert.equal(validateWorkflowPlan(s, plan(s)).ok, true);
    assert.equal(workflowChangeEffects(s, transfer(s)).value.taskOwners[0].authorHistoryComplete, false);
  });
  check('complete history allows a genuinely independent reviewer', () => {
    const s = snapshot(); s.tasks[0].status = 'review';
    const p = plan(s, { roles: [{ agentId: 'scout', expectedRole: 'scout', newRole: 'reviewer' }] }); assert.equal(validateWorkflowPlan(s, p).ok, true);
  });
  check('one invalid member rejects every effect in a mixed role/owner bundle', () => {
    const s = snapshot(), p = transfer(s); p.roles = [{ agentId: 'builder', expectedRole: 'builder', newRole: 'scout' }];
    p.taskOwners[0].newOwnerAgentId = 'missing'; const before = JSON.stringify(s), result = workflowChangeEffects(s, p);
    assert.equal(result.ok, false); assert.equal('value' in result, false); assert.equal(JSON.stringify(s), before);
  });
  console.log(JSON.stringify({ passed, failed, scope: 'pure context, revision, validation and effects; no durable commit or installed UI' }));
  if (failed) process.exitCode = 1;
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
