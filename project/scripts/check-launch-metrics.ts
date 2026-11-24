import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { LAUNCH_FIELDS, LAUNCH_PHASES, LAUNCH_FACT_NAMES, STARTUP_FIELDS, SESSION_FIELDS, FAILURE_KINDS, startLaunchTimer,
  launchRecord, launchFacts, carryLaunch, launchCarried, createSessionSummary, resourceNumbers } from '../src/renderer/lib/launch-metrics';
import { createLocalTechnicalHistory, LOCAL_METRICS_CAPACITY } from '../src/renderer/lib/local-technical-history';
import { DIAGNOSTIC_SCHEMA } from '../src/shared/diagnostic-details';

let t = 0; const clock = () => t;
const timer = startLaunchTimer(clock);
for (const [i, phase] of LAUNCH_PHASES.entries()) { t += 10 * (i + 1); timer.to(phase); }
t += 7; timer.fail();
const ctx = { attempts: 2, allMs: 900, requeues: 1, agentCount: 3, role: 1, liveTerminals: 4, ...resourceNumbers({ processTreePrivateBytes: 512 * 1048576, system: { physicalAvailableBytes: 8 * 1073741824, cpuPercent: 37.4 } }) };
const record = launchRecord(timer, ctx, 'timeout');
assert.equal(record.length, LAUNCH_FIELDS.length, 'fixed length');
assert.ok(record.every(n => Number.isInteger(n) && n >= 0), 'non-negative integers only');
const phaseSum = record.slice(LAUNCH_FIELDS.length - LAUNCH_PHASES.length).reduce((a, b) => a + b, 0);
assert.ok(phaseSum <= record[3], `phases ${phaseSum} <= total ${record[3]}`);
assert.equal(record[0], 1); assert.equal(record[1], LAUNCH_PHASES.length, 'failed in verify (last phase)');
assert.equal(FAILURE_KINDS[record[2]], 'timeout');
assert.equal(record[16], 512); assert.equal(record[19], 8192); assert.equal(record[20], 37);
const facts = launchFacts(record);
const known = new Set(DIAGNOSTIC_SCHEMA.facts as readonly string[]);
for (const [name, value] of Object.entries(facts)) { assert.ok(known.has(name), `${name} is a schema fact`); assert.ok(Number.isInteger(value) && value >= 0); }
for (const name of LAUNCH_FACT_NAMES) assert.ok(known.has(name), `${name} in schema`);
assert.equal(launchRecord(startLaunchTimer(clock), ctx)[0], 0, 'started launch');
const error = new Error('x'); carryLaunch(error, { timer, attempts: 4 });
assert.equal(launchCarried(error)?.attempts, 4); assert.deepEqual(Object.keys(error), []);
const session = createSessionSummary(); session.add(record); session.add(launchRecord(startLaunchTimer(clock), ctx));
assert.equal(session.values.length, SESSION_FIELDS.length); assert.equal(session.values[0], 2); assert.equal(session.values[1], 1);

const memory = new Map<string, string>(); const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) };
let now = 1_900_000_000_000; const history = createLocalTechnicalHistory(storage, () => now);
assert.equal(history.appendMetric(0, record), undefined, 'nothing while off'); history.flush(); assert.equal(memory.size, 0);
history.setEnabled(true);
assert.equal(history.appendMetric(0, [...record.slice(0, -1), 'C:/secret' as unknown as number]), undefined, 'a string refuses the record');
assert.equal(history.appendMetric(1, record), undefined, 'wrong length for startup refused');
for (let i = 0; i < 120; i++) { now += 1; history.appendMetric(0, record); }
history.appendMetric(1, new Array(STARTUP_FIELDS.length).fill(1)); history.appendMetric(2, session.values);
const snap = history.read();
assert.equal(snap.metrics.length, LOCAL_METRICS_CAPACITY, 'capped'); assert.ok(snap.metricsLegend.launch.length === LAUNCH_FIELDS.length);
history.flush();
const stored = JSON.parse(memory.values().next().value!);
const recordBytes = JSON.stringify(stored.metrics.find((m: { k: number }) => m.k === 0)).length;
const metricsBytes = JSON.stringify(stored.metrics).length;
assert.ok(!/secret|C:\//.test(JSON.stringify(stored)));

const N = 20_000; let sink = 0;
let started = performance.now();
for (let i = 0; i < N; i++) { const tm = startLaunchTimer(); for (const phase of LAUNCH_PHASES) tm.to(phase); tm.end(); sink += launchRecord(tm, ctx)[3]; }
const perLaunchUs = (performance.now() - started) * 1000 / N;
started = performance.now();
for (let i = 0; i < N; i++) history.appendMetric(0, record);
const perAppendUs = (performance.now() - started) * 1000 / N;
started = performance.now();
for (let i = 0; i < N; i++) sink += Object.keys(launchFacts(record)).length;
const perFactsUs = (performance.now() - started) * 1000 / N;
assert.ok(perLaunchUs < 50 && perAppendUs < 50 && perFactsUs < 50, 'each under 50 µs');
console.log(`launch metrics: ${LAUNCH_FIELDS.length} fields, ${LAUNCH_FACT_NAMES.length} new facts; timing+record ${perLaunchUs.toFixed(2)} µs/launch, ring append ${perAppendUs.toFixed(2)} µs, facts ${perFactsUs.toFixed(2)} µs; ${recordBytes} B/record, ring ≤ ${LOCAL_METRICS_CAPACITY} records ≈ ${metricsBytes} B stored (${sink > 0 ? 'ok' : ''})`);
