process.env.TZ = 'Europe/Belgrade';

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type C = typeof import('../src/renderer/components/routines/cadence');

async function main(): Promise<void> {
  const c: C = await import('../src/renderer/components/routines/cadence');
  const {
    CADENCE_PRESETS, MIN_INTERVAL_SECONDS, agoWords, cadenceWords, canSave, intervalWords,
    isoWeekdayOf, matchingPreset, nextRun, normaliseCadence, sameCadence, sortRoutines,
    statusWords, targetWords, untilWords, weekAhead,
  } = c;

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }

  const at = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi, 0, 0).getTime();
  const shown = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  };


  console.log('\nThe zone these rules are checked in');

  const winter = new Date(at(2026, 1, 15, 12)).getTimezoneOffset();
  const summer = new Date(at(2026, 7, 15, 12)).getTimezoneOffset();
  check('has a summer and a winter offset, so daylight saving can be tested at all',
    winter !== summer, { winter, summer });


  console.log('\nAcross a change of offset');

  const daily = CADENCE_PRESETS.find((p) => p.id === 'daily-nine')!.cadence;

  const beforeSpring = at(2026, 3, 28, 9, 0);
  const afterSpring = nextRun(daily, beforeSpring);
  check('the morning after the clocks go forward is still 9:00',
    new Date(afterSpring).getHours() === 9 && new Date(afterSpring).getDate() === 29,
    shown(afterSpring));
  check('and the naive answer — a day of milliseconds — would not have been',
    new Date(beforeSpring + 86_400_000).getHours() !== 9,
    shown(beforeSpring + 86_400_000));

  const beforeAutumn = at(2026, 10, 24, 9, 0);
  const afterAutumn = nextRun(daily, beforeAutumn);
  check('the morning after the clocks go back is still 9:00',
    new Date(afterAutumn).getHours() === 9 && new Date(afterAutumn).getDate() === 25,
    shown(afterAutumn));
  check('and the naive answer would not have been',
    new Date(beforeAutumn + 86_400_000).getHours() !== 9,
    shown(beforeAutumn + 86_400_000));

  const springMorning = nextRun(daily, at(2026, 3, 29, 6, 0));
  check('a run asked for on the short day itself lands on the hour it asked for',
    new Date(springMorning).getHours() === 9 && new Date(springMorning).getDate() === 29,
    shown(springMorning));

  const dayInterval = { kind: 'interval', seconds: 86_400 } as const;
  check('an interval cadence counts seconds and does not chase the wall clock',
    nextRun(dayInterval, beforeSpring) === beforeSpring + 86_400_000, null);


  console.log('\nWeekday lists');

  check('Monday is ISO 1 and Sunday is ISO 7',
    isoWeekdayOf(new Date(at(2026, 8, 31))) === 1 && isoWeekdayOf(new Date(at(2026, 8, 30))) === 7, null);

  const mondays = { kind: 'clock', hour: 9, minute: 0, weekdays: [1] } as const;
  const fromTuesday = at(2026, 9, 1, 12, 0);
  const nextMonday = nextRun(mondays, fromTuesday);
  check('"Mondays" asked on a Tuesday wraps to the next week, not to tomorrow',
    isoWeekdayOf(new Date(nextMonday)) === 1 && new Date(nextMonday).getDate() === 7,
    shown(nextMonday));

  const weekdays = CADENCE_PRESETS.find((p) => p.id === 'weekdays-nine')!.cadence;
  const fromFriday = at(2026, 9, 4, 10, 0);
  const overWeekend = nextRun(weekdays, fromFriday);
  check('"Weekdays at 9:00" asked on a Friday afternoon skips the weekend',
    isoWeekdayOf(new Date(overWeekend)) === 1 && new Date(overWeekend).getDate() === 7,
    shown(overWeekend));

  const sundayOnly = { kind: 'clock', hour: 9, minute: 0, weekdays: [7] } as const;
  const fromSundayMorning = at(2026, 9, 6, 10, 0);
  check('a one-day list asked after its hour is a full week away, never eight days',
    nextRun(sundayOnly, fromSundayMorning) === at(2026, 9, 13, 9, 0),
    shown(nextRun(sundayOnly, fromSundayMorning)));

  check('an empty weekday list means every day rather than never',
    JSON.stringify(normaliseCadence({ kind: 'clock', hour: 9, minute: 0, weekdays: [] })) ===
    JSON.stringify({ kind: 'clock', hour: 9, minute: 0, weekdays: null }), null);
  check('and so does a list of all seven',
    normaliseCadence({ kind: 'clock', hour: 9, minute: 0, weekdays: [7, 6, 5, 4, 3, 2, 1] }).kind === 'clock'
    && (normaliseCadence({ kind: 'clock', hour: 9, minute: 0, weekdays: [7, 6, 5, 4, 3, 2, 1] }) as { weekdays: unknown }).weekdays === null, null);
  check('a list is sorted and de-duplicated, so two equal schedules compare equal',
    sameCadence(
      { kind: 'clock', hour: 9, minute: 0, weekdays: [3, 1, 3] },
      { kind: 'clock', hour: 9, minute: 0, weekdays: [1, 3] },
    ), null);


  console.log('\nThe fifteen-minute floor');

  check('it is fifteen minutes', MIN_INTERVAL_SECONDS === 900, MIN_INTERVAL_SECONDS);
  const tooFast = normaliseCadence({ kind: 'interval', seconds: 30 });
  check('a thirty-second cadence is raised to it rather than refused',
    tooFast.kind === 'interval' && tooFast.seconds === MIN_INTERVAL_SECONDS, tooFast);
  check('and the next run honours the raised value, not the one asked for',
    nextRun({ kind: 'interval', seconds: 1 }, 1_000_000) === 1_000_000 + MIN_INTERVAL_SECONDS * 1000, null);
  check('a nonsense interval falls back to the floor rather than to NaN',
    (normaliseCadence({ kind: 'interval', seconds: Number.NaN }) as { seconds: number }).seconds === MIN_INTERVAL_SECONDS, null);
  check('the shortest preset sits exactly on the floor',
    CADENCE_PRESETS.some((p) => p.cadence.kind === 'interval' && p.cadence.seconds === MIN_INTERVAL_SECONDS), null);
  check('and no preset is under it',
    CADENCE_PRESETS.every((p) => p.cadence.kind !== 'interval' || p.cadence.seconds >= MIN_INTERVAL_SECONDS), null);


  console.log('\nA schedule the four buttons cannot express');

  const halfHourly = { kind: 'interval', seconds: 1800 } as const;
  check('it matches no preset', matchingPreset(halfHourly) === null, null);
  check('and so the form has a fifth button to show it',
    cadenceWords(halfHourly) === 'every 30 minutes', cadenceWords(halfHourly));
  check('it survives normalising unchanged',
    sameCadence(normaliseCadence(halfHourly), halfHourly), null);

  const oddDays = { kind: 'clock', hour: 18, minute: 30, weekdays: [1, 4] } as const;
  check('a hand-made weekday list reads as its days',
    cadenceWords(oddDays) === 'Mon, Thu at 18:30', cadenceWords(oddDays));
  check('and it matches no preset either', matchingPreset(oddDays) === null, null);

  for (const p of CADENCE_PRESETS) {
    check(`the preset "${p.title}" recognises itself`,
      matchingPreset(p.cadence)?.id === p.id, matchingPreset(p.cadence)?.id);
  }
  check('preset ids are unique',
    new Set(CADENCE_PRESETS.map((p) => p.id)).size === CADENCE_PRESETS.length, null);


  console.log('\nThe next run is strictly after the last one');

  const nineToday = at(2026, 5, 5, 9, 0);
  check('a candidate equal to now is the run that just happened, not the next one',
    nextRun(daily, nineToday) === at(2026, 5, 6, 9, 0), shown(nextRun(daily, nineToday)));
  check('one second before nine is still today',
    nextRun(daily, nineToday - 1000) === nineToday, shown(nextRun(daily, nineToday - 1000)));
  check('an interval is always ahead of the moment it was asked from',
    nextRun({ kind: 'interval', seconds: 900 }, nineToday) > nineToday, null);


  console.log('\nStates are words');

  check('every day at nine reads as a sentence',
    cadenceWords(daily) === 'every day at 9:00', cadenceWords(daily));
  check('weekdays read as weekdays', cadenceWords(weekdays) === 'weekdays at 9:00', cadenceWords(weekdays));
  check('weekends read as weekends',
    cadenceWords({ kind: 'clock', hour: 9, minute: 0, weekdays: [6, 7] }) === 'weekends at 9:00', null);
  check('an hour is an hour, not "1 hours"', intervalWords(3600) === 'hour', intervalWords(3600));
  check('a day is a day', intervalWords(86_400) === 'day', intervalWords(86_400));
  check('two days are two days', intervalWords(172_800) === '2 days', intervalWords(172_800));
  check('a minute is padded in the clock form',
    cadenceWords({ kind: 'clock', hour: 7, minute: 5, weekdays: null }) === 'every day at 7:05', null);

  const now = at(2026, 5, 5, 12, 0);
  check('a routine due in forty-two minutes says so',
    untilWords(now + 42 * 60_000, now) === 'in 42m', untilWords(now + 42 * 60_000, now));
  check('under a minute rounds up rather than reading "now"',
    untilWords(now + 50_000, now) === 'in 1m', untilWords(now + 50_000, now));
  check('a moment already past reads "now"', untilWords(now - 1, now) === 'now', null);
  check('hours read as hours', untilWords(now + 3 * 3_600_000, now) === 'in 3h', null);
  check('and days as days', untilWords(now + 3 * 86_400_000, now) === 'in 3 days', untilWords(now + 3 * 86_400_000, now));
  check('one day is not "1 days"', untilWords(now + 47 * 3_600_000, now) === 'in 2 days', untilWords(now + 47 * 3_600_000, now));
  check('a run a moment ago reads "just now"', agoWords(now - 5_000, now) === 'just now', null);

  const base = {
    id: 'r1', name: 'Morning sweep', prompt: 'do it',
    cadence: daily, enabled: true,
    target: { kind: 'space', cli: 'claude', cwd: 'C:\\p', label: 'Claude — p' } as const,
    createdAtMs: 1, nextRunAtMs: now + 42 * 60_000,
    lastRunAtMs: null, lastSessionId: null, lastError: null, pendingRunId: null,
  };

  check('a running routine shows when it next runs',
    statusWords(base, now).text === 'Next in 42m', statusWords(base, now));
  check('a paused one says Paused rather than showing a time it will not keep',
    statusWords({ ...base, enabled: false }, now).text === 'Paused', null);
  check('and says Paused even when it is carrying an error, because it is not trying again',
    statusWords({ ...base, enabled: false, lastError: 'The swarm was not running.' }, now).text === 'Paused',
    statusWords({ ...base, enabled: false, lastError: 'x' }, now));
  check('an error outranks the schedule on a routine that IS running',
    statusWords({ ...base, lastError: 'Missed while SpaleStudio was closed.' }, now).text
      === 'Missed while SpaleStudio was closed.', null);
  check('the error is toned as an error, and nothing else is',
    statusWords({ ...base, lastError: 'x' }, now).tone === 'error'
    && statusWords(base, now).tone === 'plain', null);


  console.log('\nOrder and targets');

  const rows = sortRoutines([
    { ...base, id: 'paused-soon', enabled: false, nextRunAtMs: now + 1 },
    { ...base, id: 'later', nextRunAtMs: now + 10_000, createdAtMs: 5 },
    { ...base, id: 'sooner', nextRunAtMs: now + 1_000, createdAtMs: 9 },
    { ...base, id: 'tie-older', nextRunAtMs: now + 1_000, createdAtMs: 2 },
  ]);
  check('running routines come before paused ones',
    rows[rows.length - 1].id === 'paused-soon', rows.map((r) => r.id));
  check('soonest first, and the older one wins a tie so rows do not reshuffle',
    rows.map((r) => r.id).slice(0, 3).join(',') === 'tie-older,sooner,later', rows.map((r) => r.id));

  check('a swarm target names the swarm',
    targetWords({ kind: 'swarm', workspaceId: 'w', label: 'Kruševac' }) === 'Swarm: Kruševac', null);
  check('and prefers the name the workspace has NOW over the one stored with it',
    targetWords({ kind: 'swarm', workspaceId: 'w', label: 'Old name' }, 'New name') === 'Swarm: New name', null);
  check('a stored label is the fallback when the workspace is gone',
    targetWords({ kind: 'swarm', workspaceId: 'w', label: 'Old name' }, null) === 'Swarm: Old name', null);
  check('a label an older build saved reads without its long dash',
    targetWords({ kind: 'space', cli: 'codex', cwd: 'D:/x', label: 'Codex — x' }) === 'Codex · x', null);

  check('a routine with no name cannot be saved',
    !canSave({ name: '  ', prompt: 'x', target: base.target }), null);
  check('nor one with nothing to do',
    !canSave({ name: 'x', prompt: '', target: base.target }), null);
  check('nor one with nothing to talk to',
    !canSave({ name: 'x', prompt: 'y', target: null }), null);
  check('and a complete one can', canSave({ name: 'x', prompt: 'y', target: base.target }), null);


  console.log('\nThe page keeps its promises');

  const dir = resolve(__dirname, '..', 'src', 'renderer', 'components', 'routines');
  const pane = readFileSync(join(dir, 'RoutinesPane.tsx'), 'utf8');
  const form = readFileSync(join(dir, 'RoutineForm.tsx'), 'utf8');
  const row = readFileSync(join(dir, 'RoutineRow.tsx'), 'utf8');
  const store = readFileSync(join(dir, 'routines-store.ts'), 'utf8');
  const runner = readFileSync(join(dir, 'routine-runner.ts'), 'utf8');

  check('the form says Buds fire only while SpaleStudio is running',
    form.includes('Buds fire only while SpaleStudio is running.'), null);
  check('and that changes apply to the next scheduled run',
    form.includes('Changes apply to the next scheduled run.'), null);
  check('the switch is a real switch, not a coloured pill',
    /role="switch"/.test(row) && /aria-checked=\{routine\.enabled\}/.test(row), null);
  check('the row draws the status as words from the shared rule',
    /statusWords\(/.test(row) && !/●/.test(row), null);
  check('"Open last" is only offered when there is something to open',
    /routine\.lastSessionId \?/.test(row), null);
  const formCode = form.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  check('the cadence is presets, never a cron field',
    !/cron/i.test(formCode) && /CADENCE_PRESETS\.map/.test(formCode), null);
  check('a cadence that is no preset gets its own button rather than being replaced',
    /preset === null/.test(form) && /Current: /.test(form), null);

  check('every write quotes the revision it was written against',
    /expectedRevision/.test(store), null);
  check('a conflict is retried exactly once, against what the refusal handed back',
    /routine_conflict/.test(store) && (store.match(/await call\(/g) ?? []).length === 2, null);
  check('the run-now request id is minted once, outside the retry',
    store.indexOf('const requestId = newRequestId();') < store.indexOf('routinesRunNow'), null);
  check('every bridge arm is optional, so an older shell says so instead of failing',
    (readFileSync(join(dir, 'routines-bridge.ts'), 'utf8').match(/^\s+routines?\w*\?:/gm) ?? []).length >= 6, null);
  check('and the page has a sentence for that shell',
    /unsupported/.test(pane) && /cannot keep Buds/.test(pane), null);
  check('an older shell is recognised by its refusal, not by a missing property',
    /not available in this build/i.test(store) && /looksUnsupported/.test(store), null);

  check('the actions are icon chrome, each carrying the sentence a reader needs',
    /aria-label=\{`Run \$\{routine\.name\} now`\}/.test(row)
    && /aria-label=\{`Edit \$\{routine\.name\}`\}/.test(row)
    && /aria-label=\{`Delete \$\{routine\.name\}…`\}/.test(row), null);
  check('the actions appear when the row is entered — by pointer or by keyboard',
    /\.rt-row:hover \.rt-actions, \.rt-row:focus-within \.rt-actions \{ opacity: 1/.test(pane), null);
  check('the list keeps New Bud in its toolbar as the one primary',
    /rt-toolbar/.test(pane) && /rt-btn rt-btn-primary/.test(pane), null);
  check('the first answer is a skeleton, never a flash of the first visit',
    /rt-loading-row/.test(pane) && /loading && collection === null/.test(pane), null);
  check('the form ends in a footer that says what saving means',
    /rt-form-footer/.test(form) && form.indexOf('rt-form-body') < form.indexOf('<footer className="rt-form-footer">'), null);

  check('the runner reports every run, including the ones that failed',
    /finally \{/.test(runner) && /routineNoteResult/.test(runner), null);
  check('and reports exactly once, from one place',
    (runner.match(/routineNoteResult\?\.\(/g) ?? []).length === 1, null);
  check('the runner announces all three moments through the shared phrasing',
    /routineFiredPhrase\(\)/.test(runner) && /routineRanPhrase\(/.test(runner) && /routineFailedPhrase\(/.test(runner), null);
  check('and never ships the reason as a second line — the sentence is whole',
    !/body:/.test(runner), null);
  check('a swarm that is not running is not started by the clock',
    /was not running/.test(runner) && !/launchAgents/.test(runner), null);
  check('a routine opens its agent in the background',
    /createAgentSession\([^)]*\}, true\)/.test(runner), null);
  check('the runner never draws anything',
    !/from 'react'/.test(runner), null);
  check('a run fired before the window was listening is picked up from the first list',
    /r\.pendingRunId/.test(runner) && /inFlight/.test(runner), null);


  console.log('\nThe shell keeps the same rules');

  const shell = resolve(__dirname, '..', 'src-tauri', 'src');
  if (!existsSync(join(shell, 'routines.rs'))) {
    console.log('SKIP  the shell repository is not beside this one — routines.rs was not read');
  } else {
    const rs = readFileSync(join(shell, 'routines.rs'), 'utf8');
    check('the floor is the same fifteen minutes on both sides',
      /MIN_INTERVAL_SECONDS: i64 = 900/.test(rs), null);
    check('a missed occurrence is said, not performed',
      rs.includes('Missed while SpaleStudio was closed.') && /NO BACKFILL/.test(rs), null);
    check('a routine whose previous run never reported is skipped with a sentence',
      rs.includes('Skipped: the previous run had not finished.'), null);
    check('the schedule is stepped in calendar days, not in milliseconds',
      /civil_from_days\(base \+ step\)/.test(rs), null);
    check('the scheduler thread emits outside the lock',
      /OUTSIDE THE LOCK/.test(rs), null);
    check('and it never touches the window',
      /never touch the window/.test(rs) && !/WebviewWindow|app\.get_webview/.test(rs), null);
    check('every write is guarded by the revision it was written against',
      /fn revision_matches/.test(rs) && /routine_conflict/.test(rs), null);
    check('a write with no revision at all is refused too',
      /expected\.len\(\) == 64/.test(rs), null);
    check('run-now is idempotent by request id',
      /fn run_now_decision/.test(rs) && /RunNow::Replayed/.test(rs), null);
    check('and a run by hand does not move the schedule',
      /A RUN BY HAND DOES NOT MOVE THE SCHEDULE/.test(rs), null);

    const main = readFileSync(join(shell, 'main.rs'), 'utf8');
    for (const arm of [
      'routinesList', 'routinesCreate', 'routinesUpdate', 'routinesSetEnabled',
      'routinesRunNow', 'routinesDelete', 'routineNoteResult',
    ]) {
      check(`the bridge answers to ${arm}`, main.includes(`"${arm}"`), null);
    }
    const bridge = readFileSync(join(shell, 'window_init.js'), 'utf8');
    check('and routine:due reaches the renderer under a name it subscribes to',
      /onRoutineDue: 'routine:due'/.test(bridge) && rs.includes('announce("routine:due"'), null);
    check('the scheduler is started before the window is shown',
      /routines::start\(\)/.test(main), null);
  }


  console.log('\nCustom alarms keep local dates, seconds and one-shot completion');
  const { cadenceFromScheduleDraft, scheduleDraftFromCadence } = await import('../src/renderer/components/routines/custom-schedule');
  const secondsNow = at(2026, 5, 5, 8, 0);
  const alarm = { kind: 'clock', hour: 9, minute: 7, second: 42, weekdays: null, startDate: '2026-05-08' } as const;
  check('seconds are part of the real next occurrence', nextRun(alarm, secondsNow) === at(2026, 5, 8, 9, 7) + 42_000);
  check('seconds make schedules distinct', !sameCadence(alarm, { ...alarm, second: 41 }));
  check('legacy missing seconds is identical to explicit zero', sameCadence(daily, { kind: 'clock', hour: 9, minute: 0, second: 0, weekdays: null }));
  check('start date makes schedules distinct', !sameCadence(alarm, { ...alarm, startDate: '2026-05-09' }));
  check('a future start date is not constrained by the nine-day calendar walk', nextRun({ ...alarm, startDate: '2030-01-01' }, secondsNow) === at(2030, 1, 1, 9, 7) + 42_000);
  check('weekdays respect a Saturday start date', nextRun({ ...alarm, startDate: '2026-05-09', weekdays: [1, 2, 3, 4, 5] }, secondsNow) === at(2026, 5, 11, 9, 7) + 42_000);
  check('weekends respect a Monday start date', nextRun({ ...alarm, startDate: '2026-05-11', weekdays: [6, 7] }, secondsNow) === at(2026, 5, 16, 9, 7) + 42_000);
  check('a past start date never backfills', nextRun({ ...alarm, startDate: '2025-01-01' }, secondsNow) === at(2026, 5, 5, 9, 7) + 42_000);
  check('recurring seconds survive the spring DST change', nextRun({ ...alarm, startDate: '2026-03-28' }, at(2026, 3, 28, 10)) === at(2026, 3, 29, 9, 7) + 42_000);
  check('invalid calendar dates fail clearly rather than rolling into March', c.cadenceError({ ...alarm, startDate: '2026-02-30' }, secondsNow) !== null && nextRun({ ...alarm, startDate: '2026-02-30' }, secondsNow) === 0);
  check('the start date and seconds appear in row wording', cadenceWords(alarm).includes('9:07:42') && cadenceWords(alarm).includes('2026-05-08'));
  const once = { kind: 'once', atMs: secondsNow + 12_000 } as const;
  check('once retains its exact future instant', nextRun(once, secondsNow) === once.atMs);
  check('once has no later occurrence at or after its instant', nextRun(once, once.atMs) === 0 && nextRun(once, once.atMs + 1) === 0);
  check('past one-shot creation is refused', c.cadenceError(once, once.atMs) !== null);
  check('invalid one-shot epochs are refused', [NaN, Infinity, 0, -1, 253402300800000].every(atMs => !!c.cadenceError({ kind: 'once', atMs }, secondsNow)));
  check('a completed once is Completed, not Paused', statusWords({ ...base, cadence: once, enabled: false, nextRunAtMs: 0, lastRunAtMs: secondsNow }, secondsNow).text === 'Completed');
  check('a consumed pending once is still Running', statusWords({ ...base, cadence: once, enabled: false, nextRunAtMs: 0, pendingRunId: 'run' }, secondsNow).text === 'Running');
  check('a failed once retains its error instead of pretending success', statusWords({ ...base, cadence: once, enabled: false, nextRunAtMs: 0, lastRunAtMs: secondsNow, lastError: 'The swarm was not running.' }, secondsNow).tone === 'error');
  check('an unrun expired once does not claim completion', statusWords({ ...base, cadence: once, enabled: false, nextRunAtMs: 0 }, secondsNow).text === 'No upcoming run');
  const draft = { date: '2026-05-09', hour: '09', minute: '07', second: '42', repeat: 'once', days: [1] } as const;
  const resolveDraft = (patch: object = {}) => cadenceFromScheduleDraft({ ...draft, days: [...draft.days], ...patch }, secondsNow);
  const built = resolveDraft();
  check('one-shot form fields become the exact local instant', built.cadence?.kind === 'once' && built.cadence.atMs === at(2026, 5, 9, 9, 7) + 42_000 && !built.error);
  check('blank and out-of-range time fields block submission', [{ second: '' }, { second: '60' }, { hour: '24' }, { minute: '-1' }, { second: '1.5' }].every(patch => !!resolveDraft(patch).error));
  check('a missing selected weekday blocks submission', !!resolveDraft({ repeat: 'days', days: [] }).error);
  check('weekends encode the ISO weekend pair', JSON.stringify(resolveDraft({ repeat: 'weekends' }).cadence) === JSON.stringify({ kind: 'clock', hour: 9, minute: 7, second: 42, weekdays: [6, 7], startDate: '2026-05-09' }));
  const gap = cadenceFromScheduleDraft({ ...draft, date: '2026-03-29', hour: '02', minute: '30', second: '00', days: [] }, at(2026, 3, 28));
  check('a one-shot nonexistent spring time is rejected, never silently moved', !!gap.error && gap.cadence === null);
  const roundTrip = cadenceFromScheduleDraft(scheduleDraftFromCadence(alarm, secondsNow), secondsNow);
  check('editing a custom recurring schedule keeps date, second and repeat', !!roundTrip.cadence && sameCadence(alarm, roundTrip.cadence));
  const onceRoundTrip = cadenceFromScheduleDraft(scheduleDraftFromCadence(once, secondsNow), secondsNow);
  check('editing a one-shot schedule keeps its exact second', !!onceRoundTrip.cadence && sameCadence(once, onceRoundTrip.cadence));

  const weekFrom = new Date(2026, 10, 6, 8, 0, 0).getTime();
  const weekDaily = weekAhead({ kind: 'clock', hour: 9, minute: 0, weekdays: null }, weekFrom);
  check('a daily schedule fills all seven days once', weekDaily.length === 7 && weekDaily.every((d) => d.runs.length === 1) && new Date(weekDaily[0].runs[0]).getHours() === 9);
  const later = weekAhead({ kind: 'clock', hour: 7, minute: 0, weekdays: null }, weekFrom);
  check('a moment already gone today leaves today empty', later[0].runs.length === 0 && later[1].runs.length === 1);
  const often = weekAhead({ kind: 'interval', seconds: MIN_INTERVAL_SECONDS }, weekFrom);
  check('the shortest interval is counted to the end of the week', often.reduce((n, d) => n + d.runs.length, 0) > 600 && often[1].runs.length === 96);
  const single = weekAhead({ kind: 'once', atMs: weekFrom + 2 * 86_400_000 }, weekFrom);
  check('a one-time schedule lands on its one day', single.reduce((n, d) => n + d.runs.length, 0) === 1 && single[2].runs.length === 1);
  check('a one-time schedule past the week shows nothing', weekAhead({ kind: 'once', atMs: weekFrom + 30 * 86_400_000 }, weekFrom).every((d) => d.runs.length === 0));
  console.log(failures === 0 ? '\nAll routine checks passed.' : `\n${failures} routine check(s) failed.`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
