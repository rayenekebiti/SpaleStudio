import assert from 'node:assert/strict';
import { agentNamed, branchBrief, keepMerge, mergeReport, mergeState, mergesBranches, writesOnOwnBranch, INTEGRATION_BRANCH } from '../src/renderer/lib/swarm/branches';
import { buildAgentCommand, buildResumeCommand } from '../src/renderer/lib/swarm/command';
import type { SwarmAgent, SwarmMerge, SwarmRecord, SwarmRole } from '../src/renderer/lib/swarm/types';

let passed = 0;
function check(name: string, run: () => void) { run(); passed++; console.log('PASS ' + name); }

const agent = (label: string, role: SwarmRole, extra: Partial<SwarmAgent> = {}): SwarmAgent => ({
  id: label.toLowerCase(), workspaceId: 'w', label, role, agentType: 'codex', createdAt: 0, lastActivityAt: 0, swarmScopeId: 's', cwd: 'C:/p', ...extra,
} as SwarmAgent);
const swarm = (agents: SwarmAgent[], ownBranches = true): SwarmRecord => ({ workspaceId: 'w', rootPath: 'C:/p', agents, ownBranches } as SwarmRecord);
const builder = agent('Builder', 'builder', { branch: { name: 'spale/builder', path: 'C:/p.spale/builder', cwd: 'C:/p.spale/builder', base: 'abc' } });
const coordinator = agent('Coordinator', 'coordinator');
const reviewer = agent('Reviewer', 'reviewer');
const scout = agent('Scout', 'scout');

check('only builders and custom agents outside WSL get a branch, and only when the swarm asks for it', () => {
  const s = swarm([builder, coordinator]);
  assert.equal(writesOnOwnBranch(s, builder), true);
  assert.equal(writesOnOwnBranch(s, agent('Maker', 'custom')), true);
  for (const role of ['coordinator', 'reviewer', 'verifier', 'scout'] as SwarmRole[]) assert.equal(writesOnOwnBranch(s, agent('X', role)), false);
  assert.equal(writesOnOwnBranch(s, agent('Linux', 'builder', { wslPlanId: 'plan' })), false);
  assert.equal(writesOnOwnBranch(swarm([builder], false), builder), false);
});

check('the coordinator merges, and the reviewer only in a pair without one', () => {
  assert.equal(mergesBranches(swarm([builder, coordinator, reviewer]), coordinator), true);
  assert.equal(mergesBranches(swarm([builder, coordinator, reviewer]), reviewer), false);
  assert.equal(mergesBranches(swarm([builder, reviewer]), reviewer), true);
  assert.equal(mergesBranches(swarm([builder, reviewer]), builder), false);
});

check('an agent is found by its name or its branch, whatever the case', () => {
  const s = swarm([builder, coordinator]);
  assert.equal(agentNamed(s, 'builder')?.id, 'builder');
  assert.equal(agentNamed(s, '@Builder ')?.id, 'builder');
  assert.equal(agentNamed(s, 'SPALE/BUILDER')?.id, 'builder');
  assert.equal(agentNamed(s, 'nobody'), undefined);
});

check('the merge history keeps the last sixty', () => {
  let list: SwarmMerge[] = [];
  for (let i = 0; i < 70; i++) list = keepMerge(list, { id: String(i), branch: 'b', agentLabel: 'B', by: 'Operator', at: i, state: 'merged' });
  assert.equal(list.length, 60);
  assert.equal(list[0].id, '10');
  assert.equal(list[59].id, '69');
});

check('every outcome is told plainly, and a failure says how to fix it', () => {
  assert.equal(mergeState({ ok: false, error: 'x' }), 'error');
  assert.equal(mergeState({ ok: true, state: 'taken' }), 'error');
  const merged = mergeReport('Builder', 'spale/builder', { ok: true, state: 'merged', checked: true, files: ['a.ts', 'b.ts'] });
  assert.match(merged.line, /merged.*checks passed.*`a\.ts`, `b\.ts`/);
  assert.match(merged.mail, /do not merge it into their branch/);
  const unchecked = mergeReport('Builder', 'spale/builder', { ok: true, state: 'merged', checked: false });
  assert.match(unchecked.line, /no checks run/);
  const conflict = mergeReport('Builder', 'spale/builder', { ok: true, state: 'conflict', files: ['a.ts'] });
  assert.match(conflict.mail, new RegExp(`git merge ${INTEGRATION_BRANCH}`));
  const failed = mergeReport('Builder', 'spale/builder', { ok: true, state: 'checks_failed', output: 'boom ``` end' });
  assert.match(failed.mail, /checks failed/);
  assert.equal((failed.mail.match(/```/g) ?? []).length, 2, 'the output cannot close its own fence');
  const late = mergeReport('Builder', 'spale/builder', { ok: true, state: 'checks_failed', timedOut: true });
  assert.match(late.line, /20 minutes/);
});

check('each role is told what branches mean for it', () => {
  const s = swarm([builder, coordinator, scout]);
  const own = branchBrief(s, builder);
  assert.match(own, /C:\/p\.spale\/builder/);
  assert.match(own, /spale\/builder/);
  assert.match(own, /git commit/);
  assert.match(branchBrief(s, coordinator), /sp-swarm merge --agent/);
  assert.match(branchBrief(s, scout), /Do not change files in a Builder's copy/);
  const off = swarm([builder, coordinator], false);
  assert.match(branchBrief(off, builder), /spale\/builder/, 'a copy made before the switch went off is still explained');
  assert.match(branchBrief(off, coordinator), /sp-swarm merge/, 'and it can still be merged');
  const none = swarm([agent('Plain', 'builder'), coordinator], false);
  assert.equal(branchBrief(none, none.agents[0]), '');
  assert.equal(branchBrief(none, coordinator), '');
});

check('Codex in a copy may write its mailbox, and other CLIs get no extra flag', () => {
  const mailbox = 'C:\\p\\.spale\\swarms\\s1\\';
  const base = { prompt: 'go', shell: 'powershell' as const, autoApprove: false, launchMode: 'normal' as const, writable: [mailbox] };
  const codex = buildAgentCommand({ ...base, agentType: 'codex' });
  assert.equal(codex.type, 'single');
  assert.ok(codex.type === 'single' && codex.command.includes("-c 'sandbox_workspace_write.writable_roots=[''C:/p/.spale/swarms/s1'']'"), 'the root is passed with forward slashes, quoted for PowerShell');
  const claude = buildAgentCommand({ ...base, agentType: 'claude' });
  assert.ok(claude.type === 'single' && !claude.command.includes('writable_roots'));
  const resumed = buildResumeCommand({ agentType: 'codex', nativeId: 'abc-123', autoApprove: false, launchMode: 'normal', shell: 'powershell', writable: [mailbox] });
  assert.ok(resumed?.includes('writable_roots'), 'a resumed Codex keeps the right');
  const odd = buildAgentCommand({ ...base, agentType: 'codex', writable: ["C:/it's/here"] });
  assert.ok(odd.type === 'single' && !odd.command.includes('writable_roots'), 'a path that would break the quoting is left out');
  const none = buildAgentCommand({ ...base, agentType: 'codex', writable: [] });
  assert.ok(none.type === 'single' && !none.command.includes('writable_roots'));
});

console.log(`${passed} swarm branch checks passed`);
