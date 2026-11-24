#!/usr/bin/env tsx

import type { PairRound, SpacePair } from '../src/renderer/lib/pair/types';
import {
  absPath, armedBySentence, buildReviewModel, buildRoundView, clockOf, folderName,
  headSentence, roundLine, stateSentence, verdictOf,
} from '../src/renderer/components/review/review-model';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}

const at = (h: number, m: number): number => new Date(2026, 7, 31, h, m, 0).getTime();

function round(n: number, patch: Partial<PairRound> = {}): PairRound {
  return {
    n,
    openedAt: at(14, 7),
    files: ['src/a.ts', 'src/b.ts'],
    changeWords: ['changed', 'added'],
    fileCount: 2,
    patchPath: 'D:\\proj\\.spalecontest\\pair\\p1\\round-1\\diff.patch',
    relayedAt: null,
    ...patch,
  };
}

function pair(patch: Partial<SpacePair> = {}): SpacePair {
  return {
    id: 'p1',
    workspaceId: 'ws',
    mainSessionId: 't1',
    reviewerSessionId: 't2',
    cwd: 'D:\\examples\\demo-project',
    baseOid: null,
    status: 'working',
    round: 0,
    maxRounds: 3,
    rounds: [],
    ...patch,
  };
}

const names = { main: 'Claude', reviewer: 'Claude' };

check('the clock is a wall clock', clockOf(at(14, 7)) === '14:07' && clockOf(at(9, 3)) === '09:03', clockOf(at(9, 3)));
check('the round line is one plain line', roundLine(round(2)) === 'Round 2 · 14:07 · 2 files', roundLine(round(2)));
check('one file is singular', roundLine(round(1, { fileCount: 1 })) === 'Round 1 · 14:07 · 1 file');

check('approve is the word approved in the success tone',
  JSON.stringify(verdictOf(round(1, { verdict: 'approve' }))) === '{"word":"approved","tone":"success"}');
check('changes is two words in the warning tone',
  JSON.stringify(verdictOf(round(1, { verdict: 'changes' }))) === '{"word":"changes requested","tone":"warning"}');
check('a turn that ended without a verdict reads no verdict, uncoloured',
  JSON.stringify(verdictOf(round(1, { noVerdict: true }))) === '{"word":"no verdict","tone":null}');
check('while the reviewer is reading there is no word at all', verdictOf(round(1)) === null);

check('the head sentence names both halves and the folder',
  headSentence(names, 'D:\\examples\\demo-project') === 'Claude writes, Claude reads it back, in demo-project.',
  headSentence(names, 'D:\\examples\\demo-project'));
check('different halves keep their own names',
  headSentence({ main: 'Claude', reviewer: 'Codex' }, '/home/me/app') === 'Claude writes, Codex reads it back, in app.');
check('folderName takes the last segment on either separator',
  folderName('D:\\a\\b\\') === 'b' && folderName('/x/y') === 'y');

const states: Array<[SpacePair['status'], number, string]> = [
  ['idle', 0, 'The pair is not armed.'],
  ['working', 0, 'Waiting for Claude to finish a first pass.'],
  ['working', 2, 'Waiting for Claude to finish.'],
  ['awaiting-review', 1, "The work is ready; the request is held until Claude's terminal can take it."],
  ['reviewing', 2, 'Claude is reading round 2.'],
  ['changes-requested', 1, "Changes requested — Claude is on round 1's findings."],
  ['approved', 2, 'Approved in round 2. The loop is closed until you start another.'],
  ['paused', 1, 'Paused — nothing is relayed until you resume.'],
  ['capped', 3, 'Round 3 was the last this loop will relay; the pair stopped and is waiting for you.'],
];
for (const [status, n, expected] of states) {
  const got = stateSentence(pair({ status, round: n }), names);
  check(`state sentence: ${status} (round ${n})`, got === expected, got);
}
check('no state sentence ever says a zero', !states.some(([s, n]) => stateSentence(pair({ status: s, round: n }), names).includes(' 0')));
{
  const fallback = { main: 'the coder', reviewer: 'the reviewer' };
  const got = stateSentence(pair({ status: 'reviewing', round: 1 }), fallback);
  check('a fallback name is capitalised at the head of the sentence', got === 'The reviewer is reading round 1.', got);
  check('every state sentence opens uppercase with fallback names',
    !states.some(([s, n]) => /^[a-z]/.test(stateSentence(pair({ status: s, round: n }), fallback))));
}

{
  const v = buildRoundView(round(1), undefined);
  check('each listed file carries its change word',
    v.files.length === 2 && v.files[0].word === 'changed' && v.files[1].word === 'added', v.files);
  const bare = buildRoundView(round(1, { changeWords: undefined }), undefined);
  check('a round recorded before change words existed degrades to "changed"',
    bare.files.every((f) => f.word === 'changed'));
  const big = buildRoundView(round(1, { fileCount: 460 + 2 }), undefined);
  check('the overflow count is the real count minus the listed rows', big.moreFiles === 460, big.moreFiles);
  check('a whole list has no overflow', v.moreFiles === 0);
}

{
  const r1 = round(1, { verdict: 'changes', verdictNote: '**Findings.** Fix a.ts.' });
  const r2 = round(2, { summary: 'Fixed the null check the reviewer flagged.' });
  const model = buildReviewModel(pair({ status: 'reviewing', round: 2, rounds: [r2, r1] }), names);
  check('rounds come out oldest first whatever order the store held', model.rounds[0].n === 1 && model.rounds[1].n === 2);
  check("what the main did with round 1's findings is round 2's handoff",
    model.rounds[0].mainResponse === 'Fixed the null check the reviewer flagged.');
  check('the last round has no response yet', model.rounds[1].mainResponse === null);
  check("the reviewer's note rides on its own round", model.rounds[0].verdictNote === '**Findings.** Fix a.ts.');
  check('the model head and state are the generated sentences',
    model.head === 'Claude writes, Claude reads it back, in demo-project.' && model.state === 'Claude is reading round 2.');
}

check('a repo-relative path lands under the cwd with its separator',
  absPath('D:\\proj', 'src/a.ts') === 'D:\\proj\\src\\a.ts', absPath('D:\\proj', 'src/a.ts'));
check('a POSIX cwd keeps forward slashes', absPath('/home/me/app', 'src/a.ts') === '/home/me/app/src/a.ts');
check('an absolute path is left alone',
  absPath('D:\\proj', 'C:\\other\\x.ts') === 'C:\\other\\x.ts' && absPath('/home', '/etc/x') === '/etc/x');

check('a hook-armed round says so',
  armedBySentence(round(1, { readySource: 'hook', deliveredVia: 'bus' })) === "Round 1 was armed by the CLI's own Stop hook.");
check('the heuristic is named as the weaker signal',
  armedBySentence(round(2, { readySource: 'heuristic' })) === 'Round 2 was armed by the turn-end heuristic (this CLI reports no hooks).');
check('sp-ready is named as itself',
  armedBySentence(round(3, { readySource: 'script' })) === 'Round 3 was armed by sp-ready.');
check('paste delivery is called out — the bus was off',
  armedBySentence(round(1, { readySource: 'hook', deliveredVia: 'paste' }))?.includes('the agent bus was off') === true);
check('a round with no source says nothing', armedBySentence(round(1)) === null && armedBySentence(undefined) === null);

console.log(failures === 0 ? '\nAll review-model checks passed.' : `\n${failures} review-model check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
