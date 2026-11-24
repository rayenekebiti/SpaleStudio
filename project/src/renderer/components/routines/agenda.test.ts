import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  MISSED_SENTENCE, SKIPPED_SENTENCE,
  agendaClock, agendaGroups, changesWords, clockWords, dayWords, daysAway, isFinished, nextWords,
  problemAdvice, problemKind, scheduleHasEnded, summaryWords,
} from './agenda';
import type { Routine } from './cadence';
import { RUNS_KEPT, boundRuns, observeSchedule, recordRun, runWords, runsFor, useRunLog, type RunRecord } from './run-log';


const at = (y: number, m: number, d: number, h = 0, mi = 0, s = 0) => new Date(y, m - 1, d, h, mi, s, 0).getTime();
const now = at(2026, 11, 5, 13, 42);

const routine = (patch: Partial<Routine>): Routine => ({
  id: patch.name ?? 'r', name: 'r', prompt: 'p',
  cadence: { kind: 'clock', hour: 9, minute: 0, weekdays: null },
  enabled: true,
  target: { kind: 'space', cli: 'opencode', cwd: 'D:/fixture', label: 'OpenCode · fixture' },
  createdAtMs: 1, nextRunAtMs: at(2026, 11, 6, 9), lastRunAtMs: null, lastSessionId: null, lastError: null, pendingRunId: null,
  ...patch,
});


const shell = readFileSync(resolve(process.cwd(), 'src-tauri/src/routines.rs'), 'utf8');
assert.ok(shell.includes(`const MISSED: &str = "${MISSED_SENTENCE}";`), 'the missed sentence matches routines.rs');
assert.ok(shell.includes(`const SKIPPED: &str = "${SKIPPED_SENTENCE}";`), 'the skipped sentence matches routines.rs');
assert.equal(problemKind(null), null);
assert.equal(problemKind(MISSED_SENTENCE), 'missed');
assert.equal(problemKind(SKIPPED_SENTENCE), 'skipped');
assert.equal(problemKind('The swarm was not running, so nothing was sent.'), 'failed');
assert.match(problemAdvice('missed') ?? '', /not made up later/);
assert.equal(problemAdvice('failed'), null);


assert.equal(dayWords(at(2026, 11, 5, 23, 59), now), 'Today');
assert.equal(dayWords(at(2026, 11, 6, 0, 1), now), 'Tomorrow');
assert.equal(dayWords(at(2026, 11, 4, 9), now), 'Yesterday');
assert.equal(dayWords(at(2026, 11, 9, 9), now), 'Monday');
assert.equal(dayWords(at(2026, 11, 12, 9), now), '12 November', 'a week away is a date, not a weekday');
assert.equal(dayWords(at(2027, 1, 2, 9), now), '2 January 2027');
assert.equal(daysAway(at(2026, 3, 30, 0, 30), at(2026, 3, 28, 23, 30)), 2, 'a short day across a change of offset still counts as one');
assert.equal(clockWords(at(2026, 11, 5, 9, 5)), '09:05');
assert.equal(clockWords(at(2026, 11, 5, 17, 23, 42)), '17:23:42');
assert.equal(clockWords(at(2026, 11, 5, 17, 23, 42), false), '17:23');


const today = routine({ name: 'today', nextRunAtMs: at(2026, 11, 5, 14, 30) });
const later = routine({ name: 'later', nextRunAtMs: at(2026, 11, 5, 18, 0) });
const tomorrow = routine({ name: 'tomorrow' });
const monday = routine({ name: 'monday', nextRunAtMs: at(2026, 11, 9, 9) });
const failed = routine({ name: 'failed', nextRunAtMs: at(2026, 11, 7, 9), lastError: 'The agent did not start.' });
const missed = routine({ name: 'missed', nextRunAtMs: at(2026, 11, 6, 9), lastError: MISSED_SENTENCE });
const paused = routine({ name: 'paused', enabled: false });
const pausedFailed = routine({ name: 'paused-failed', enabled: false, lastError: 'The agent did not start.' });
const once = { kind: 'once', atMs: at(2026, 11, 1, 9) } as const;
const finished = routine({ name: 'finished', cadence: once, enabled: false, nextRunAtMs: 0, lastRunAtMs: at(2026, 11, 1, 9) });
const finishedRunning = routine({ name: 'still-going', cadence: once, enabled: false, nextRunAtMs: 0, pendingRunId: 'run' });
const finishedMissed = routine({ name: 'once-missed', cadence: once, enabled: false, nextRunAtMs: 0, lastError: MISSED_SENTENCE });

const everything = [finished, paused, monday, later, tomorrow, today, failed, missed, pausedFailed, finishedRunning, finishedMissed];
const groups = agendaGroups(everything, now);
assert.deepEqual(groups.map((g) => g.title), ['Needs a look', 'Running', 'Today', 'Tomorrow', 'Monday', 'Paused', 'Finished']);
assert.deepEqual(groups[2].routines.map((r) => r.name), ['today', 'later'], 'a day reads soonest first');
assert.equal(groups.flatMap((g) => g.routines).length, everything.length, 'every routine appears');
assert.equal(new Set(groups.flatMap((g) => g.routines).map((r) => r.name)).size, everything.length, 'and appears once');
assert.ok(groups[0].routines.some((r) => r.name === 'once-missed'), 'an ended run that was missed needs a look');
assert.ok(groups.find((g) => g.title === 'Paused')?.routines.some((r) => r.name === 'paused-failed'), 'paused still outranks an error, as statusWords says');
assert.ok(groups[0].showsDay && !groups[2].showsDay, 'only the group without a day heading names the day');
assert.equal(agendaGroups([routine({ name: 'overdue', nextRunAtMs: now - 5 })], now)[0].title, 'Today', 'an overdue moment is not lost');
assert.deepEqual(agendaGroups([], now), []);

assert.deepEqual(agendaClock(today, now), { time: '14:30', day: 'Today' });
assert.deepEqual(agendaClock(routine({ nextRunAtMs: now - 1 }), now), { time: 'now', day: 'Today' });
assert.equal(agendaClock(routine({ cadence: { kind: 'interval', seconds: 3600 }, nextRunAtMs: at(2026, 11, 5, 14, 30, 58) }), now)?.time, '14:30', 'an interval has no chosen second');
assert.equal(agendaClock(routine({ cadence: { kind: 'clock', hour: 14, minute: 30, second: 58, weekdays: null }, nextRunAtMs: at(2026, 11, 5, 14, 30, 58) }), now)?.time, '14:30:58', 'a clock that asked for one keeps it');
assert.equal(agendaClock(paused, now), null);
assert.equal(agendaClock(finished, now), null);

assert.equal(summaryWords([], now), 'Nothing scheduled');
assert.equal(summaryWords([today, paused, missed], now), '1 needs a look · Next: today in 48m · 1 paused');
assert.equal(summaryWords([missed, failed], now), '2 need a look · Nothing coming up');
assert.equal(summaryWords([routine({ name: 'older', lastRunAtMs: now - 3 * 3600000 }), routine({ name: 'newer', lastRunAtMs: now - 12 * 60000, nextRunAtMs: now + 18 * 60000 })], now), 'Last: newer 12m ago · Next: newer in 18m', 'what ran last is on the page without a click');

assert.equal(nextWords(today, now), 'Today at 14:30, in 48m');
assert.equal(nextWords(finished, now), 'None. This one-time schedule has ended.');
assert.equal(nextWords(paused, now), 'When resumed: Tomorrow at 09:00');
assert.equal(nextWords(routine({ cadence: once, enabled: false, nextRunAtMs: at(2026, 11, 1, 9) }), now), 'Its date has passed, so it needs a new one.');
assert.ok(isFinished(finished) && !isFinished(paused));
assert.ok(scheduleHasEnded(finished, now) && !scheduleHasEnded(paused, now));
assert.ok(!scheduleHasEnded(routine({ cadence: { kind: 'once', atMs: now + 1000 }, enabled: false }), now), 'a paused future one-time can still be resumed');

assert.equal(changesWords({ commits: 2, commitsCapped: false, uncommitted: 3 }), '2 commits, 3 files not committed.');
assert.equal(changesWords({ commits: 0, commitsCapped: false, uncommitted: 0 }), 'no new commits, nothing uncommitted.');
assert.equal(changesWords({ commits: 1, commitsCapped: false, uncommitted: 1 }), '1 commit, 1 file not committed.');
assert.equal(changesWords({ commits: 50, commitsCapped: true, uncommitted: 0 }), '50 or more commits, nothing uncommitted.');


const record = (patch: Partial<RunRecord>): RunRecord => ({
  id: 'run', routineId: 'r', outcome: 'sent', atMs: 1, sentence: null, sessionId: null, targetLabel: 'OpenCode · fixture', workspaceId: null, ...patch,
});

assert.deepEqual(runsFor(routine({}), []), [], 'a routine that never ran has no lines, and no invented one');

const old = runsFor(routine({ lastRunAtMs: 500, lastSessionId: 'tile' }), []);
assert.equal(old.length, 1);
assert.equal(old[0].outcome, 'ran');
assert.equal(old[0].sessionId, 'tile');
assert.equal(runsFor(routine({ lastRunAtMs: 500, lastError: 'The agent did not start.' }), [])[0].outcome, 'failed');
const afterMissed = runsFor(routine({ lastRunAtMs: 500, lastError: MISSED_SENTENCE }), [])[0];
assert.equal(afterMissed.outcome, 'ran');
assert.equal(afterMissed.sentence, null);

assert.equal(runsFor(routine({ lastRunAtMs: 500 }), [record({ atMs: 500 })]).length, 1);
const pending = runsFor(routine({ lastRunAtMs: 900, pendingRunId: 'p', lastSessionId: 'older' }), [record({ atMs: 500 })]);
assert.deepEqual(pending.map((l) => l.outcome), ['pending', 'sent']);
assert.equal(pending[0].sessionId, null);
assert.equal(runsFor(routine({ name: 'other' }), [record({ routineId: 'r' })]).length, 0, 'another routine keeps its own lines');

assert.equal(runWords({ outcome: 'sent', sentence: null, targetLabel: 'Swarm: Core' }), 'Sent to Swarm: Core');
assert.equal(runWords({ outcome: 'sent', sentence: null, targetLabel: 'Swarm — Core' }), 'Sent to Swarm · Core', 'a label saved by an older build reads without the long dash');
assert.equal(runWords({ outcome: 'failed', sentence: 'The agent did not start.', targetLabel: 'x' }), 'The agent did not start.');
assert.equal(runWords({ outcome: 'failed', sentence: null, targetLabel: 'x' }), 'The run did not finish.');
assert.equal(runWords({ outcome: 'missed', sentence: MISSED_SENTENCE, targetLabel: 'x' }), MISSED_SENTENCE);

const many = Array.from({ length: RUNS_KEPT + 5 }, (_, i) => record({ id: `n${i}`, atMs: i }));
const bounded = boundRuns([...many, record({ id: 'other', routineId: 'o', atMs: 0 })]);
assert.equal(bounded.filter((r) => r.routineId === 'r').length, RUNS_KEPT);
assert.equal(bounded[0].id, `n${RUNS_KEPT + 4}`, 'the newest are the ones kept');
assert.ok(bounded.some((r) => r.routineId === 'o'), 'one busy routine cannot push out another');

useRunLog.setState({ runs: [] });
const swarm = routine({ name: 'swarm', target: { kind: 'swarm', workspaceId: 'w', label: 'Old name' }, lastRunAtMs: 700 });
recordRun({ runId: 'a', routine: swarm, ok: true, swarmName: 'New name' });
recordRun({ runId: 'a', routine: swarm, ok: true, swarmName: 'New name' });
assert.equal(useRunLog.getState().runs.length, 1, 'one run, one line, even reported twice');
assert.equal(useRunLog.getState().runs[0].targetLabel, 'Swarm: New name');
assert.equal(useRunLog.getState().runs[0].workspaceId, 'w');
assert.equal(useRunLog.getState().runs[0].atMs, 700, 'a run is filed under the time the shell gave it');

const skipped = routine({ name: 'skipped', lastError: SKIPPED_SENTENCE, nextRunAtMs: 1000 });
const missing = routine({ name: 'missing', lastError: MISSED_SENTENCE, nextRunAtMs: 2000 });
useRunLog.setState({ runs: [] });
observeSchedule([skipped, missing], 5);
observeSchedule([skipped, missing], 6);
assert.deepEqual(useRunLog.getState().runs.map((r) => r.outcome).sort(), ['missed', 'skipped'], 'the same occurrence is written once');
observeSchedule([skipped, { ...missing, nextRunAtMs: 3000 }], 7);
assert.equal(useRunLog.getState().runs.filter((r) => r.outcome === 'missed').length, 2, 'the next missed day is a new line');
observeSchedule([skipped], 8);
assert.ok(useRunLog.getState().runs.every((r) => r.routineId === 'skipped'), 'a deleted routine takes its lines with it');

console.log('routines agenda and run list: all assertions passed');
