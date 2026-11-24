#!/usr/bin/env tsx

import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { PairRound, SpacePair } from '../src/renderer/lib/pair/types';

async function main() {
  const {
    IDLE_READINESS, TURN_END_QUIET_MS, canOpenRound, createTurnEndTracker,
    diffSignature, foldHeuristicStop, foldHookEvent, heuristicTurnEnd,
    isFreshDiff, settleElapsed,
  } = await import('../src/renderer/lib/pair/readiness');
  const {
    PAIR_RELAY_ENVELOPE, composeReviewRequest, composeVerdictRelay, firstPartySummary, sanitizeVerdictNote,
    undeliveredVerdictRelay,
  } = await import('../src/renderer/lib/pair/request');
  const { readyScript, reviewScript } = await import('../src/renderer/lib/pair/scripts');
  const {
    PAIR_MAX_AGENT_FILE_BYTES, PAIR_MAX_MESSAGE, PAIR_MAX_NOTE, PAIR_MAX_ROUNDS, PAIR_MAX_SUMMARY, PAIR_SETTLE_MS,
  } = await import('../src/renderer/lib/pair/types');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }

  for (const startup of ['Update available\n1. Update now\n2. Skip\n3. Skip until next version', 'Starting MCP servers (3/8)']) {
    check('a real response after an old Codex startup screen can finish', heuristicTurnEnd({cliId:'codex',bigChunks:3,claudeHooksActive:false,recent:startup+'\nCompleted the requested change.\n\u203a '}));
  }

  check('Codex completion recognizes Windows CRLF prompt lines', heuristicTurnEnd({cliId:'codex',bigChunks:3,claudeHooksActive:false,recent:'Completed the change.\r\n\u203a \r\n'}));

  const forbidden = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

  {
    const t0 = 1_000_000;
    let s = foldHookEvent(IDLE_READINESS, 'Stop', t0);
    check('Stop arms the settle window', s.stoppedAt === t0 && s.source === 'hook', s);
    check('settle has not elapsed just before the window', !settleElapsed(s, t0 + PAIR_SETTLE_MS - 1));
    check('settle elapses at the window', settleElapsed(s, t0 + PAIR_SETTLE_MS));

    s = foldHookEvent(foldHookEvent(IDLE_READINESS, 'Stop', t0), 'UserPromptSubmit', t0 + 1000);
    check('a prompt inside the window cancels it', s.stoppedAt === null && !settleElapsed(s, t0 + 60_000), s);
    s = foldHookEvent(foldHookEvent(IDLE_READINESS, 'Stop', t0), 'SessionStart', t0 + 1000);
    check('SessionStart cancels it too', s.stoppedAt === null, s);
    s = foldHookEvent(foldHookEvent(IDLE_READINESS, 'Stop', t0), 'SessionEnd', t0 + 1000);
    check('SessionEnd disarms — a dead CLI opens no round', s.stoppedAt === null, s);
    s = foldHookEvent(foldHookEvent(IDLE_READINESS, 'Stop', t0), 'Notification', t0 + 1000);
    check('an unrelated event leaves the window armed', s.stoppedAt === t0, s);

    const hookArmed = foldHookEvent(IDLE_READINESS, 'Stop', t0);
    check('the heuristic does not override a hook', foldHeuristicStop(hookArmed, t0 + 3000).stoppedAt === t0);
    const h = foldHeuristicStop(IDLE_READINESS, t0);
    check('the heuristic arms an idle window', h.stoppedAt === t0 && h.source === 'heuristic', h);
  }

  {
    check('TURN_END_QUIET_MS matches the monitor it was factored from', TURN_END_QUIET_MS === 2500);

    const tracker = createTurnEndTracker();
    check('keystroke echoes do not count', tracker.feed('a') === false);
    tracker.feed('first substantial line of output\n');
    tracker.feed('\u001b[32msecond with colour codes\u001b[0m\n');
    let sample = tracker.sample(undefined, false);
    check('two big chunks are not a turn', !heuristicTurnEnd(sample), sample.bigChunks);
    tracker.feed('third line, and the prompt box │ > │\n');
    sample = tracker.sample(undefined, false);
    check('ANSI is stripped before matching', !sample.recent.includes('\u001b'), sample.recent);
    check('three big chunks settled on the prompt = turn end', heuristicTurnEnd(sample));
    check('claude with hooks active is never guessed at', !heuristicTurnEnd(tracker.sample('claude', true)));
    check('claude without hooks still uses the guess', heuristicTurnEnd(tracker.sample('claude', false)));
    tracker.reset();
    check('reset starts the count afresh', !heuristicTurnEnd(tracker.sample(undefined, false)));

    const busy = createTurnEndTracker();
    busy.feed('one substantial line here\n');
    busy.feed('two substantial lines here\n');
    busy.feed('mid-generation pause, no prompt drawn yet…\n');
    check('no input prompt = not a turn end', !heuristicTurnEnd(busy.sample(undefined, false)));

    const codex = (recent: string) => heuristicTurnEnd({ cliId: 'codex', bigChunks: 8, recent, claudeHooksActive: false });
    check('Codex startup header is not a completed task', !codex(
      '╭────╮\n│ OpenAI Codex (v0.153.4)\n╰────╯\n› Ask Codex to do anything\n'));
    check('Codex update dialog does not finish a task', !codex(
      '╭────╮\nUpdate available! 0.153.4 -> 0.154.0\n› 1. Update now\n  2. Skip\n  3. Skip until next version\n╰────╯\n'));
    check('Codex update menu wins over an earlier empty composer', !codex(
      '› \nUpdate available! 0.153.4 -> 0.154.0\n› 1. Update now\n  2. Skip\n  3. Skip until next version\n'));
    check('Codex MCP startup is not task completion', !codex(
      '› \nStarting MCP servers (3/8): blender, codex_apps, discord (esc to interrupt)\n'));
    check('Codex response followed by an empty composer finishes', codex(
      '• Updated the requested file.\n• All relevant checks passed.\n› \ngpt-6-astra xhigh \u00b7 workspace\n'));
    check('Codex response with an earlier startup header still finishes', codex(
      'OpenAI Codex (v0.153.4)\n╰────╯\n• Done with the first requested task.\n› \n'));

    const menued = createTurnEndTracker();
    menued.feed('earlier output, plenty of it, line one\n');
    menued.feed('the prompt box from before the tool ran │ > │\n');
    menued.feed('Edit file tekst.txt\nDo you want to proceed?\n> 1. Yes\n  2. No\n');
    check('an open permission menu is never a turn end (generic)',
      !heuristicTurnEnd(menued.sample(undefined, false)));
    check('an open permission menu is never a turn end (claude, hooks off)',
      !heuristicTurnEnd(menued.sample('claude', false)));
  }

  {
    const controller = readFileSync(join(__dirname, '..', 'src', 'renderer', 'lib', 'pair', 'controller.ts'), 'utf8');
    const deferred = controller.slice(controller.indexOf('setTimeout(() => {', controller.indexOf('private async deliver')));
    check('the deferred follow-up Enter re-consults the permission gate',
      deferred.slice(0, deferred.indexOf('}, 150)')).includes('awaitingPermissionMenu('));

    check('deliver sends the relay through the verbatim bus door',
      controller.includes('agentBusSend?.(sessionId, text, true)'));

    const launcher = readFileSync(join(__dirname, '..', 'src', 'renderer', 'lib', 'swarm', 'launcher.ts'), 'utf8');
    const paste = launcher.slice(launcher.indexOf('export async function pasteInstruction'));
    check("pasteInstruction's Enter consults the open-prompt witness after the settle and before the submit",
      /await sleep\([^)]*\);[\s\S]*sessionHasOpenPrompt\([\s\S]*terminalExecutionSubmit\(sessionId,lease\)/.test(paste) && !paste.includes('setTimeout('));

    check('a held delivery names its window (the gap hold and the refused delivery)',
      (controller.match(/this\.holdAwaitingReview\(/g) ?? []).length >= 2);
    check("an abandoned hold falls back to 'working'",
      (controller.match(/this\.fallBackToWorking\(/g) ?? []).length >= 2);
    check("the tick keeps firing through 'awaiting-review'",
      controller.includes("|| pair.status === 'awaiting-review'"));

    const deliverSrc = controller.slice(controller.indexOf('private async deliver'));
    const probeAt = deliverSrc.indexOf("(await this.witnessProbe.probe(sessionId)) === 'silent') return null;");
    check('deliver probes an unwitnessed target before judging the gate',
      probeAt !== -1
      && probeAt < deliverSrc.indexOf('awaitingPermissionMenu(')
      && deliverSrc.indexOf('awaitingPermissionMenu(') < deliverSrc.indexOf('agentBusSend'));

    check('the pair keeps its byte witness in the shared menu-tail keeper',
      controller.includes('createMenuTailKeeper()')
      && controller.includes('if (isTurnBoundary(name)) this.menuTails.retire(sessionId);')
      && controller.includes('this.menuTails.feed(sessionId, data);')
      && controller.includes('this.menuTails.witnessed(sessionId)'));
  }

  {
    check('an empty diff is never fresh', !isFreshDiff(diffSignature([]), null));
    const a = diffSignature([{ path: 'src/a.ts', changeType: 'modified' }, { path: 'src/b.ts', changeType: 'added' }]);
    const b = diffSignature([{ path: 'src/b.ts', changeType: 'added' }, { path: 'src/a.ts', changeType: 'modified' }]);
    check('order never matters', a === b, [a, b]);
    check('the same diff twice is not fresh', !isFreshDiff(a, a));
    check('a different diff is fresh', isFreshDiff(diffSignature([{ path: 'src/a.ts', changeType: 'deleted' }]), a));
    check('the first non-empty diff is fresh', isFreshDiff(a, null));
  }

  {
    check('rounds 1..3 open', canOpenRound(0, PAIR_MAX_ROUNDS) && canOpenRound(1, PAIR_MAX_ROUNDS) && canOpenRound(2, PAIR_MAX_ROUNDS));
    check('round 4 never opens', !canOpenRound(3, PAIR_MAX_ROUNDS));
    check('maxRounds is 3', PAIR_MAX_ROUNDS === 3);
  }

  {
    const many = Array.from({ length: 500 }, (_, i) => ({ path: `src/f${i}.ts`, changeType: 'modified' }));
    const scriptPath = 'D:\\proj\\.spalecontest\\pair\\p1\\bin\\sp-review.cjs';
    const r = composeReviewRequest({
      round: 2, maxRounds: 3, files: many,
      patchPath: 'D:\\proj\\.spalecontest\\pair\\p1\\round-2\\diff.patch', patchTruncated: false,
      reviewScriptPath: scriptPath,
      summary: firstPartySummary('Refactored the \u001b[31mparser\u0007 and split the giant file.'),
    });
    check('500-file request stays under the bus cap', r.text.length <= PAIR_MAX_MESSAGE, r.text.length);
    check('500-file request lists 40 rows', r.listedFiles === 40, r.listedFiles);
    check('…and says how many more', r.text.includes('…and 460 more'), r.text.slice(0, 200));
    check('no escape byte survives composition', !forbidden.test(r.text));
    check('the patch path is named', r.text.includes('round-2\\diff.patch'));
    check('the round and cap are named', r.text.includes('round 2 of 3'));
    check('the verdict door is invocable as handed (node + absolute path)',
      r.text.includes(`node "${scriptPath}" approve`) && r.text.includes(`node "${scriptPath}" changes`),
      r.text.slice(-400));
    check('no bare sp-review invocation is instructed', !/(^|[\s:])sp-review\s+(approve|changes)/m.test(r.text));
    check('the request opens with the honest envelope', r.text.startsWith(PAIR_RELAY_ENVELOPE));
    check('the envelope says NOT from your user', PAIR_RELAY_ENVELOPE.includes('NOT from your user'));

    const monsters = Array.from({ length: 200 }, (_, i) => ({ path: `src/${'x'.repeat(300)}/${i}.ts`, changeType: 'added' }));
    const m = composeReviewRequest({ round: 1, maxRounds: 3, files: monsters, patchPath: 'D:\\p\\diff.patch', patchTruncated: true, reviewScriptPath: scriptPath, summary: '' });
    check('monster paths still fit the bus cap', m.text.length <= PAIR_MAX_MESSAGE, m.text.length);
    check('…by degrading the list, with the true count kept', m.degraded && m.listedFiles < 40 && m.text.includes('200'), { degraded: m.degraded, listedFiles: m.listedFiles });
    check('the degraded request keeps the envelope', m.text.startsWith(PAIR_RELAY_ENVELOPE));

    const dirty = composeReviewRequest({
      round: 1, maxRounds: 3,
      files: [{ path: 'src/\u001b]0;pwned\u0007evil\r.ts', changeType: 'added' }],
      patchPath: 'D:\\p\\diff.patch', patchTruncated: false, reviewScriptPath: scriptPath, summary: '',
    });
    check('a control-byte file path is stripped in the rows', !forbidden.test(dirty.text), dirty.text.slice(0, 400));
    check('the stripped row still names the file', dirty.text.includes('evil') && dirty.text.includes('.ts — added'));

    const s = firstPartySummary(`${'x'.repeat(5000)}\u001b[2J`);
    check('the summary is capped', s.length <= PAIR_MAX_SUMMARY, s.length);
    check('the summary carries no control bytes', !forbidden.test(s));
    check('a non-string summary becomes nothing', firstPartySummary({ evil: true }) === '' && firstPartySummary(undefined) === '');
  }

  {
    const note = sanitizeVerdictNote(`${'why '.repeat(2000)}\u001b[31m`);
    check('the verdict note is capped at 1200', note.length <= PAIR_MAX_NOTE, note.length);
    check('the note carries no control bytes', !forbidden.test(note));
    const relay = composeVerdictRelay({ verdict: 'changes', note, round: 2, maxRounds: 3 });
    check('the changes relay fits the bus cap', relay.length <= PAIR_MAX_MESSAGE && !forbidden.test(relay), relay.length);
    check('the changes relay names the round', relay.includes('round 2 of 3'));
    check('the changes relay opens with the honest envelope', relay.startsWith(PAIR_RELAY_ENVELOPE));
    const approve = composeVerdictRelay({ verdict: 'approve', note: '', round: 1, maxRounds: 3 });
    check('the approve relay says the loop is closed', approve.includes('approved') && approve.includes('no action is needed'));
    check('the approve relay opens with the honest envelope', approve.startsWith(PAIR_RELAY_ENVELOPE));
    const last = composeVerdictRelay({ verdict: 'changes', note: 'x', round: 3, maxRounds: 3 });
    check('the last round says it is the last', last.includes('the last one this loop will relay'));
  }

  {
    const dir = mkdtempSync(join(tmpdir(), 'spale-pair-'));
    try {
      const bin = join(dir, 'bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'sp-ready.cjs'), readyScript());
      writeFileSync(join(bin, 'sp-review.cjs'), reviewScript());
      const run = (script: string, ...args: string[]) =>
        spawnSync(process.execPath, [join(bin, script), ...args], { encoding: 'utf8' });

      writeFileSync(join(dir, 'state.json'), `${JSON.stringify({ round: 2 })}\n`);
      let res = run('sp-review.cjs', 'changes', '--note', 'fix the parser');
      const verdictFile = join(dir, 'round-2', 'verdict.json');
      check('sp-review exits 0', res.status === 0, res.stderr);
      check('verdict.json lands where the poller looks', existsSync(verdictFile));
      const v = JSON.parse(readFileSync(verdictFile, 'utf8'));
      check('the verdict is structured, not prose', v.verdict === 'changes' && v.note === 'fix the parser' && v.round === 2, v);

      res = run('sp-review.cjs', 'approve', '--note', 'y'.repeat(5000));
      const v2 = JSON.parse(readFileSync(verdictFile, 'utf8'));
      check('the script caps the note at 1200', res.status === 0 && v2.verdict === 'approve' && v2.note.length <= 1200, v2.note?.length);

      rmSync(join(dir, 'state.json'));
      mkdirSync(join(dir, 'round-3'), { recursive: true });
      res = run('sp-review.cjs', 'approve');
      check('without state.json the highest round folder wins', res.status === 0 && existsSync(join(dir, 'round-3', 'verdict.json')), res.stderr);

      check('an unknown verdict is refused', run('sp-review.cjs', 'maybe').status === 1);

      res = run('sp-ready.cjs', '--summary', 's'.repeat(5000));
      check('sp-ready exits 0', res.status === 0, res.stderr);
      const readyFiles = existsSync(join(dir, 'ready')) ? readdirSync(join(dir, 'ready')).filter((n) => n.endsWith('.json')) : [];
      check('a ready file lands where the controller consumes', readyFiles.length === 1, readyFiles);
      if (readyFiles.length === 1) {
        const ready = JSON.parse(readFileSync(join(dir, 'ready', readyFiles[0]), 'utf8'));
        check('the script caps the summary at 400', typeof ready.summary === 'string' && ready.summary.length <= 400, ready.summary?.length);
      }

      const empty = mkdtempSync(join(tmpdir(), 'spale-pair-empty-'));
      try {
        const bin2 = join(empty, 'bin');
        mkdirSync(bin2, { recursive: true });
        writeFileSync(join(bin2, 'sp-review.cjs'), reviewScript());
        const r2 = spawnSync(process.execPath, [join(bin2, 'sp-review.cjs'), 'approve'], { encoding: 'utf8' });
        check('no open round is an error, not a guess', r2.status === 1);
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  {
    const { pairPaths, readVerdict, consumeReadySignals } = await import('../src/renderer/lib/pair/store-fs');
    const files = new Map<string, string>();
    const g = globalThis as unknown as { window?: unknown };
    g.window = {
      spalestudio: {
        swarmReadFiles: (paths: string[]) => Promise.resolve(paths.map((f) => files.get(f) ?? null)),
        swarmRemove: (path: string) => { files.delete(path); return Promise.resolve({ success: true }); },
        swarmListDir: (dir: string) => Promise.resolve([...files.keys()]
          .filter((k) => k.startsWith(`${dir}\\`) && !k.slice(dir.length + 1).includes('\\'))
          .map((k) => ({ name: k.slice(dir.length + 1), isDirectory: false, size: files.get(k)!.length, modifiedAt: 0 }))),
        fsStat: (path: string) => Promise.resolve(files.has(path)
          ? { exists: true, isDirectory: false, isFile: true, size: files.get(path)!.length, modifiedAt: 0, createdAt: 0, isReadOnly: false }
          : { exists: false, isDirectory: false, isFile: false, size: 0, modifiedAt: 0, createdAt: 0, isReadOnly: false }),
      },
    };
    const p = pairPaths('D:\\proj', 'p1');
    files.set(p.verdictFile(1), `{"verdict":"approve","note":"${'x'.repeat(PAIR_MAX_AGENT_FILE_BYTES)}","timestamp":1}`);
    check('an oversize verdict is refused unread — no verdict', (await readVerdict('D:\\proj', 'p1', 1)) === null);
    files.set(p.verdictFile(1), '{"verdict":"changes","note":"fix","timestamp":9}');
    const v = await readVerdict('D:\\proj', 'p1', 1);
    check('a sane verdict still parses', v?.verdict === 'changes' && v?.note === 'fix' && v?.timestamp === 9, v);

    files.set(join(p.ready, '1.json').replace(/\//g, '\\'), `{"summary":"${'s'.repeat(PAIR_MAX_AGENT_FILE_BYTES)}","timestamp":1}`);
    files.set(join(p.ready, '2.json').replace(/\//g, '\\'), '{"summary":"done","timestamp":2}');
    const signals = await consumeReadySignals('D:\\proj', 'p1');
    check('an oversize ready file is ignored, the sane one fires', signals.length === 1 && signals[0].summary === 'done', signals);
    check('…and both were consumed — nothing left to stall every poll', files.size === 1);
    delete g.window;
  }

  {
    const { normalizePair } = await import('../src/renderer/stores/pair-store');
    const round = (n: number, patch: Partial<PairRound> = {}): PairRound =>
      ({ n, openedAt: 1, files: [], fileCount: 1, patchPath: null, relayedAt: null, ...patch });
    const base = {
      id: 'p1', workspaceId: 'ws', mainSessionId: 't1', reviewerSessionId: 't2',
      cwd: 'D:\\proj', baseOid: null, round: 2, maxRounds: 3,
    };

    const p1: SpacePair = {
      ...base,
      status: 'changes-requested',
      rounds: [round(1, { verdict: 'changes', relayedAt: 111 }), round(2, { verdict: 'changes', verdictNote: 'fix a.ts' })],
    };
    const q = undeliveredVerdictRelay(p1);
    check('an unrelayed changes verdict on the latest round recomposes', q !== null && q.n === 2, q);
    check('the recomposition IS the pure verdict relay',
      q?.text === composeVerdictRelay({ verdict: 'changes', note: 'fix a.ts', round: 2, maxRounds: 3 }));
    check('relayedAt set is the double-relay guard',
      undeliveredVerdictRelay({ ...p1, rounds: [round(2, { verdict: 'changes', relayedAt: 999 })] }) === null);
    check('a round still under review queues nothing',
      undeliveredVerdictRelay({ ...base, status: 'reviewing', rounds: [round(1)] }) === null);
    check('an approved pair with the approve relay undelivered queues it',
      undeliveredVerdictRelay({ ...base, status: 'approved', rounds: [round(1, { verdict: 'approve' })] })?.text.includes('approved') === true);
    check('a working pair never queues',
      undeliveredVerdictRelay({ ...base, status: 'working', rounds: [round(1, { verdict: 'changes' })] }) === null);

    const norm = normalizePair({
      ...base,
      status: 'changes-requested',
      rounds: [
        { n: 1, openedAt: 1, fileCount: 1, patchPath: null, verdict: 'changes', relayedAt: 42 },
        { n: 2, openedAt: 2, fileCount: 1, patchPath: null, verdict: 'changes', verdictNote: 'fix it', relayedAt: 'soon' },
      ],
    }, 'ws');
    check('relayedAt survives normalization as a number', norm?.rounds[0].relayedAt === 42, norm?.rounds[0]);
    check('junk relayedAt normalizes to null — undelivered', norm?.rounds[1].relayedAt === null, norm?.rounds[1]);
    check('a reloaded pair with an unrelayed verdict recomposes its relay',
      norm !== null && undeliveredVerdictRelay(norm)?.text.includes('requested changes on round 2') === true);
  }

  console.log(failures === 0 ? '\nAll pair checks passed.' : `\n${failures} pair check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
