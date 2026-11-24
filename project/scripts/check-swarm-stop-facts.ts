import assert from 'node:assert/strict';
import { DIAGNOSTIC_SCHEMA, sanitizeDiagnosticDetails } from '../src/shared/diagnostic-details';
import { CLI_KINDS } from '../src/renderer/lib/launch-metrics';
import { STOP_REASONS, stopLeftSomething, stopTerminalOutcome, swarmStopFacts, swarmStopLogLine } from '../src/renderer/lib/swarm/stop-facts';

const clean = { mode: 'hard' as const, reason: 'close', outcomes: [
  { cli: 'opencode', recorded: 6, survivors: 0, escaped: 0, remaining: 0, waitedMs: 40 },
  { cli: 'claude', recorded: 3, survivors: 0, escaped: 0, remaining: 0, waitedMs: 25 },
] };
assert.equal(swarmStopFacts(clean), undefined, 'a clean stop files nothing');
assert.equal(stopLeftSomething(clean), false);
assert.equal(swarmStopLogLine(clean), '');

const left = { mode: 'graceful' as const, reason: 'stop-all', outcomes: [
  { cli: 'claude', recorded: 3, survivors: 1, escaped: 0, remaining: 0, waitedMs: 2600 },
  { cli: 'opencode', recorded: 6, survivors: 2, escaped: 2, remaining: 1, waitedMs: 3100 },
  { cli: 'codex', recorded: 4, survivors: 0, escaped: 0, remaining: 0, waitedMs: 30 },
] };
const facts = swarmStopFacts(left)!;
assert.deepEqual(facts, {
  stopSurvivors: 3, stopEscaped: 2, stopRemaining: 1, stopRecorded: 13, stopTerminals: 3, stopSurvivedTerminals: 2,
  stopWaitedMs: 3100, stopMode: 1, stopCliKind: CLI_KINDS.indexOf('opencode'), stopReason: STOP_REASONS.indexOf('stop-all'),
});
assert.equal(stopLeftSomething(left), true);
assert.match(swarmStopLogLine(left), /^3 of 13 processes outlived a graceful stop \(stop-all\) in 2 of 3 terminals; 2 were outside their terminal job, 1 still ran after a direct kill; CLI opencode$/);

const odd = swarmStopFacts({ mode: 'hard', reason: 'C:/Users/private/thing', outcomes: [{ cli: 'private-cli', recorded: 1, survivors: 1, escaped: 1, remaining: 0, waitedMs: 5 }] })!;
assert.equal(odd.stopReason, STOP_REASONS.indexOf('other')); assert.equal(odd.stopCliKind, CLI_KINDS.indexOf('other'));

assert.deepEqual(stopTerminalOutcome('codex', { ok: true, recorded: 2.6, survivors: -1, escaped: Number.NaN, remaining: 1e12, waitedMs: 1e12 }),
  { cli: 'codex', recorded: 3, survivors: 0, escaped: 0, remaining: 100_000, waitedMs: 3_600_000 });

for (const key of Object.keys(facts)) assert.ok((DIAGNOSTIC_SCHEMA.facts as readonly string[]).includes(key), `schema fact ${key}`);
assert.ok('process-survived-stop' in DIAGNOSTIC_SCHEMA.errors);
assert.ok((DIAGNOSTIC_SCHEMA.operations as readonly string[]).includes('stop-agent'));
const safe = sanitizeDiagnosticDetails({ schema: 1, component: 'terminal', operation: 'stop-agent', errorType: 'Error', errorCode: 'process-survived-stop',
  stack: [], facts: { ...facts, path: 'C:/Users/private' }, label: 'Builder 1' });
assert.equal(safe.errorCode, 'process-survived-stop'); assert.equal(safe.operation, 'stop-agent'); assert.equal(safe.component, 'terminal');
assert.deepEqual(safe.facts, facts);
assert.ok(!JSON.stringify(safe).includes('private') && !JSON.stringify(safe).includes('Builder'));
console.log('Swarm stop survivors: one numbers-only record per stop, schema-kept facts, nothing for a clean stop.');
