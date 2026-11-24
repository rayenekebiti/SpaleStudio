import {
  AGENT_COMMIT_MB, DEFAULT_AGENT_COMMIT_MB, HEADROOM_MB, STARVED_MB,
  memoryHint, memoryVerdict, readSystemMemory, teamCommitMb, withMemoryHint,
} from '../src/renderer/lib/swarm/launch-memory';
import type { SystemMemory } from '../src/shared/types';

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { console.log(`  PASS  ${name}`); return; }
  failures++;
  console.log(`  FAIL  ${name}\n        expected ${e}\n        actual   ${a}`);
}
const mem = (commitAvailMb: number, commitLimitMb = 66_000): SystemMemory => ({ totalPhysMb: 48_000, availPhysMb: 27_000, commitLimitMb, commitAvailMb });
const team = ['claude', 'codex', 'claude'];
const need = teamCommitMb(team);

console.log('\nlaunch memory — what a team takes');
check('a Claude agent is its measured figure', teamCommitMb(['claude']), AGENT_COMMIT_MB.claude);
check('a Codex agent is its measured figure', teamCommitMb(['codex']), AGENT_COMMIT_MB.codex);
check('an unmeasured CLI is assumed like Claude', teamCommitMb(['opencode']), DEFAULT_AGENT_COMMIT_MB);
check('a team is the sum', need, AGENT_COMMIT_MB.claude * 2 + AGENT_COMMIT_MB.codex);
check('no agents, nothing', teamCommitMb([]), 0);

console.log('\nlaunch memory — the verdict');
check('plenty of room: no word said', memoryVerdict(mem(need + HEADROOM_MB + 1), team), null);
check('exactly the headroom: still nothing', memoryVerdict(mem(need + HEADROOM_MB), team), null);
check('inside the headroom: a warning', memoryVerdict(mem(need + HEADROOM_MB - 1), team)?.kind, 'warn');
check('exactly the need: a warning, not a refusal', memoryVerdict(mem(need), team)?.kind, 'warn');
check('one MB short of the need: refused', memoryVerdict(mem(need - 1), team)?.kind, 'refuse');
check('a full machine (1.9 GB left, three agents): refused', memoryVerdict(mem(1_900), team)?.kind, 'refuse');
check('nothing left at all: refused', memoryVerdict(mem(0), team)?.kind, 'refuse');

console.log('\nlaunch memory — the words');
const refused = memoryVerdict(mem(1_900), team);
check('a refusal counts the agents', refused?.text.includes('3 agents'), true);
check('...says what they need', refused?.text.includes(`${(need / 1024).toFixed(1)} GB`), true);
check('...what can be committed', refused?.text.includes('1.9 GB more'), true);
check('...and names the limit as RAM plus paging file', refused?.text.includes('RAM plus paging file'), true);
check('...and what to do', refused?.text.includes('Close programs'), true);
check('one agent is singular', memoryVerdict(mem(100), ['claude'])?.text.startsWith('Not enough memory to start 1 agent:'), true);
const warned = memoryVerdict(mem(need + 512), team);
check('a warning says tight, and how to go ahead', warned?.text.startsWith('Memory is tight:') && warned.text.includes('press Launch again'), true);
check('a negative figure is shown as nothing left', memoryVerdict(mem(-5), team)?.text.includes('only 0.0 GB more'), true);

console.log('\nlaunch memory — a figure that is not there changes nothing');
check('no figure', memoryVerdict(null, team), null);
check('undefined figure', memoryVerdict(undefined, team), null);
check('a zero limit (another OS)', memoryVerdict(mem(0, 0), team), null);
check('a figure that is not a number', memoryVerdict({ ...mem(100), commitAvailMb: Number.NaN }, team), null);
check('an empty team', memoryVerdict(mem(0), []), null);

console.log('\nlaunch memory — the hint on a failed launch');
check('starved: the hint names commit', memoryHint(mem(STARVED_MB - 1))?.includes('out of memory to commit'), true);
check('...with the figures', memoryHint(mem(200, 66_000))?.includes('0.2 GB of 64.5 GB left'), true);
check('not starved: no hint', memoryHint(mem(STARVED_MB)), null);
check('no figure: no hint', memoryHint(null), null);

console.log('\nlaunch memory — the outcome, through the shell');
const g = globalThis as { window?: { spalestudio?: { systemMemory?: () => Promise<SystemMemory | null> } } };
void (async () => {
  g.window = { spalestudio: { systemMemory: async () => mem(100) } };
  check('the shell figure is read', (await readSystemMemory())?.commitAvailMb, 100);
  const failed = await withMemoryHint({ kind: 'failed', reason: 'CLI not running after 30s', retryable: true });
  check('a failed outcome carries the hint', failed.reason.includes('CLI not running after 30s — The PC is out of memory to commit'), true);
  check('...and keeps its other fields', failed.retryable, true);
  check('a verified outcome is untouched', await withMemoryHint({ kind: 'verified', via: 'process' }), { kind: 'verified', via: 'process' });
  g.window = { spalestudio: { systemMemory: async () => mem(20_000) } };
  check('a failed outcome on a machine with room is untouched', (await withMemoryHint({ kind: 'failed', reason: 'x' })).reason, 'x');
  g.window = { spalestudio: {} };
  check('a shell without the method answers null', await readSystemMemory(), null);
  check('...and the outcome is untouched', (await withMemoryHint({ kind: 'failed', reason: 'x' })).reason, 'x');
  g.window = { spalestudio: { systemMemory: async () => { throw new Error('no'); } } };
  check('a shell that throws answers null', await readSystemMemory(), null);

  console.log(failures === 0 ? '\nAll launch-memory checks passed.\n' : `\n${failures} launch-memory check(s) FAILED.\n`);
  process.exit(failures === 0 ? 0 : 1);
})();
