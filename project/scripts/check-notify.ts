#!/usr/bin/env tsx


import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  admit,
  dueRollups,
  newGateState,
  nextEmitAt,
  noteOwnAction,
  prune,
  strongestKind,
  ttlFor,
  BURST_WINDOW_MS,
  DEDUPE_MS,
  OWN_ACTION_MS,
  SPACING_MS,
} from '../src/renderer/lib/notify/gate';
import type { GateState } from '../src/renderer/lib/notify/gate';
import type {
  NotifyDecision,
  NotifySignal,
  NotifySource,
  NotifyTarget,
  NotifyWorld,
} from '../src/renderer/lib/notify/types';
import { HOVER_READ_DWELL_MS, readsOnTrigger } from '../src/renderer/lib/notify/read';
import {
  chatGlows, inOpenWorkspace, isAway, readsOnOpening, unreadFromAgents,
} from '../src/renderer/lib/notify/attention';
import type { ReadableEntry } from '../src/renderer/lib/notify/attention';
import { kindClass, kindOf, kindWord, timeAgo } from '../src/renderer/lib/notify/present';
import { CHIME_MIN_GAP_MS, CHIME_RECIPE, chimeDurationMs } from '../src/renderer/lib/notify/chime-recipe';
import {
  boardAddedPhrase,
  boardMovePhrase,
  emulatorCrashPhrase,
  emulatorUnauthorizedPhrase,
  foldIntoSentence,
  oneLine,
  pairCapPhrase,
  pairReviewRequestedPhrase,
  pairVerdictPhrase,
  routineFailedPhrase,
  routineFiredPhrase,
  routineRanPhrase,
  spaceAskPhrase,
  spaceExitPhrase,
  spaceFinishedPhrase,
  swarmMailPhrase,
  swarmStallPhrase,
  swarmStatusPhrase,
  toneForRole,
  plainNotifyText,
} from '../src/renderer/lib/notify/phrasing';

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ` — ${detail}` : ''}`);
  if (!ok) failed += 1;
}

function world(now: number, over: Partial<NotifyWorld> = {}): NotifyWorld {
  return {
    now,
    enabled: true,
    sourceEnabled: () => true,
    isWatching: () => false,
    ...over,
  };
}

function signal(over: Partial<NotifySignal> = {}): NotifySignal {
  return {
    source: 'swarm',
    kind: 'completed',
    subject: 'agent-1',
    actor: 'Scout 1',
    predicate: 'finished',
    ...over,
  };
}

function reason(d: NotifyDecision): string {
  return d.deliver ? 'delivered' : d.reason;
}


{
  const done = swarmStatusPhrase('done');
  const err = swarmStatusPhrase('error', 'ENOENT');
  check('swarm: done says finished', done?.kind === 'completed' && done.predicate === 'finished', JSON.stringify(done));
  check('swarm: error names the exit, not the enum', err?.kind === 'error' && err.predicate === 'exited with an error', JSON.stringify(err));
  check(
    'swarm: running / idle / spawning say nothing',
    swarmStatusPhrase('running') === null
      && swarmStatusPhrase('idle') === null
      && swarmStatusPhrase('spawning') === null,
  );

  check('plain: a bold headline and its body become one line', plainNotifyText('**Swarm complete**\nChanged files: `ONE.md` (one heading).') === 'Swarm complete — Changed files: ONE.md (one heading).');
  check('plain: inline emphasis and code marks go, words stay', plainNotifyText('Builder 1 wrote `RULES.md` with **three** rules') === 'Builder 1 wrote RULES.md with three rules');
  check('plain: a list keeps its bullets, a heading loses its hashes', plainNotifyText('## Report\n- one\n- two') === 'Report • one • two');
  check('plain: plain text is untouched', plainNotifyText('Coordinator 1 finished') === 'Coordinator 1 finished');
  const stall = swarmStallPhrase('t-3');
  check('swarm: a stall is a question, not a status', stall.kind === 'needs-input' && stall.predicate === 'has stopped making progress');
  check('swarm: the stall body names the task it is holding', (stall.body ?? '').includes('t-3'), stall.body);

  const workerDone = swarmMailPhrase('worker_done');
  check('mail: a finished worker says the same word its status does',
    workerDone?.kind === 'completed' && workerDone.predicate === swarmStatusPhrase('done')!.predicate,
    JSON.stringify(workerDone));
  check('mail: an escalation is a question', swarmMailPhrase('escalation')?.kind === 'needs-input');
  check('mail: agents talking to each other is not news', swarmMailPhrase('status') === null);
  const collapsible = [
    swarmStatusPhrase('done')!.predicate,
    swarmStatusPhrase('error')!.predicate,
    swarmMailPhrase('worker_done')!.predicate,
    boardMovePhrase('done')!.predicate,
    boardAddedPhrase().predicate,
    spaceFinishedPhrase().predicate,
    spaceExitPhrase(1).predicate,
  ];
  const singularVerb = /^(is|was|has|does|reports|needs|wants|sends|writes|says|goes|gets|takes|makes)\b/;
  const sharedObject = /^\S+ an? \b/;
  const broken = (p: string): boolean => singularVerb.test(p) || sharedObject.test(p);
  check('mail: every predicate that can roll up reads under a plural actor',
    collapsible.every((p) => !broken(p)),
    collapsible.find(broken));

  const perm = spaceAskPhrase({ kind: 'permission', action: 'run tests' });
  check('space: a permission names what it wants to do', perm.kind === 'needs-input' && perm.predicate === 'needs permission to run tests', perm.predicate);
  const permBare = spaceAskPhrase({ kind: 'permission' });
  check('space: a permission with no detail still reads as a sentence', permBare.predicate === 'needs permission to continue', permBare.predicate);
  const choice = spaceAskPhrase({ kind: 'choice', question: 'Which model?' });
  check('space: a choice is not a permission', choice.predicate === 'is waiting for your answer', choice.predicate);
  check('space: finishing says finished', spaceFinishedPhrase('Claude Code').predicate === 'finished');

  const requested = pairReviewRequestedPhrase(2, 6);
  check('pair: a round going out is quiet information',
    requested.kind === 'info' && requested.predicate === 'sent its work for review', requested.predicate);
  check('pair: the round body counts the round and the files',
    requested.body === 'Round 2 — 6 files.' && pairReviewRequestedPhrase(1, 1).body === 'Round 1 — 1 file.', requested.body);
  check('pair: a round with no file count still reads', pairReviewRequestedPhrase(3, 0).body === 'Round 3.');
  const approved = pairVerdictPhrase('approve');
  const changes = pairVerdictPhrase('changes');
  check('pair: approval closes something you were waiting on',
    approved.kind === 'completed' && approved.predicate === 'approved the changes', approved.predicate);
  check('pair: requested changes are completed too — the reviewer answered',
    changes.kind === 'completed' && changes.predicate === 'requested changes', changes.predicate);
  const cap = pairCapPhrase('Ship the header');
  check('pair: the cap is a blocked question', cap.kind === 'needs-input' && cap.predicate === 'reached the review cap', cap.predicate);
  check('pair: the cap body names the work and says the pair waits',
    cap.body.includes('"Ship the header"') && /waiting for you/.test(cap.body), cap.body);
  check('pair: the cap without a name still reads as a sentence',
    pairCapPhrase().body.length > 0 && /waiting for you/.test(pairCapPhrase().body));

  check('board: review asks, done reports', boardMovePhrase('review')?.kind === 'needs-input' && boardMovePhrase('done')?.kind === 'completed');
  check(
    'board: todo / doing / cancelled say nothing',
    boardMovePhrase('todo') === null && boardMovePhrase('doing') === null && boardMovePhrase('cancelled') === null,
  );

  check('emulator: a crash says crashed', emulatorCrashPhrase('qemu died').predicate === 'crashed');
  check('emulator: an unauthorised device is a question', emulatorUnauthorizedPhrase().kind === 'needs-input');

  check('routine: firing is quiet information', routineFiredPhrase().kind === 'info' && routineFiredPhrase().predicate === 'fired');
  const ranSwarm = routineRanPhrase({ kind: 'swarm', name: 'Kruševac' });
  check('routine: a finished swarm run names the swarm it went to',
    ranSwarm.kind === 'completed' && ranSwarm.predicate === 'sent its prompt to Kruševac', ranSwarm.predicate);
  const ranSpace = routineRanPhrase({ kind: 'space', cliName: 'Claude Code' });
  check('routine: a finished agent run names the CLI that ran',
    ranSpace.kind === 'completed' && ranSpace.predicate === 'started Claude Code in the background', ranSpace.predicate);
  const failedRun = routineFailedPhrase('The swarm was not running, so nothing was sent.');
  check('routine: the failure is one readable sentence with the reason folded in',
    failedRun.kind === 'error'
      && failedRun.predicate === 'did not run — the swarm was not running, so nothing was sent',
    failedRun.predicate);
  check('routine: the failure carries no second line — the sentence is whole',
    !('body' in failedRun));
  check('routine: a failure with no reason still reads as a sentence',
    routineFailedPhrase(undefined).predicate === 'did not run'
      && routineFailedPhrase('   ').predicate === 'did not run');
  check('fold: an ordinary capital is lowered so the sentence reads on',
    foldIntoSentence('The agent did not start.') === 'the agent did not start');
  check('fold: a name keeps its capitals — it is not an ordinary word',
    foldIntoSentence('SpaleStudio was closing.') === 'SpaleStudio was closing'
      && foldIntoSentence('ENOENT: no such file') === 'ENOENT: no such file');
  check('fold: the trailing stop comes off and the line is flattened',
    foldIntoSentence('It  broke.\nBadly.') === 'it broke. Badly');
  const failedCard = admit(
    signal({ source: 'swarm', subject: 'routine:r1', actor: 'Morning sweep', ...routineFailedPhrase('The swarm was not running, so nothing was sent.') }),
    world(1_000),
    newGateState(),
  );
  check('routine: the card reads as the one sentence',
    failedCard.deliver && failedCard.entry.title === 'Morning sweep did not run — the swarm was not running, so nothing was sent'
      && failedCard.entry.body === undefined,
    failedCard.deliver ? failedCard.entry.title : reason(failedCard));

  const everyPredicate = [
    swarmStatusPhrase('done')!.predicate,
    swarmStatusPhrase('error')!.predicate,
    swarmStallPhrase().predicate,
    spaceAskPhrase({ kind: 'permission', action: 'run tests' }).predicate,
    spaceAskPhrase({ kind: 'choice' }).predicate,
    spaceFinishedPhrase().predicate,
    boardMovePhrase('review')!.predicate,
    boardMovePhrase('done')!.predicate,
    emulatorCrashPhrase('x').predicate,
    emulatorUnauthorizedPhrase().predicate,
    routineFiredPhrase().predicate,
    routineRanPhrase({ kind: 'swarm', name: 'Kruševac' }).predicate,
    routineRanPhrase({ kind: 'space', cliName: 'Claude Code' }).predicate,
    routineFailedPhrase('The swarm was not running, so nothing was sent.').predicate,
  ];
  check('copy: no exclamation marks', everyPredicate.every((p) => !p.includes('!')), everyPredicate.find((p) => p.includes('!')));
  check('copy: no emoji', everyPredicate.every((p) => ![...p].some((c) => c.codePointAt(0)! > 0x2100)));
  check('copy: every predicate starts lowercase, so the actor supplies the capital',
    everyPredicate.every((p) => p[0] === p[0].toLowerCase()), everyPredicate.find((p) => p[0] !== p[0].toLowerCase()));
  check('copy: no generic stand-in anywhere',
    !everyPredicate.some((p) => /had an event|agent event|update available|something happened/i.test(p)));

  const s = signal({ actor: 'Coordinator 1', predicate: 'asks for the API spec' });
  const d = admit(s, world(1_000), newGateState());
  check('copy: the title is actor plus predicate',
    d.deliver && d.entry.title === 'Coordinator 1 asks for the API spec', d.deliver ? d.entry.title : reason(d));
  check('copy: the halves survive separately for the toast to style',
    d.deliver && d.entry.actor === 'Coordinator 1' && d.entry.predicate === 'asks for the API spec');

  check('present: the four kinds map to the four signal colours',
    kindClass('permission-request') === 'kind-needs-input'
    && kindClass('notify-error') === 'kind-error'
    && kindClass('notify-done') === 'kind-completed'
    && kindClass('notify-info') === 'kind-info');
  check('present: anything older than the centre stays neutral',
    kindClass('news-update') === 'kind-neutral' && kindClass('anything-else') === 'kind-neutral');
  check('present: every kind has a word', ['permission-request', 'notify-error', 'notify-done', 'notify-info']
    .every((t) => kindWord(t).length > 0));
  check('present: the first ten seconds are "just now", then real numbers',
    timeAgo(1_000, 6_000) === 'just now'
    && timeAgo(1_000, 31_000) === '30s ago'
    && timeAgo(0, 4 * 60_000) === '4m ago'
    && timeAgo(0, 3 * 3_600_000) === '3h ago'
    && timeAgo(0, 2 * 86_400_000) === '2d ago',
    [timeAgo(1_000, 6_000), timeAgo(1_000, 31_000), timeAgo(0, 4 * 60_000)].join(' '));

  check('tone: a swarm role colours its own name', toneForRole('builder') === 'builder' && toneForRole(undefined) === 'neutral');

  check('oneLine: flattens and truncates with an ellipsis',
    oneLine('a\n  b   c', 40) === 'a b c' && oneLine('x'.repeat(50), 10).length === 10 && oneLine('x'.repeat(50), 10).endsWith('…'));
}


{
  const st = newGateState();
  const t = 10_000;
  check('dedupe: the first one is delivered', admit(signal(), world(t), st).deliver);
  check('dedupe: the same words a second later are dropped',
    reason(admit(signal(), world(t + 1_000), st)) === 'duplicate');
  check('dedupe: still dropped just inside the window',
    reason(admit(signal(), world(t + DEDUPE_MS - 1), st)) === 'duplicate');
  check('dedupe: through again once the window has passed',
    admit(signal(), world(t + DEDUPE_MS + 1), st).deliver);

  const st2 = newGateState();
  admit(signal(), world(0), st2);
  admit(signal(), world(DEDUPE_MS - 500), st2);
  check('dedupe: a repeat does not refresh the window',
    admit(signal(), world(DEDUPE_MS + 1), st2).deliver);

  const st3 = newGateState();
  admit(signal(), world(0), st3);
  check('dedupe: different words about the same subject still land',
    admit(signal({ predicate: 'exited with an error', kind: 'error' }), world(500), st3).deliver);
  const st4 = newGateState();
  admit(signal(), world(0), st4);
  check('dedupe: a different body counts as different words',
    admit(signal({ body: 'and then some' }), world(500), st4).deliver);
  const st5 = newGateState();
  admit(signal(), world(0), st5);
  check('dedupe: a different subject is never a duplicate',
    admit(signal({ subject: 'agent-2', actor: 'Scout 2' }), world(500), st5).deliver);
}


{
  const st = newGateState();
  noteOwnAction(st, 'board', 'task-9', 1_000);
  check('own action: the echo of what you just did is dropped',
    reason(admit(signal({ source: 'board', subject: 'task-9', kind: 'completed' }), world(1_500), st)) === 'own-action');
  check('own action: the same thing later is somebody else doing it',
    admit(signal({ source: 'board', subject: 'task-9', kind: 'completed' }), world(1_000 + OWN_ACTION_MS + 1), st).deliver);

  const st2 = newGateState();
  check('own action: an explicit bySelf is dropped without any bookkeeping',
    reason(admit(signal({ bySelf: true }), world(0), st2)) === 'own-action');

  const st3 = newGateState();
  const watched: NotifyTarget = { surface: 'board', entityId: 'task-1' };
  check('looking at it: nothing is said about the panel in front of you',
    reason(admit(
      signal({ source: 'board', kind: 'completed', target: watched }),
      world(0, { isWatching: (t) => t?.surface === 'board' }),
      st3,
    )) === 'looking-at-it');
  check('looking at it: a different surface still gets through',
    admit(
      signal({ source: 'swarm', kind: 'completed', target: { surface: 'swarm' } }),
      world(0, { isWatching: (t) => t?.surface === 'board' }),
      st3,
    ).deliver);

  const st4 = newGateState();
  check('switch: a source that is off says nothing',
    reason(admit(signal({ source: 'emulator' }), world(0, { sourceEnabled: (s) => s !== 'emulator' }), st4)) === 'source-off');
  check('switch: the master mute silences the ordinary kinds',
    reason(admit(signal(), world(0, { enabled: false }), st4)) === 'kind-off');
}


{
  const blocked = signal({ kind: 'needs-input', subject: 'agent-7', predicate: 'needs permission to run tests' });

  const st = newGateState();
  check('blocked: gets through the master mute',
    admit(blocked, world(0, { enabled: false }), st).deliver);

  const st2 = newGateState();
  check('blocked: gets through being on screen',
    admit(blocked, world(0, { isWatching: () => true }), st2).deliver);

  const st3 = newGateState();
  noteOwnAction(st3, 'swarm', 'agent-7', 0);
  check('blocked: gets through your own action',
    admit(blocked, world(100), st3).deliver);

  const st4 = newGateState();
  check('blocked: does NOT get through its source being switched off',
    reason(admit(blocked, world(0, { sourceEnabled: () => false }), st4)) === 'source-off');

  const st5 = newGateState();
  admit(blocked, world(0), st5);
  check('blocked: an exact repeat is still a repeat',
    reason(admit(blocked, world(500), st5)) === 'duplicate');

  const st6 = newGateState();
  const b1 = { ...blocked, collapseNoun: 'agents' };
  const b2 = { ...b1, subject: 'agent-8', actor: 'Builder 2' };
  check('blocked: the first is delivered', admit(b1, world(0), st6).deliver);
  check('blocked: so is the second, rather than being held for a roll-up',
    admit(b2, world(100), st6).deliver);
  check('blocked: nothing was left waiting in a bucket', dueRollups(st6, BURST_WINDOW_MS + 1).length === 0);

  check('blocked: has no toast lifetime', ttlFor('needs-input') === null);
}


{
  const st = newGateState();
  const worker = (n: number) => signal({ subject: `w${n}`, actor: `Builder ${n}`, collapseNoun: 'agents' });

  check('burst: the first one goes out immediately', admit(worker(1), world(0), st).deliver);
  check('burst: the second is held', reason(admit(worker(2), world(500), st)) === 'collapsing');
  check('burst: so is the third', reason(admit(worker(3), world(900), st)) === 'collapsing');
  check('burst: and the fourth', reason(admit(worker(4), world(1_400), st)) === 'collapsing');

  check('burst: nothing is due while the window is open', dueRollups(st, BURST_WINDOW_MS - 1).length === 0);
  const rolled = dueRollups(st, BURST_WINDOW_MS + 1);
  check('burst: the window closes into exactly one line', rolled.length === 1, String(rolled.length));
  check('burst: the roll-up counts the held ones, not the delivered one',
    rolled[0]?.count === 3 && rolled[0]?.actor === '3 agents', JSON.stringify(rolled[0]));
  check('burst: they all said the same thing, so the roll-up says it too',
    rolled[0]?.predicate === 'finished' && rolled[0]?.title === '3 agents finished', rolled[0]?.title);
  check('burst: the roll-up names them', rolled[0]?.body === 'Builder 2, Builder 3, Builder 4', rolled[0]?.body);
  check('burst: a roll-up spans several rows so it points only at the surface',
    rolled[0]?.target === undefined || rolled[0]?.target?.entityId === undefined);
  check('burst: the bucket is emptied once it has been read', dueRollups(st, BURST_WINDOW_MS + 2).length === 0);

  const st2 = newGateState();
  admit(worker(1), world(0), st2);
  admit(worker(2), world(100), st2);
  const one = dueRollups(st2, BURST_WINDOW_MS + 1);
  check('burst: a single held sibling is delivered on its own',
    one.length === 1 && one[0].count === 1 && one[0].title === 'Builder 2 finished', JSON.stringify(one[0]));

  const st3 = newGateState();
  admit(signal({ subject: 'a', actor: 'A', collapseNoun: 'agents' }), world(0), st3);
  admit(signal({ subject: 'b', actor: 'B', predicate: 'finished', collapseNoun: 'agents' }), world(50), st3);
  admit(signal({ subject: 'c', actor: 'C', predicate: 'finished early', collapseNoun: 'agents' }), world(80), st3);
  const mixed = dueRollups(st3, BURST_WINDOW_MS + 1);
  check('burst: disagreeing predicates fall back without claiming any one of them',
    mixed[0]?.title === '2 agents finished', mixed[0]?.title);

  const st4 = newGateState();
  admit(signal({ subject: 'x' }), world(0), st4);
  check('burst: a source with no collapse noun is never held',
    admit(signal({ subject: 'y', actor: 'Other' }), world(100), st4).deliver);

  const st5 = newGateState();
  admit(signal({ subject: 'p', collapseNoun: 'agents' }), world(0), st5);
  check('burst: a different kind opens its own bucket',
    admit(signal({ subject: 'q', actor: 'Q', kind: 'error', predicate: 'exited with an error', collapseNoun: 'agents' }), world(100), st5).deliver);
}


{
  check('expiry: an error stays up longest of the three that leave',
    ttlFor('error')! > ttlFor('completed')! && ttlFor('completed')! > ttlFor('info')!,
    `${ttlFor('error')} ${ttlFor('completed')} ${ttlFor('info')}`);
  check('expiry: every leaving kind has a real lifetime',
    (['error', 'completed', 'info'] as const).every((k) => (ttlFor(k) ?? 0) >= 5_000));

  const st = newGateState();
  for (let i = 0; i < 50; i += 1) {
    admit(signal({ subject: `s${i}`, actor: `A${i}` }), world(1_000), st);
    noteOwnAction(st, 'board', `t${i}`, 1_000);
  }
  check('expiry: bookkeeping is there while it is still useful', st.seen.size === 50 && st.ownActions.size === 50);
  prune(st, 1_000 + DEDUPE_MS * 4 + 1);
  check('expiry: dedupe entries are swept once they cannot matter', st.seen.size === 0, String(st.seen.size));
  prune(st, 1_000 + OWN_ACTION_MS * 4 + 1);
  check('expiry: own-action entries are swept too', st.ownActions.size === 0, String(st.ownActions.size));
}


{
  const st: GateState = newGateState();
  st.lastEmitAt = 10_000;
  check('spacing: an ordinary kind waits for its slot',
    nextEmitAt(st, 'completed', 10_100) === 10_000 + SPACING_MS, String(nextEmitAt(st, 'completed', 10_100)));
  check('spacing: it clears the store two second minimum, so nothing is dropped', SPACING_MS > 2_000);
  check('spacing: once the gap has passed there is no wait',
    nextEmitAt(st, 'completed', 20_000) === 20_000);
  check('spacing: a blocked question never waits',
    nextEmitAt(st, 'needs-input', 10_100) === 10_100);
}


{
  check('severity: a blocked question outranks everything',
    strongestKind(['info', 'completed', 'error', 'needs-input']) === 'needs-input');
  check('severity: an error outranks a completion', strongestKind(['completed', 'error', 'info']) === 'error');
  check('severity: nothing in, nothing out', strongestKind([]) === null);
}


{
  check('read: opening it reads it', readsOnTrigger('opened', false));
  check('read: resting the pointer on it reads it', readsOnTrigger('hovered', false));
  check('read: something already read is not read again',
    !readsOnTrigger('opened', true) && !readsOnTrigger('hovered', true));
  check('read: dismissing alone does not count as having read it',
    !readsOnTrigger('dismissed', false));
  check('read: the hover dwell outlasts a sweep and still feels instant',
    HOVER_READ_DWELL_MS >= 100 && HOVER_READ_DWELL_MS <= 250, String(HOVER_READ_DWELL_MS));

  const st = newGateState();
  const worker = (n: number) => signal({ subject: `r${n}`, actor: `Builder ${n}`, collapseNoun: 'agents' });
  const firstOut = admit(worker(1), world(0), st).deliver;
  admit(worker(2), world(100), st);
  admit(worker(3), world(200), st);
  admit(worker(4), world(300), st);
  const rolled = dueRollups(st, BURST_WINDOW_MS + 1);
  check('read: a burst of four becomes one delivered entry plus one roll-up',
    firstOut && rolled.length === 1, `${firstOut} ${rolled.length}`);
  check('read: the roll-up is one entry standing for the other three',
    rolled[0].count === 3, String(rolled[0]?.count));
  check('read: so the whole burst is cleared by reading two rows, not four',
    1 + (rolled[0].count) === 4);
}


{
  check('chime: there is one recipe per kind',
    (['completed', 'error', 'needs-input', 'info'] as const).every((k) => CHIME_RECIPE[k]?.length > 0));

  const done = CHIME_RECIPE.completed;
  const err = CHIME_RECIPE.error;
  const ask = CHIME_RECIPE['needs-input'];
  const info = CHIME_RECIPE.info;
  check('chime: completion rises and failure falls',
    done.every(v => v.endFrequency > v.frequency) && err.every(v => v.endFrequency < v.frequency));
  check('chime: request uses separate repeated taps',
    ask.length > 1 && ask[1].startOffsetMs > ask[0].durationMs && ask[0].frequency === ask[1].frequency);
  check('chime: information is quieter than an action signal',
    Math.max(...info.map(v => v.gain)) < Math.min(...[...done, ...err, ...ask].map(v => v.gain)));
  for (const kind of ['completed', 'error', 'needs-input', 'info'] as const) {
    check('chime: ' + kind + ' has a bounded audible score', CHIME_RECIPE[kind].every(v =>
      v.frequency >= 150 && v.endFrequency >= 150 && v.frequency < 2000 && v.endFrequency < 2000 &&
      v.durationMs >= 50 && v.durationMs < 500 && v.startOffsetMs >= 0 && v.gain > 0 && v.gain <= 0.5));
    check('chime: ' + kind + ' finishes before another is admitted', chimeDurationMs(kind) <= CHIME_MIN_GAP_MS);
  }
  check('chime: delivery spacing admits each notification', CHIME_MIN_GAP_MS < SPACING_MS);

  check('chime: a permission request is the question sound', kindOf('permission-request') === 'needs-input');
  check('chime: a failed build is the failure sound', kindOf('build-failed') === 'error');
  check('chime: a finished build and a finished agent sound the same',
    kindOf('build-complete') === 'completed' && kindOf('agent-complete') === 'completed');
  check('chime: an unknown type is information, never urgent',
    kindOf('some-extension-type') === 'info' && kindOf('news-update') === 'info');
}


{
  const mail = [
    { id: 'm1', fromAgentLabel: 'Builder 1', read: false },
    { id: 'm2', fromAgentLabel: 'Operator', read: false },
    { id: 'm3', fromAgentLabel: 'System', read: false },
    { id: 'm4', fromAgentLabel: 'Scout 1', read: true },
    { id: 'm5', fromAgentLabel: 'Coordinator 1', read: false },
  ];
  const unread = unreadFromAgents(mail, ['Operator', 'System']);
  check('glow: your own lines and the systems notes are not mail',
    unread.join(',') === 'm1,m5', unread.join(','));
  check('glow: mail already read does not light anything', !unread.includes('m4'));

  check('glow: unread mail with the chat closed lights the word',
    chatGlows(unread.length, false));
  check('glow: the same mail with the chat open lights nothing',
    !chatGlows(unread.length, true));
  check('glow: an empty inbox never glows, open or closed',
    !chatGlows(0, false) && !chatGlows(0, true));

  const afterOpening = mail.map((m) => (unread.includes(m.id) ? { ...m, read: true } : m));
  check('glow: entering the chat reads the mail and the glow goes out',
    !chatGlows(unreadFromAgents(afterOpening, ['Operator', 'System']).length, false));
}

{
  check('away: a window behind another one is away', isAway({ focused: false, visible: true }));
  check('away: a minimised window is away even when the OS still calls it focused',
    isAway({ focused: true, visible: false }));
  check('away: the window in front of you is not away', !isAway({ focused: true, visible: true }));
}

{
  const st = newGateState();
  const away = { focused: false, visible: true };
  const w = (now: number) => world(now, { isWatching: () => !isAway(away) });
  const mailFrom = (n: number) => signal({
    subject: `agent-${n}`,
    actor: `Builder ${n}`,
    predicate: swarmMailPhrase('worker_done')!.predicate,
    collapseNoun: 'agents',
  });

  let toTheOs = 0;
  for (let n = 1; n <= 4; n += 1) {
    if (admit(mailFrom(n), w(n * 200), st).deliver) toTheOs += 1;
  }
  check('away: four messages arriving together are not four OS notifications',
    toTheOs === 1, String(toTheOs));
  const rolled = dueRollups(st, 200 + BURST_WINDOW_MS + 1);
  toTheOs += rolled.length;
  check('away: the burst closes into one more line — two in all, never four',
    toTheOs === 2 && rolled[0]?.title === '3 agents finished',
    `${toTheOs} / ${rolled[0]?.title}`);
}

{
  const st = newGateState();
  const w = (now: number) => world(now);
  const target: NotifyTarget = { surface: 'swarm', entityId: 'b1', workspaceId: 'w1' };
  const mail = signal({
    subject: 'b1', actor: 'Builder 1', predicate: swarmMailPhrase('worker_done')!.predicate,
    body: 'Login form done, tests pass.', collapseNoun: 'agents', target,
  });
  const exited = signal({
    subject: 'b1', actor: 'Builder 1', predicate: swarmStatusPhrase('done')!.predicate,
    body: 'Swarm complete', collapseNoun: 'agents', target,
  });

  check('one agent: the mailbox report is delivered', admit(mail, w(0), st).deliver);
  check('one agent: the same agent exiting a second later is not a second line',
    reason(admit(exited, w(1_000), st)) === 'same-subject');

  const other = signal({
    subject: 'b2', actor: 'Builder 2', predicate: swarmStatusPhrase('done')!.predicate,
    collapseNoun: 'agents', target,
  });
  check('one agent: a different agent finishing is still gathered',
    reason(admit(other, w(1_500), st)) === 'collapsing');
  const rolled = dueRollups(st, BURST_WINDOW_MS + 1);
  check('one agent: the roll-up counts agents, not envelopes',
    rolled.length === 1 && rolled[0].title === 'Builder 2 finished',
    rolled.map((r) => r.title).join(' / '));

  const st2 = newGateState();
  for (let n = 1; n <= 3; n += 1) {
    const t: NotifyTarget = { surface: 'swarm', entityId: `b${n}`, workspaceId: 'w1' };
    admit(signal({ subject: `b${n}`, actor: `Builder ${n}`, predicate: 'finished', body: 'task done', collapseNoun: 'agents', target: t }), w(n * 100), st2);
    admit(signal({ subject: `b${n}`, actor: `Builder ${n}`, predicate: 'finished', body: 'exited', collapseNoun: 'agents', target: t }), w(n * 100 + 50), st2);
  }
  const burst = dueRollups(st2, BURST_WINDOW_MS + 500);
  check('one agent: six signals about three workers roll up as two, named once each',
    burst.length === 1 && burst[0].title === '2 agents finished' && burst[0].body === 'Builder 2, Builder 3',
    `${burst.length} / ${burst[0]?.title} / ${burst[0]?.body}`);
}

{
  const st = newGateState();
  const workers = signal({ subject: 'b1', actor: 'Builder 1', predicate: 'finished', collapseNoun: 'agents' });
  const complete = signal({
    subject: 'm9:mail', actor: 'Coordinator 1',
    predicate: swarmMailPhrase('swarm_complete')!.predicate,
  });
  check('swarm complete: a worker opens the roll-up', admit(workers, world(0), st).deliver);
  check('swarm complete: the coordinator is delivered on its own line, never held',
    admit(complete, world(500), st).deliver);
  check('swarm complete: and it is not in the bucket the workers roll up into',
    dueRollups(st, BURST_WINDOW_MS + 1).length === 0);
}

{
  const here: NotifyTarget = { surface: 'swarm', entityId: 'a1', workspaceId: 'w1' };
  const elsewhere: NotifyTarget = { surface: 'swarm', entityId: 'a9', workspaceId: 'w2' };

  check('workspace: a target in the open workspace is here', inOpenWorkspace(here, 'w1'));
  check('workspace: a target in another workspace is not', !inOpenWorkspace(elsewhere, 'w1'));
  check('workspace: a target that names no workspace never argues about it',
    inOpenWorkspace({ surface: 'board' }, 'w1') && inOpenWorkspace(undefined, null));

  const watching = (t: NotifyTarget | undefined): boolean =>
    t?.surface === 'swarm' && inOpenWorkspace(t, 'w1');
  const st = newGateState();
  check('workspace: the swarm you are looking at stays quiet',
    reason(admit(signal({ target: here }), world(0, { isWatching: watching }), st)) === 'looking-at-it');
  const st2 = newGateState();
  check('workspace: a swarm running in another workspace notifies',
    admit(signal({ subject: 'other', target: elsewhere }), world(0, { isWatching: watching }), st2).deliver);
}

{
  const mailHere: ReadableEntry = { notifySource: 'swarm', target: { surface: 'swarm', workspaceId: 'w1', messageId: 'm1' } };
  const mailThere: ReadableEntry = { notifySource: 'swarm', target: { surface: 'swarm', workspaceId: 'w2', messageId: 'm2' } };
  const crashedHere: ReadableEntry = { notifySource: 'swarm', target: { surface: 'swarm', workspaceId: 'w1', entityId: 'b1' } };
  const emulator: ReadableEntry = { notifySource: 'emulator', target: { surface: 'emulator' } };
  const alreadyRead: ReadableEntry = { read: true, notifySource: 'swarm', target: { surface: 'swarm', workspaceId: 'w1', messageId: 'm3' } };
  const spaceThere: ReadableEntry = { notifySource: 'space', target: { surface: 'space', sessionId: 's1', workspaceId: 'w2' } };

  check('opening the panel: the mail is read by it',
    readsOnOpening({ what: 'notifications' }, mailHere));
  check('opening the panel: the agent that exited with an error is NOT',
    !readsOnOpening({ what: 'notifications' }, crashedHere));
  check('opening the panel: it does not empty the whole badge',
    !readsOnOpening({ what: 'notifications' }, emulator));
  check('opening the panel: something already read is not read twice',
    !readsOnOpening({ what: 'notifications' }, alreadyRead));

  check('entering the chat: this swarms mail is read',
    readsOnOpening({ what: 'swarm-chat', workspaceId: 'w1' }, mailHere));
  check('entering the chat: another workspaces mail is not',
    !readsOnOpening({ what: 'swarm-chat', workspaceId: 'w1' }, mailThere));
  check('entering the chat: this swarms own failures keep their unread',
    !readsOnOpening({ what: 'swarm-chat', workspaceId: 'w1' }, crashedHere));
  check('entering the chat: nothing outside the swarm is touched',
    !readsOnOpening({ what: 'swarm-chat', workspaceId: 'w1' }, emulator));

  check('opening a workspace: everything that happened in it is read at once',
    readsOnOpening({ what: 'workspace', workspaceId: 'w2' }, mailThere)
      && readsOnOpening({ what: 'workspace', workspaceId: 'w2' }, spaceThere));
  check('opening a workspace: the one you came from keeps its unread',
    !readsOnOpening({ what: 'workspace', workspaceId: 'w2' }, mailHere)
      && !readsOnOpening({ what: 'workspace', workspaceId: 'w2' }, crashedHere));
}


{
  const sources: NotifySource[] = ['swarm', 'space', 'board', 'emulator'];
  const st = newGateState();
  const seen = sources.filter((source, i) =>
    admit(signal({ source, subject: `x${i}` }), world(i * 10_000), st).deliver);
  check('every source can raise a notification', seen.length === 4, seen.join(','));
}

{
  const read = (...p: string[]): string => readFileSync(join(__dirname, '..', ...p), 'utf8');
  const centre = read('src', 'renderer', 'lib', 'notify', 'centre.ts');
  const view = read('src', 'renderer', 'components', 'swarm', 'SwarmView.tsx');
  const header = read('src', 'renderer', 'components', 'swarm', 'SwarmHeader.tsx');
  const topbar = read('src', 'renderer', 'components', 'layout', 'TopBar.tsx');

  const wiring = centre.slice(centre.indexOf('export function wireWorkspaceReads'));
  check('wiring: opening a workspace watches the swarm panels own id',
    wiring.includes('useSwarmStore.subscribe'));
  check('wiring: and the workspace switch the rest of the app makes',
    wiring.includes('useEnhancedWorkspaceStore.subscribe'),
    'markReadOn({what:"workspace"}) never fires without this — App.tsx never touches the swarm store');
  const index = read('src', 'renderer', 'lib', 'notify', 'index.ts');
  const app = read('src', 'renderer', 'App.tsx');
  check('wiring: and the workspace reads are actually switched on at startup',
    /parts[\s\S]{0,600}wireWorkspaceReads\(\)/.test(index) && app.includes('startNotifications()'),
    'wireWorkspaceReads must be in startNotifications\'s parts, and App must call it');

  check('wiring: coming back to the window re-reads the open chat',
    view.includes('onWindowStateChange('),
    'onWindowStateChange had no call site anywhere in src/renderer');
  check('wiring: the chat reads even when the panel is torn off into its own window',
    view.includes('allowFloating: true'));

  check('wiring: the row of views is drawn from chatGlows',
    header.includes('chatGlows(unread, p.activePanel === t.key)')
    && !header.includes('chatUnread > 0 &&') && !header.includes('memoryUnread > 0 &&'));
  check('wiring: and it lights Memory as well as Chat',
    header.includes("t.key === 'messages' || t.key === 'memory'"));
  check('wiring: the count it reads is the chat\'s own, the one the view clears',
    view.includes('chatUnread={chatUnread} memoryUnread={memoryUnread}'));
  check('the row of views offers Memory at all',
    /\{ key: 'memory', label: 'Memory' \}/.test(header));

  const opener = topbar.slice(topbar.indexOf('const openNotifPanel'), topbar.indexOf('const openNotifPanel') + 400);
  check('wiring: the bell reads the mail outside the state updater',
    opener.includes('markReadOn(') && !/setShowNotifPanel\(\(prev\)[\s\S]*markReadOn/.test(opener),
    'a side effect inside a setState updater runs in the render phase');

  const styles = ['swarm-styles.css', 'swarm-launch.css'].map(f => read('src', 'renderer', 'components', 'swarm', f)).join('');
  const themes = read('src', 'renderer', 'styles', 'themes.css');
  const cssRule = (css: string, selector: string): string => {
    const escaped = selector.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
    return new RegExp('^\\s*' + escaped + '\\s*\\{([^{}]*)\\}', 'm').exec(css)?.[1] ?? '';
  };
  check('CSS lookup ignores a selector mentioned in a preceding media selector list',
    cssRule('@media (prefers-reduced-motion: reduce) { .ssv-view.has-mail::after { animation: none; } }\n.ssv-view.has-mail:not(.is-on) { color: var(--accent); }', '.ssv-view.has-mail:not(.is-on)').trim() === 'color: var(--accent);');
  for (const [what, sel] of [['row of views', '.ssv-view']] as const) {
    const unread = cssRule(styles, sel + '.has-mail:not(.is-on)');
    const selected = cssRule(styles, sel + '.is-on');
    const dot = cssRule(styles, sel + '.has-mail::after');
    check('the unread word in the ' + what + ' stands out without changing the selected rule',
      unread.includes('color: var(--text-accent)') && !/box-shadow|text-shadow/.test(unread), unread);
    check('the selected ' + what + ' keeps its primary ink and stands raised, unlike an unread one',
      selected.includes('color: var(--text-primary)') && selected.includes('background: var(--bg-surface') && !unread.includes('background'), selected);
    check('the unread ' + what + ' has an accent dot with exactly one arrival pulse',
      dot.includes("content: ''") && dot.includes('width: 6px') && dot.includes('height: 6px') && dot.includes('border-radius: 50%') && dot.includes('background: var(--accent)') && /animation: ssv-tab-new \d+ms var\(--ease-out\) 1;/.test(dot), dot);
    check('the unread dot in the ' + what + ' can coexist with the selected state',
      dot.length > 0 && !cssRule(styles, sel + '.has-mail.is-on::after').includes('display: none'));
  }
  check('unread arrival dots respect reduced motion',
    /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.ssv-view\.has-mail::after\s*\{\s*animation: none;\s*\}/.test(styles));
  check('the accent-as-ink token is gone rather than tuned a third time',
    !themes.includes('--accent-ink:') && !styles.includes('var(--accent-ink'));
}

console.log(failed === 0 ? '\ncheck-notify: OK' : `\ncheck-notify: ${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
