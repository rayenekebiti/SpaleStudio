import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HOOK_ADDONS, type HookAddonSnapshot } from '../../../shared/addons';
import { AGENT_CLIS } from '../../../shared/agent-clis';
import type { TerminalSession } from '../../../shared/types';
import { agendaGroups, plainFailure, summaryWords } from './agenda';
import type { Routine } from './cadence';
import { dropFollowUp, setFollowUp, settleFollowUp, useFollowUps } from './follow-ups';
import {
  RESULTS_KEPT, RESULT_MAX, RUNS_KEPT, TEXT_ROOM, UNREAD_KEPT, awaitsReport, boundRuns, endRun, forgetRuns, holdRun, markReviewed,
  isForgotten, markDelivered, noteHeard, noteReport, observeSchedule, openRun, pinRun, recordRun, removeRun, runsFor, useRunLog, type RunLine, type RunRecord,
} from './run-log';
import {
  OPEN_TURN_MS, QUIET_AFTER_MS, UNCHECKED_MAX, UNCHECKED_WORDS, agentFace, canMarkReviewed, cliSignal, excerpt, handTurnAfter, hearingLine, hearingOrder, hookVerdict, lastAgentMailAt, lineWords, needsReview,
  promptBehind, resultNote, resultTitle, runPhase, signalNote, spentEnd, swarmAlive, swarmVerdict, terminalAlive, terminalOpen, uncheckedRun, waitingRuns, workingRun, type RunPhase,
} from './run-signal';
import { OPERATOR_LABEL, type SwarmMessage, type SwarmRecord } from '../../lib/swarm/types';


const now = 1_800_000_000_000;

const routine = (patch: Partial<Routine> = {}): Routine => ({
  id: 'r', name: 'Morning sweep', prompt: 'Keep the repo tidy.',
  cadence: { kind: 'clock', hour: 9, minute: 0, weekdays: null },
  enabled: true,
  target: { kind: 'space', cli: 'claude', cwd: 'D:/fixture', label: 'Claude · fixture' },
  createdAtMs: 1, nextRunAtMs: now + 3_600_000, lastRunAtMs: now - 60_000, lastSessionId: null, lastError: null, pendingRunId: null,
  ...patch,
});

const line = (patch: Partial<RunLine> = {}): RunLine => ({
  id: 'run', routineId: 'r', outcome: 'sent', atMs: now - 60_000, sentence: null, sessionId: 't7',
  targetLabel: 'Claude · fixture', workspaceId: null, signal: 'hook', archiveId: 'a1', ...patch,
});

const finished = { kind: 'finished', atMs: now - 30_000, text: 'Found **two** stale branches.\nThe rest is clean.' } as const;


const snapshot = (rows: Record<string, 'current' | 'outdated' | 'missing'>, patch: Partial<HookAddonSnapshot> = {}): HookAddonSnapshot => ({
  schema: 1, bundleRevision: 'x', available: true, nodeAvailable: true, listener: { listening: true },
  providers: HOOK_ADDONS.map((row) => ({
    id: row.id, name: row.name, cliAvailable: true, configuration: rows[row.id] ?? 'missing', state: rows[row.id] ?? 'missing', capabilities: [],
  })),
  ...patch,
});

const hooked = HOOK_ADDONS.map((row) => row.id as string).sort();
assert.deepEqual(hooked, ['antigravity', 'claude', 'codex', 'copilot', 'cursor', 'droid', 'kimi', 'opencode']);
const silent = AGENT_CLIS.map((c) => c.id).filter((id) => !hooked.includes(id)).sort();
assert.deepEqual(silent, ['aider', 'cline', 'gemini', 'grok-build', 'qwen-coder'], 'these five have no adapter at all');
for (const id of silent) {
  assert.equal(cliSignal(id, snapshot({})), 'none');
  assert.equal(cliSignal(id, null), 'none', 'status that cannot be read does not invent an adapter');
}
assert.equal(cliSignal('claude', snapshot({ claude: 'current' })), 'hook');
assert.equal(cliSignal('claude', snapshot({ claude: 'outdated' })), 'hook', 'an older hook still reports');
assert.equal(cliSignal('claude', snapshot({})), 'off');
assert.equal(cliSignal('claude', snapshot({ claude: 'current' }, { listener: { listening: false } })), 'off', 'nothing is listening');
assert.equal(cliSignal('claude', snapshot({ claude: 'current' }, { nodeAvailable: false })), 'off', 'the relay cannot run');
assert.equal(cliSignal('claude', null), 'hook', 'unread status is not news the hook is off');
assert.equal(cliSignal('claude', { ...snapshot({}), available: false }), 'hook');

assert.equal(signalNote('hook', 'Claude'), null);
assert.equal(signalNote('mail', 'Core'), null);
assert.match(signalNote('none', 'Aider') ?? '', /^Aider does not report/);
assert.match(signalNote('off', 'Claude') ?? '', /hook is off.*Addons/);


const session = { archiveId: 'a1', isActive: true };
const stop = (patch: Record<string, unknown> = {}) => ({
  hook_event_name: 'Stop', session_id: 'native-1', spale_archive_id: 'a1', cli: 'claude', last_assistant_message: 'Done.', ...patch,
});
const verdict = (event: Record<string, unknown>, patch: Partial<Parameters<typeof hookVerdict>[0]> = {}) => hookVerdict({
  run: { archiveId: 'a1', nativeId: null }, session, provider: 'claude', event, nowMs: now, ...patch,
});

assert.deepEqual(verdict(stop()), { pin: 'native-1', end: { kind: 'finished', atMs: now, text: 'Done.' } }, 'a Stop finishes the run with its last words');
assert.deepEqual(verdict(stop({ last_assistant_message: undefined }))?.end, { kind: 'finished', atMs: now, text: null }, 'a Stop with no text still finishes');
assert.equal(verdict(stop({ last_assistant_message: '   ' }))?.end?.text, null);

assert.equal(verdict(stop(), { session: undefined }), null, 'no terminal');
assert.equal(verdict(stop(), { session: { ...session, isActive: false } }), null, 'a dead terminal');
assert.equal(verdict(stop(), { session: { ...session, runtimeState: 'shell' } }), null, 'the CLI has left, a shell remains');
assert.equal(verdict(stop(), { session: { ...session, runtimeState: 'ended' } }), null);
assert.equal(verdict(stop({ spale_archive_id: 'a2' })), null, 'another generation of the terminal');
assert.equal(verdict(stop(), { run: { archiveId: 'older', nativeId: null } }), null, 'a terminal id that came round again');
assert.equal(verdict(stop(), { run: { archiveId: null, nativeId: null } }), null, 'a line that cannot name its generation takes nobody else\'s report');
assert.equal(verdict(stop(), { session: { isActive: true } }), null, 'no generation to compare against');
assert.equal(verdict(stop({ parent_session_id: 'parent' })), null, 'a child session');
assert.equal(verdict(stop({ cli: 'codex' })), null, 'another CLI started inside the tile');
assert.equal(verdict(stop(), { provider: undefined }), null);
assert.equal(verdict(stop({ session_id: '' })), null, 'a report with no conversation');
assert.equal(verdict(stop({ session_id: 'bad\nid' })), null);
assert.equal(verdict(stop(), { run: { archiveId: 'a1', nativeId: 'native-2' } }), null, 'a nested conversation');
assert.equal(verdict({ ...stop(), hook_event_name: 'PreToolUse' }), null, 'a tool call says nothing about the end');
assert.equal(verdict({ ...stop(), hook_event_name: 'Notification' }), null);

for (const hook_event_name of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']) {
  assert.deepEqual(verdict(promptBehind({ ...stop(), hook_event_name })), { pin: 'native-1', turnAtMs: now }, hook_event_name);
}
const toolCall = { ...stop(), hook_event_name: 'PreToolUse', tool_name: 'Bash' };
assert.equal(verdict(promptBehind(toolCall), { run: { archiveId: 'a1', nativeId: 'native-1', turnAtMs: 1 } }), null, 'a turn already known has nothing to learn');
assert.equal(verdict(promptBehind({ ...toolCall, parent_session_id: 'parent' })), null, 'a child session is not this run');
assert.equal(verdict(promptBehind({ ...toolCall, cli: 'codex' })), null, 'nor is another CLI started inside the tile');
assert.equal(verdict(promptBehind({ ...toolCall, session_id: 'native-2' }), { run: { archiveId: 'a1', nativeId: 'native-1' } }), null, 'nor a nested conversation');
assert.equal(promptBehind(stop()).hook_event_name, 'Stop', 'an end stays an end');
assert.equal(promptBehind({ ...stop(), hook_event_name: 'Notification' }).hook_event_name, 'Notification');

assert.ok(verdict(stop({ cli: undefined }))?.end);
assert.ok(verdict(stop({ cli: undefined, agent: 'claude' }))?.end);

assert.deepEqual(verdict({ ...stop(), hook_event_name: 'UserPromptSubmit' }), { pin: 'native-1', turnAtMs: now }, 'a prompt names the conversation and begins the turn');
assert.deepEqual(verdict({ ...stop(), hook_event_name: 'SessionStart' }), { pin: 'native-1' });
assert.deepEqual(verdict({ ...stop(), hook_event_name: 'UserPromptSubmit' }, { run: { archiveId: 'a1', nativeId: 'native-1' } }), { turnAtMs: now }, 'a conversation known from its start still has its turn to begin');
assert.equal(verdict({ ...stop(), hook_event_name: 'UserPromptSubmit' }, { run: { archiveId: 'a1', nativeId: 'native-1', turnAtMs: 1 } }), null, 'nothing to learn twice');
assert.equal(verdict({ ...stop(), hook_event_name: 'SessionStart' }, { run: { archiveId: 'a1', nativeId: 'native-1' } }), null);

assert.deepEqual(verdict({ ...stop(), hook_event_name: 'Interrupt' })?.end, { kind: 'stopped', atMs: now, text: 'The turn was interrupted.' });
assert.equal(verdict(stop({ is_interrupt: true }))?.end?.kind, 'stopped');
assert.equal(verdict({ ...stop(), hook_event_name: 'StopFailure', reason: 'Out of credit.' })?.end?.text, 'Out of credit.');
assert.equal(verdict({ ...stop(), hook_event_name: 'StopFailure', message: 'Rate limited.' })?.end?.text, 'Rate limited.');
assert.match(verdict({ ...stop(), hook_event_name: 'StopFailure' })?.end?.text ?? '', /stopped before completing/);
assert.match(verdict({ ...stop(), hook_event_name: 'SessionEnd' })?.end?.text ?? '', /ended before it reported/);
for (const status of ['completed', 'complete', 'success', 'succeeded']) assert.equal(verdict(stop({ status }))?.end?.kind, 'finished', status);
assert.equal(verdict(stop({ status: 'aborted' }))?.end?.kind, 'stopped');
assert.equal(verdict(stop({ stop_hook_active: true }))?.end, undefined, 'another hook kept the turn going');

const opencode = { provider: 'opencode' };
assert.equal(verdict(stop({ cli: 'opencode' }), opencode), null, 'a Stop with no prompt on record proves nothing');
assert.equal(verdict(stop({ cli: 'opencode' }), { ...opencode, run: { archiveId: 'a1', nativeId: 'native-1' } })?.end?.kind, 'finished', 'after the prompt it does');

assert.deepEqual(verdict({ ...stop(), hook_event_name: 'AgentResponse', turn_id: 'g1', last_assistant_message: 'Text.' })?.response, { turn: 'g1', text: 'Text.' });
const held = { turn: 'g1', text: 'Held text.' };
assert.equal(verdict(stop({ turn_id: 'g1', last_assistant_message: undefined }), { response: held })?.end?.text, 'Held text.');
assert.equal(verdict(stop({ turn_id: 'g2', last_assistant_message: undefined }), { response: held })?.end?.text, null, 'held text of another turn');
assert.equal(verdict(stop({ turn_id: 'g1' }), { response: held })?.end?.text, 'Done.', 'its own words win');

const clipped = 'r'.repeat(RESULT_MAX);
assert.ok(verdict(stop({ last_assistant_message: clipped }))?.end?.cut, 'a report at the relay limit was cut on its way');
assert.ok(verdict(stop({ last_assistant_message: `${'r'.repeat(RESULT_MAX - 1)} ` }))?.end?.cut, 'also when the cut fell on a space the trim takes off');
assert.equal(verdict(stop({ last_assistant_message: 'r'.repeat(RESULT_MAX - 1) }))?.end?.cut, undefined, 'one character short of it is whole');
const talking = { ...opencode, run: { archiveId: 'a1', nativeId: 'native-1' } };
assert.ok(verdict(stop({ cli: 'opencode', last_assistant_message: 'r'.repeat(4096) }), talking)?.end?.cut, 'the OpenCode plugin stops sooner');
assert.equal(verdict(stop({ last_assistant_message: 'r'.repeat(4096) }))?.end?.cut, undefined, 'and that length means nothing from any other CLI');
const heldCut = verdict({ ...stop(), hook_event_name: 'AgentResponse', turn_id: 'g3', last_assistant_message: clipped })?.response;
assert.ok(heldCut?.cut, 'text sent apart from its Stop is measured too');
assert.ok(verdict(stop({ turn_id: 'g3', last_assistant_message: undefined }), { response: heldCut })?.end?.cut, 'and the Stop carries it');
assert.equal(verdict(stop({ turn_id: 'g3', last_assistant_message: 'Short.' }), { response: heldCut })?.end?.cut, undefined, 'its own whole words win');

const heard = (lines: RunLine[], name: string, patch: Record<string, unknown> = {}, handTurn: string | null = null) => (
  hearingLine(lines, { hook_event_name: name, session_id: 'conv', ...patch }, handTurn)?.id ?? null
);
const ask = (id: string, words: string, patch: Partial<RunLine> = {}) => line({ id, asked: words, atMs: now - 1000, ...patch });
const quietRun = line({ id: 'quiet', atMs: now - QUIET_AFTER_MS * 2, nativeId: 'conv', turnAtMs: now - QUIET_AFTER_MS * 2 });
const answered = line({ id: 'answered', nativeId: 'conv', turnAtMs: now - 50_000, end: finished });

const quietThenAsked = [quietRun, ask('asked', 'Second question.')];
assert.equal(heard(quietThenAsked, 'Stop'), 'quiet', 'until the follow-up has begun, an end is the turn already going');
assert.equal(heard(quietThenAsked, 'UserPromptSubmit', { prompt: 'Second question.' }), 'asked', 'a prompt goes to the follow-up that typed it');
const askedInTurn = [quietRun, ask('asked', 'Second question.', { nativeId: 'conv', turnAtMs: now - 500 })];
assert.equal(heard(askedInTurn, 'Stop'), 'asked', 'and the end goes to the newest turn, past the run still open behind it');
assert.equal(heard(askedInTurn, 'Interrupt'), 'asked');
assert.equal(heard(askedInTurn, 'SessionEnd'), 'asked');

assert.equal(heard(quietThenAsked, 'UserPromptSubmit', { session_id: 'conv-new' }), 'asked', 'a pin on the quiet run refuses this, not the follow-up');
assert.equal(heard([quietRun, ask('asked', 'Again.', { nativeId: 'conv-new', turnAtMs: now - 500 })], 'Stop', { session_id: 'conv-new' }), 'asked');
assert.equal(heard([quietRun, ask('asked', 'Again.', { nativeId: 'conv-new', turnAtMs: now - 500 })], 'Stop', { session_id: 'conv' }), 'quiet', 'each end stays with its own conversation');

const handTurn = [answered, ask('asked', 'From the sheet.')];
assert.equal(heard(handTurn, 'UserPromptSubmit', { prompt: 'typed by hand' }), null, 'words nobody here typed');
assert.equal(heard(handTurn, 'Stop', {}, 'conv'), null, 'and its end does not become the result of a follow-up still waiting');
assert.equal(heard(handTurn, 'SessionEnd', {}, 'conv'), null);
assert.equal(heard(handTurn, 'Stop', { session_id: 'nested' }, 'conv'), null, 'nor does the end of a CLI started inside it');
assert.equal(heard(handTurn, 'UserPromptSubmit', { prompt: 'From the sheet.' }, 'conv'), 'asked', 'the follow-up still hears its own turn begin');
assert.equal(heard(handTurn, 'Stop'), null, 'where this terminal reports prompts, a follow-up answers for its own turn and no other');
const noPrompts = [line({ id: 'answered', nativeId: 'conv', end: finished }), ask('asked', 'From the sheet.')];
assert.equal(heard(noPrompts, 'Stop'), 'asked', 'where it has never reported one, the next end is the only thing that can be heard');

const typing = ask('going', 'On its way.', { typing: true });
assert.equal(heard([typing], 'Stop'), null, 'an end that lands while it is being typed is not its own');
assert.equal(heard([answered, typing], 'Stop'), null);
assert.equal(heard([typing], 'Stop', {}, 'nested'), null);
assert.equal(heard([typing], 'UserPromptSubmit'), null, 'nor is a prompt with no words');
assert.equal(heard([typing], 'UserPromptSubmit', { prompt: 'typed by hand' }), null);
assert.equal(heard([typing], 'UserPromptSubmit', { prompt: 'On its way.' }), 'going', 'its own words prove it went in, however the line was told');
assert.equal(heard([ask('landed', 'On its way.', { typing: true, nativeId: 'conv', turnAtMs: now - 500 })], 'Stop'), 'landed', 'and once they have, it hears its end');
assert.equal(heard([quietRun, typing], 'Stop'), 'quiet', 'the turn already going is the quiet run\'s own');
const typedLine = ask('typed', 'Delivered.');
assert.equal(heard([answered, typedLine], 'UserPromptSubmit', { prompt: 'typed by hand' }), null, 'a hand turn after delivery is not it');
assert.equal(heard([answered, typedLine], 'Stop', {}, 'conv'), null, 'nor its end');
assert.equal(heard([answered, typedLine], 'Stop'), null, 'not even once a reload has lost track of that hand turn');
assert.equal(heard([answered, typedLine], 'UserPromptSubmit', { prompt: 'Delivered.' }), 'typed', 'its own prompt is');
assert.equal(heard([answered, { ...typedLine, nativeId: 'conv', turnAtMs: now - 100 }], 'Stop'), 'typed', 'and the end after that prompt');
assert.equal(heard([quietRun], 'Stop', {}, 'conv'), null, 'a hand turn in that conversation is not the quiet run ending');
assert.equal(heard([quietRun], 'Stop', {}, 'nested'), 'quiet', 'a hand turn elsewhere does not stop a run hearing its own end');

const prompted = (prompt: string) => ({ hook_event_name: 'UserPromptSubmit', session_id: 'conv', prompt });
const turnEnd = (name = 'Stop', patch: Record<string, unknown> = {}) => ({ hook_event_name: name, session_id: 'conv', ...patch });
assert.equal(handTurnAfter(null, prompted('typed by hand'), false), 'conv', 'a prompt no line took begins one');
assert.equal(handTurnAfter('conv', prompted('From the sheet.'), true), null, 'a prompt a line took ends it');
assert.equal(handTurnAfter('conv', turnEnd(), false), null, 'and so does its end');
for (const name of ['StopFailure', 'Interrupt', 'SessionEnd']) assert.equal(handTurnAfter('conv', turnEnd(name), false), null, name);
assert.equal(handTurnAfter('conv', turnEnd('Stop', { stop_hook_active: true }), false), 'conv', 'a hook kept that turn going');
assert.equal(handTurnAfter('conv', turnEnd('Stop', { session_id: 'nested' }), false), 'conv', 'the end of another conversation is not its end');
assert.equal(handTurnAfter('conv', turnEnd('PreToolUse'), false), 'conv');
assert.equal(handTurnAfter(null, { hook_event_name: 'UserPromptSubmit', session_id: '' }, false), null, 'no conversation, nothing to hold');

const asked = (prompt: string, words = 'Fix the\nauth import.') => heard([ask('asked', words)], 'UserPromptSubmit', { prompt });
assert.equal(asked('Fix the auth   import.\n'), 'asked', 'space is not part of what was asked');
assert.equal(asked('<context>x</context> Fix the auth import.'), 'asked', 'a CLI may wrap the prompt');
assert.equal(asked('Fix the auth import, please'), null, 'other words are not it');
assert.equal(heard([ask('asked', 'r'.repeat(240))], 'UserPromptSubmit', { prompt: 'r'.repeat(4000) }), 'asked', 'a line keeps only the start of a long one');
assert.equal(heard([ask('later', 'Yes.', { atMs: now - 500 }), ask('sooner', 'Yes.', { atMs: now - 900 })], 'UserPromptSubmit', { prompt: 'Yes.' }), 'sooner', 'two of the same words, in the order they were sent');
assert.equal(heard([ask('asked', 'Next.')], 'UserPromptSubmit'), 'asked', 'a CLI that sends no words');

const fresh = line({ id: 'fresh' });
assert.equal(heard([fresh], 'SessionStart'), 'fresh');
assert.equal(heard([fresh], 'UserPromptSubmit', { prompt: 'Keep the repo tidy.' }), 'fresh', 'its brief is not kept on the line, and nobody else is waiting');
assert.equal(heard([line({ id: 'pinned', nativeId: 'conv' })], 'SessionStart'), null, 'nothing to learn twice');
assert.equal(heard([ask('asked', 'Next.')], 'SessionStart', { session_id: 'nested' }), null, 'a CLI started inside a turn does not claim a follow-up');
assert.equal(heard([quietRun], 'UserPromptSubmit', { prompt: 'typed by hand' }), null, 'a run has one brief');
assert.equal(heard([quietRun, ask('asked', 'Next.')], 'Stop', { session_id: 'nested' }), null, 'a nested conversation ends nothing');
assert.equal(heard([answered], 'Stop'), null, 'nothing open');

const noTurn = (id: string, patch: Partial<RunLine> = {}) => line({ id, turnAtMs: undefined, ...patch });
assert.equal(heard([fresh], 'Stop'), 'fresh', 'a line alone hears its end');
assert.equal(heard([noTurn('old', { atMs: now - 2000 }), noTurn('new', { atMs: now - 1000 })], 'Stop'), 'old', 'the oldest hears first');
assert.equal(heard([noTurn('old', { atMs: now - QUIET_AFTER_MS - 2000, nativeId: 'conv' }), noTurn('new', { atMs: now - 1000 })], 'Stop'), 'new', 'past a run that had gone quiet when the next was sent');
assert.equal(heard([noTurn('old', { atMs: now - 2000, end: finished, nativeId: 'conv' }), noTurn('new', { atMs: now - 1000 })], 'Stop'), 'new', 'an ended line is out of it');
assert.equal(heard([noTurn('old', { atMs: now - 2000, nativeId: 'conv', reviewedAtMs: now }), noTurn('new', { atMs: now - 1000 })], 'Stop'), 'new', 'as is one the owner let go of');
assert.equal(heard([noTurn('old', { atMs: now - 2000, nativeId: 'other' })], 'Stop'), null, 'a pin still refuses');


const coordinator = { label: 'Coordinator', role: 'coordinator', sessionId: 't1' };
const builder = { label: 'Builder 1', role: 'builder', sessionId: 't2' };
const mail = (patch: Partial<SwarmMessage>): SwarmMessage => ({
  id: 'm', workspaceId: 'w', fromAgentId: 'x', fromAgentLabel: 'Coordinator', toAgentLabel: '@all', content: 'All done.', timestamp: now, type: 'swarm_complete', read: false, ...patch,
});
const swarm = (messages: SwarmMessage[], patch: Partial<SwarmRecord> = {}) => ({
  messages, agents: [coordinator, builder], status: 'active', completedAt: undefined, ...patch,
}) as unknown as Pick<SwarmRecord, 'messages' | 'agents' | 'status' | 'completedAt'>;
const sent = { atMs: now - 60_000 };

assert.deepEqual(swarmVerdict(sent, swarm([mail({})])), { end: { kind: 'finished', atMs: now, text: 'All done.', from: 'Coordinator' } });
assert.equal(swarmVerdict(sent, swarm([])), null, 'quiet mail says nothing');
assert.equal(swarmVerdict(sent, swarm([mail({ timestamp: now - 120_000 })])), null, 'an earlier run was completed, not this one');
assert.equal(swarmVerdict({ atMs: 5999 }, swarm([mail({ timestamp: 5000 })]))?.end?.kind, 'finished', 'mail is stamped to the second');
assert.equal(swarmVerdict(sent, swarm([mail({ unverified: true })])), null, 'unverified mail is shown, never acted on');
assert.equal(swarmVerdict(sent, swarm([mail({ fromAgentLabel: 'Builder 1' })])), null, 'a worker cannot finish a coordinated mission');
assert.equal(swarmVerdict(sent, swarm([mail({ fromAgentLabel: 'Builder 1' })], { agents: [builder, { label: 'Reviewer 1', role: 'reviewer' }] } as never))?.end?.kind, 'finished', 'in a pair either agent can');
assert.equal(swarmVerdict(sent, swarm([mail({ fromAgentLabel: '@operator', type: 'message', toAgentLabel: '@all' })])), null, 'the owner speaking is not news');
assert.equal(swarmVerdict(sent, swarm([mail({ fromAgentLabel: 'SpaleStudio', type: 'status' })])), null);

const report = swarmVerdict(sent, swarm([mail({ type: 'message', toAgentLabel: '@operator', content: 'Halfway.', timestamp: now - 2000 }), mail({ type: 'escalation', toAgentLabel: '@operator', content: 'Which branch?', timestamp: now - 1000 })]));
assert.deepEqual(report, { report: { atMs: now - 1000, text: 'Which branch?', from: 'Coordinator' } }, 'the newest report to the owner, and the run goes on');
assert.equal(swarmVerdict(sent, swarm([mail({ type: 'worker_done', toAgentLabel: 'Coordinator' })])), null, 'worker reports stay in the swarm');
assert.equal(swarmVerdict(sent, swarm([mail({ type: 'message', toAgentLabel: 'Builder 1' })])), null, 'mail between agents');

assert.equal(swarmVerdict(sent, swarm([], { status: 'completed', completedAt: now }))?.end?.kind, 'finished', 'a mission completed some other way');
assert.equal(swarmVerdict(sent, swarm([], { status: 'completed', completedAt: now - 300_000 })), null, 'an earlier mission');
assert.equal(swarmVerdict(sent, swarm([mail({ type: 'message', toAgentLabel: '@operator', content: 'Report.' })], { status: 'completed', completedAt: now }))?.end?.text, 'Report.');

const firstMail = mail({ content: 'First job closed.', timestamp: now + 5000 });
const firstEnd = swarmVerdict({ atMs: now }, swarm([firstMail]))?.end;
assert.equal(firstEnd?.text, 'First job closed.');
const second = { id: 'b', atMs: now + 1000 };
const taken = spentEnd(second, [{ id: 'a', end: firstEnd }, { id: 'b' }]);
assert.equal(taken, firstEnd, 'an end taken since this run was sent is spoken for');
assert.equal(swarmVerdict(second, swarm([firstMail]), taken), null, 'and it does not end a second run');
assert.equal(spentEnd(second, [{ id: 'b', end: firstEnd }]), null, 'a run does not spend its own end');
assert.equal(spentEnd({ id: 'b', atMs: now + 9000 }, [{ id: 'a', end: firstEnd }]), null, 'an end from before this run was sent says nothing about it');
const copy = mail({ toAgentLabel: '@operator', content: 'First job closed.', timestamp: now + 7000 });
assert.equal(swarmVerdict(second, swarm([firstMail, copy]), taken), null, 'the copy of a completion to the owner is the same completion');
const nextMail = mail({ content: 'Second job closed.', timestamp: now + 9000 });
assert.equal(swarmVerdict(second, swarm([firstMail, nextMail]), taken)?.end?.text, 'Second job closed.', 'its own completion still ends it');
assert.equal(swarmVerdict(second, swarm([firstMail], { status: 'completed', completedAt: now + 5300 }), taken), null, 'the status that completion set is spent with it');

const justBefore = mail({ id: 'older', content: 'The last mission closed.', timestamp: 5000 });
assert.equal(swarmVerdict({ atMs: 5900, mailMark: 'older' }, swarm([justBefore])), null, 'a completion from just before the run does not end it');
assert.equal(swarmVerdict({ atMs: 5900, mailMark: 'older' }, swarm([justBefore, mail({ id: 'mine', content: 'Done.', timestamp: 6000 })]))?.end?.text, 'Done.', 'its own completion still does');
assert.equal(swarmVerdict({ atMs: 5000, mailMark: 'older' }, swarm([justBefore]))?.end, undefined, 'the mark holds even on the same stamp as the send');
assert.equal(swarmVerdict({ atMs: 5900, mailMark: 'older' }, swarm([justBefore, mail({ id: 'mine', content: 'Quick.', timestamp: 5000 })]))?.end?.text, 'Quick.', 'mail after the mark counts, even on the same stamp');
assert.equal(swarmVerdict({ atMs: 5900, mailMark: null }, swarm([mail({ id: 'first', content: 'First mail.', timestamp: 5000 })]))?.end?.text, 'First mail.', 'with nothing in the store at the send, the second stays open');
assert.equal(swarmVerdict({ atMs: 5900, mailMark: 'older' }, swarm([justBefore], { status: 'completed', completedAt: 5200 })), null, 'nor does the status that completion set');
assert.equal(swarmVerdict({ atMs: 5900, mailMark: 'older' }, swarm([justBefore], { status: 'completed', completedAt: 5950 }))?.end?.kind, 'finished', 'a close after the send still counts');
assert.equal(swarmVerdict({ atMs: 5999 }, swarm([justBefore]))?.end?.kind, 'finished', 'a line from before the mark goes by the second, as it always did');

const stoppedAgents = [{ ...coordinator, sessionId: undefined }, { ...builder, sessionId: undefined }];
const stoppedSwarm = (messages: SwarmMessage[] = [], patch: Partial<SwarmRecord> = {}) => swarm(messages, { status: 'completed', completedAt: now, agents: stoppedAgents, ...patch } as never);
assert.deepEqual(swarmVerdict(sent, stoppedSwarm())?.end, { kind: 'stopped', atMs: now, text: 'The swarm was stopped before it finished.' }, 'a stopped swarm did not finish');
const interim = mail({ type: 'message', toAgentLabel: '@operator', content: 'Only the first task is done so far.', timestamp: now - 1000 });
const afterStop = swarmVerdict(sent, stoppedSwarm([interim]));
assert.equal(afterStop?.end?.kind, 'stopped', 'a report before the Stop does not make it a finish');
assert.ok(!afterStop?.end?.text?.includes('first task'), 'nor is it the result');
assert.equal(afterStop?.report?.text, 'Only the first task is done so far.', 'it stays a report');
assert.equal(swarmVerdict(sent, stoppedSwarm([mail({})]))?.end?.kind, 'finished', 'a verified completion from before the Stop stands');
assert.equal(swarmVerdict(sent, stoppedSwarm([], { completedAt: now - 300_000 } as never)), null, 'a swarm stopped before this run was sent says nothing about it');
assert.equal(swarmVerdict(second, stoppedSwarm([firstMail], { completedAt: now + 5300 } as never), taken)?.end?.kind, 'stopped', 'a Stop ends every run still open, not one of them');


const tile = { id: 't7', archiveId: 'a1', isActive: true };
assert.ok(terminalAlive(line(), [tile]));
assert.ok(!terminalAlive(line({ archiveId: null }), [tile]), 'a line with no generation cannot claim a terminal by its id');
assert.ok(!terminalAlive(line({ sessionId: null }), [tile]));
assert.ok(!terminalAlive(line(), []));
assert.ok(!terminalAlive(line(), [{ ...tile, archiveId: 'a2' }]), 'the id came round again');
assert.ok(!terminalAlive(line(), [{ ...tile, isActive: false }]));
assert.ok(!terminalAlive(line(), [{ ...tile, runtimeState: 'shell' }]));
assert.ok(!terminalAlive(line(), [{ ...tile, runtimeState: 'ended' }]));

assert.ok(terminalOpen(line(), [tile]));
assert.ok(!terminalOpen(line(), []));
assert.ok(!terminalOpen(line(), [{ ...tile, archiveId: 'a2' }]), 'the id came round again');
assert.ok(terminalOpen(line(), [{ ...tile, runtimeState: 'shell' }]));
assert.ok(!terminalOpen(line({ outcome: 'ran', archiveId: undefined }), [tile]), 'the shell\'s last-run id names no generation');
assert.ok(!terminalOpen(line({ archiveId: null }), [tile]), 'nor does a sent line from before they were kept');
const madeAt = 1_700_000_000_000;
assert.ok(terminalOpen(line({ outcome: 'failed', archiveId: null, tileAtMs: madeAt }), [{ ...tile, createdAt: madeAt }]), 'a run that failed before its terminal named itself knows when that tile was made');
assert.ok(!terminalOpen(line({ outcome: 'failed', archiveId: null, tileAtMs: madeAt }), [{ ...tile, createdAt: madeAt + 60_000 }]), 'a later tile that took the id is not that tile');
assert.ok(!terminalOpen(line({ outcome: 'failed', archiveId: null }), [tile]), 'with neither, the id alone proves nothing');
assert.ok(!terminalOpen(line({ outcome: 'sent', archiveId: null, tileAtMs: madeAt }), [{ ...tile, createdAt: madeAt }]), 'only a failed line goes by this');

const owned = { id: 't7', workspaceId: 'w', cliId: 'claude', historyKey: 'h7', archiveId: 'a1', isActive: true } as TerminalSession;
const agent = { sessionId: 't7', agentType: 'claude', historyKey: 'h7' };
const roster = (...agents: unknown[]) => ({ workspaceId: 'w', agents }) as never;
assert.ok(swarmAlive(roster(agent, {}), [owned]));
assert.ok(!swarmAlive(roster({ ...agent, sessionId: 't8' }), [owned]));
assert.ok(!swarmAlive(undefined, [owned]));
assert.ok(swarmAlive(roster({ ...agent, historyKey: undefined, archiveId: 'a1' }), [owned]), 'a saved generation proves it too');
assert.ok(!swarmAlive(roster({ ...agent, historyKey: 'h-old' }), [owned]), 'an id another tile took after a restart');
assert.ok(!swarmAlive(roster({ ...agent, historyKey: undefined, archiveId: 'a-old' }), [owned]), 'the same for a roster with only a generation');
assert.ok(!swarmAlive(roster({ sessionId: 't7', agentType: 'claude' }), [owned]), 'an id with nothing behind it proves nothing');
assert.ok(!swarmAlive(roster(agent), [{ ...owned, workspaceId: 'other' }]), 'a tile of another workspace');
assert.ok(!swarmAlive(roster(agent), [{ ...owned, cliId: 'codex' }]), 'a tile running another CLI');
assert.ok(!swarmAlive(roster(agent), [{ ...owned, isActive: false }]));
assert.ok(!swarmAlive(roster(agent), [{ ...owned, runtimeState: 'shell' }]));
assert.ok(!swarmAlive(roster(agent), [{ ...owned, runtimeState: 'ended' }]));


assert.equal(runPhase(line(), true, now), 'running');
assert.equal(runPhase(line({ atMs: now - QUIET_AFTER_MS }), true, now), 'running');
assert.equal(runPhase(line({ atMs: now - QUIET_AFTER_MS - 1 }), true, now), 'quiet', 'silence is said, not guessed at');
assert.equal(runPhase(line(), false, now), 'gone');
assert.equal(runPhase(line({ signal: 'mail' }), true, now), 'running');
assert.equal(runPhase(line({ signal: 'none' }), true, now), 'unreported');
assert.equal(runPhase(line({ signal: 'off' }), true, now), 'unreported');
assert.equal(runPhase(line({ signal: 'none' }), false, now), 'gone');
assert.equal(runPhase(line({ end: finished }), true, now), 'finished');
assert.equal(runPhase(line({ end: finished }), false, now), 'finished', 'a report stands after its terminal is gone');
assert.equal(runPhase(line({ end: { kind: 'stopped', atMs: now, text: 'x' } }), true, now), 'stopped');
assert.equal(runPhase(line({ signal: undefined }), true, now), 'none', 'a line from before finish signals claims nothing');
assert.equal(runPhase(line({ outcome: 'ran' }), true, now), 'none');
assert.equal(runPhase(line({ outcome: 'failed', signal: undefined }), true, now), 'none');
assert.equal(runPhase(line({ outcome: 'missed' }), true, now), 'none');

assert.equal(runPhase(line({ atMs: now - QUIET_AFTER_MS * 4, heardAtMs: now - 60_000 }), true, now), 'running', 'silence counts from the last thing heard');
assert.equal(runPhase(line({ atMs: now - QUIET_AFTER_MS * 4, heardAtMs: now - QUIET_AFTER_MS - 1 }), true, now), 'quiet');

const openTurn = (patch: Partial<RunLine> = {}) => line({ turnAtMs: now - OPEN_TURN_MS * 2, ...patch });
assert.equal(runPhase(openTurn({ atMs: now - QUIET_AFTER_MS }), true, now), 'running');
assert.equal(runPhase(openTurn({ atMs: now - QUIET_AFTER_MS - 1 }), true, now), 'long', 'silent past the limit, in a turn its CLI has not closed');
assert.equal(runPhase(openTurn({ atMs: now - OPEN_TURN_MS }), true, now), 'long');
assert.equal(runPhase(openTurn({ atMs: now - OPEN_TURN_MS - 1 }), true, now), 'quiet', 'a finish that will not come does not hold for ever');
assert.equal(runPhase(openTurn({ atMs: now - OPEN_TURN_MS * 2, heardAtMs: now - QUIET_AFTER_MS - 1 }), true, now), 'long', 'silence counts from the last thing heard');
assert.equal(runPhase(openTurn({ atMs: now - QUIET_AFTER_MS - 1, reviewedAtMs: now }), true, now), 'quiet', 'the owner let go of it');
assert.equal(runPhase(openTurn({ heardAtMs: now - 1000, reviewedAtMs: now }), true, now), 'quiet', 'and a later turn in that terminal does not take that back');
assert.equal(runPhase(line({ heardAtMs: now - 1000, reviewedAtMs: now }), true, now), 'running', 'a run with no turn on record that speaks up again is going');
assert.equal(runPhase(openTurn({ atMs: now - QUIET_AFTER_MS - 1 }), false, now), 'gone', 'its terminal closed');
assert.equal(runPhase(openTurn({ atMs: now - QUIET_AFTER_MS - 1, end: finished }), true, now), 'finished');
assert.equal(runPhase(openTurn({ atMs: now - QUIET_AFTER_MS - 1, signal: 'none' }), true, now), 'unreported');


const present = () => true;
assert.equal(workingRun([line({ id: 'going' })], present, now)?.id, 'going', 'a run still working holds the next one back');
assert.equal(workingRun([line({ id: 'asked', asked: 'And this?' })], present, now)?.id, 'asked', 'as does a follow-up it is working on');
assert.equal(workingRun([], present, now), null, 'nothing has run');
assert.equal(workingRun([line({ signal: 'none' })], present, now), null, 'a CLI that cannot report never locks its agent');
assert.equal(workingRun([line({ signal: 'off' })], present, now), null, 'nor does a hook that is off');
assert.equal(workingRun([line({ atMs: now - QUIET_AFTER_MS - 1 })], present, now), null, 'a run silent past the limit lets go');
assert.equal(workingRun([line()], () => false, now), null, 'a closed terminal holds nothing');
assert.equal(workingRun([line({ end: finished })], present, now), null, 'a finished run holds nothing');
assert.equal(workingRun([line({ outcome: 'failed', signal: undefined })], present, now), null, 'nor does one that never got through');
assert.equal(workingRun([line({ outcome: 'skipped', signal: undefined, heldFor: 'going' })], present, now), null, 'a skipped moment is not a run');
assert.equal(
  workingRun([line({ id: 'over', signal: 'none' }), line({ id: 'going' })], present, now)?.id, 'going',
  'any run of the agent still working holds it, not only the newest',
);
assert.equal(workingRun([line({ atMs: now - QUIET_AFTER_MS * 2, heardAtMs: now - 1000 })], present, now) !== null, true, 'a long job that is still being heard holds');
const longStep = openTurn({ id: 'long', atMs: now - QUIET_AFTER_MS * 3 });
assert.equal(workingRun([longStep], present, now)?.id, 'long', 'one long step in an open turn holds the next run back');
assert.equal(workingRun([{ ...longStep, reviewedAtMs: now }], present, now), null, 'until the owner lets go of it');
assert.equal(workingRun([{ ...longStep, heardAtMs: now - 1000, reviewedAtMs: now }], present, now), null, 'for good');
assert.equal(workingRun([longStep], () => false, now), null, 'or closes its terminal');
assert.equal(workingRun([openTurn({ atMs: now - OPEN_TURN_MS - 1 })], present, now), null, 'or the limit passes');
assert.equal(workingRun([line({ atMs: now - OPEN_TURN_MS - 1, reviewedAtMs: null })], present, now), null, 'a turn never heard to begin has no such claim');


const mute = (id: string, patch: Partial<RunLine> = {}) => line({ id, signal: 'none', ...patch });
const pile = Array.from({ length: UNCHECKED_MAX }, (_, i) => mute(`m${i}`));
assert.equal(uncheckedRun(pile, present, now)?.id, 'm0', 'full, and the newest line names it');
assert.equal(uncheckedRun(pile.slice(1), present, now), null, 'one short of it there is room');
assert.equal(uncheckedRun(pile.map((l) => ({ ...l, signal: 'off' as const })), present, now)?.id, 'm0', 'a hook that is off leaves the same pile');
assert.equal(uncheckedRun(pile.map((l, i) => (i === 1 ? { ...l, reviewedAtMs: now } : l)), present, now), null, 'marking one reviewed makes room');
assert.equal(uncheckedRun(pile, (l) => l.id !== 'm2', now), null, 'so does closing its terminal');
assert.equal(uncheckedRun(pile.map((l, i) => (i === 0 ? { ...l, asked: 'And this?' } : l)), present, now), null, 'a follow-up opens no tile');
assert.equal(uncheckedRun(pile.map((l) => ({ ...l, signal: 'hook' as const })), present, now), null, 'a CLI that reports has its own guard');
assert.equal(uncheckedRun([], present, now), null, 'nothing has run');

const hushed = (id: string, patch: Partial<RunLine> = {}) => line({ id, atMs: now - QUIET_AFTER_MS - 1, ...patch });
const quietPile = Array.from({ length: UNCHECKED_MAX }, (_, i) => hushed(`q${i}`));
assert.equal(uncheckedRun(quietPile, present, now)?.id, 'q0', 'full, and the newest line names it');
assert.equal(uncheckedRun(quietPile.slice(1), present, now), null, 'one short of it there is room');
assert.equal(uncheckedRun([mute('m0'), hushed('q0'), hushed('q1')], present, now)?.id, 'm0', 'the two kinds add up');
assert.equal(uncheckedRun(quietPile.map((l, i) => (i === 1 ? { ...l, reviewedAtMs: now } : l)), present, now), null, 'marking one reviewed makes room');
assert.equal(uncheckedRun(quietPile, (l) => l.id !== 'q2', now), null, 'so does closing its terminal');
assert.equal(uncheckedRun(quietPile.map((l, i) => (i === 0 ? { ...l, asked: 'And this?' } : l)), present, now), null, 'a follow-up opens no tile');
assert.equal(uncheckedRun(quietPile.map((l) => ({ ...l, signal: 'mail' as const, sessionId: null, workspaceId: 'w1' })), present, now), null, 'nor does a swarm');
assert.equal(uncheckedRun(quietPile.map((l) => ({ ...l, turnAtMs: now - OPEN_TURN_MS })), present, now), null, 'a turn still open is working, which has its own guard');

const readOf = (lines: RunLine[]) => lines.map((l) => ({ line: l, phase: runPhase(l, true, now) }));
assert.deepEqual(waitingRuns(readOf(quietPile.slice(1))), [], 'a quiet run may yet report, so it calls nobody');
assert.deepEqual(waitingRuns(readOf(quietPile)).map(({ line: l }) => l.id), ['q0', 'q1', 'q2'], 'until the schedule is waiting on it');
assert.deepEqual(waitingRuns(readOf([line({ id: 'done', end: finished }), ...quietPile.slice(1)])).map(({ line: l }) => l.id), ['done'], 'a result waits either way');

const hookTable = readFileSync(resolve(process.cwd(), 'src-tauri/src/agenthooks.rs'), 'utf8').split('\n');
for (const cli of ['cursor', 'antigravity']) {
  const row = hookTable.find((text) => text.includes(`"${cli}" => inspect_json(`)) ?? '';
  assert.ok(row, `${cli} is read from its own hook file`);
  assert.doesNotMatch(row, /prompt/i, `${cli} is subscribed to no prompt event`);
  const job = (patch: Partial<RunLine> = {}) => hushed('job', { cli, ...patch });
  assert.equal(runPhase(job({ atMs: now - 60_000 }), true, now), 'running');
  assert.equal(runPhase(job(), true, now), 'long', 'the brief going in is the only start it will ever have');
  assert.equal(runPhase(job({ atMs: now - OPEN_TURN_MS }), true, now), 'long');
  assert.equal(runPhase(job({ atMs: now - OPEN_TURN_MS - 1 }), true, now), 'quiet', 'and it does not hold for ever');
  assert.equal(runPhase(job({ atMs: now - OPEN_TURN_MS * 2, heardAtMs: now - QUIET_AFTER_MS - 1 }), true, now), 'long', 'silence counts from the last thing heard');
  assert.equal(runPhase(job({ signal: 'off' }), true, now), 'unreported', 'with its hook off nothing can come');
  assert.equal(runPhase(job({ end: finished }), true, now), 'finished');
  assert.equal(workingRun([job()], present, now)?.id, 'job', 'so a long job holds the next moment');
  assert.equal(workingRun([job({ reviewedAtMs: now })], present, now), null, 'until the owner lets go of it');
  assert.equal(workingRun([job({ heardAtMs: now - 1000, reviewedAtMs: now })], present, now), null, 'for good');
  assert.equal(workingRun([job()], () => false, now), null, 'or closes its terminal');
  assert.equal(uncheckedRun(Array.from({ length: UNCHECKED_MAX }, (_, i) => job({ id: `j${i}` })), present, now), null, 'a job still held open is not on the pile');
  assert.equal(uncheckedRun(Array.from({ length: UNCHECKED_MAX }, (_, i) => job({ id: `j${i}`, atMs: now - OPEN_TURN_MS - 1 })), present, now)?.id, 'j0', 'past the limit it is');
}
assert.equal(runPhase(hushed('asked', { cli: 'claude' }), true, now), 'quiet', 'a CLI that reports prompts has to have reported one');

assert.equal(lastAgentMailAt({ messages: [] }), 0);
assert.equal(lastAgentMailAt({ messages: [
  { fromAgentLabel: 'Builder 1', timestamp: 100 } as SwarmMessage,
  { fromAgentLabel: OPERATOR_LABEL, timestamp: 200 } as SwarmMessage,
  { fromAgentLabel: 'Builder 2', timestamp: 150, unverified: true } as SwarmMessage,
] }), 100, 'only a verified agent saying something is a swarm still working');

for (const phase of ['finished', 'stopped', 'gone', 'unreported'] as RunPhase[]) {
  assert.ok(needsReview({}, phase), phase);
  assert.ok(!needsReview({ reviewedAtMs: 1 }, phase), `${phase} reviewed`);
  assert.ok(canMarkReviewed({}, phase));
}
for (const phase of ['none', 'running', 'quiet'] as RunPhase[]) assert.ok(!needsReview({}, phase), phase);
assert.ok(canMarkReviewed({}, 'quiet'), 'a run gone quiet can be let go of');
assert.ok(!canMarkReviewed({ reviewedAtMs: 1 }, 'quiet'));
assert.ok(!canMarkReviewed({}, 'running'));
assert.ok(!canMarkReviewed({}, 'none'));


assert.equal(excerpt('# Heading\n\nSecond'), 'Heading');
assert.equal(excerpt('**Bold** and `code`'), 'Bold and code');
assert.equal(excerpt('x'.repeat(200), 10), `${'x'.repeat(9)}…`);
assert.equal(excerpt(''), '');

assert.equal(resultTitle('finished'), 'Result');
assert.equal(resultTitle('stopped'), 'Stopped early');
assert.equal(resultTitle('gone'), 'No result');
assert.equal(resultTitle('unreported'), 'No finish signal');
assert.equal(resultTitle('running'), 'Running');
assert.equal(resultTitle('quiet'), 'No finish signal yet');
assert.equal(resultTitle('long'), 'Not finished');

assert.match(resultNote(line(), 'running', 'Claude', now), /^Started 1m ago\.$/);
assert.match(resultNote(line(), 'quiet', 'Claude', now), /Nothing has said it finished/);
assert.equal(resultNote(line(), 'long', 'Claude', now), 'Started 1m ago. Claude has not closed this turn. A long step sends nothing until it is done.');
assert.equal(resultNote(line(), 'gone', 'Claude', now), 'Its terminal closed before it reported.');
assert.equal(resultNote(line({ workspaceId: 'w' }), 'gone', 'Core', now), 'The swarm stopped before it reported.');
assert.match(resultNote(line({ signal: 'none' }), 'unreported', 'Aider', now), /^Aider does not report/);
assert.match(resultNote(line({ signal: 'off' }), 'unreported', 'Claude', now), /hook is off/);
assert.equal(resultNote(line(), 'finished', 'Copilot', now), 'Copilot sent no text with its finish. Read it in its terminal.');
assert.equal(resultNote(line({ workspaceId: 'w' }), 'finished', 'Core', now), 'The swarm sent no text with its finish. Read it in its swarm.');

assert.equal(lineWords(line(), 'running'), 'Running on Claude · fixture');
assert.equal(lineWords(line({ targetLabel: 'OpenCode — fixture' }), 'running'), 'Running on OpenCode · fixture', 'a label saved by an older build');
assert.equal(lineWords(line({ end: finished }), 'finished'), 'Found two stale branches.');
assert.equal(lineWords(line({ end: { ...finished, text: null } }), 'finished'), 'Finished');
assert.equal(lineWords(line({ asked: 'And the tags?', end: finished }), 'finished'), 'Follow-up. Found two stale branches.');
assert.equal(lineWords(line({ end: { kind: 'stopped', atMs: now, text: 'Out of credit.' } }), 'stopped'), 'Stopped: Out of credit.');
assert.equal(lineWords(line(), 'gone'), 'Its terminal closed before it reported.');
assert.equal(lineWords(line(), 'unreported'), 'Sent to Claude · fixture. No finish signal.');
assert.equal(lineWords(line(), 'quiet'), 'Sent to Claude · fixture. No finish signal yet.');
assert.equal(lineWords(line(), 'long'), 'Sent to Claude · fixture. Not finished.');
assert.equal(lineWords(line({ signal: undefined }), 'none'), 'Sent to Claude · fixture', 'an old line reads as it always did');


const alive = () => true;
const dead = () => false;
assert.deepEqual(agentFace([], alive, now), { waiting: [], running: false, status: null, last: 'Has not run yet' });

const face = agentFace([line({ end: finished })], alive, now);
assert.equal(face.status, 'Result waiting');
assert.equal(face.waiting.length, 1);
assert.equal(face.last, 'just now: Found two stale branches.');
assert.equal(agentFace([line({ end: finished, reviewedAtMs: now })], alive, now).status, null, 'reviewed, it goes back to its schedule');
assert.equal(agentFace([line({ end: finished, reviewedAtMs: now })], alive, now).last, 'just now: Found two stale branches.', 'and still says what it did');
assert.equal(agentFace([line({ end: { ...finished, text: null } })], alive, now).last, 'Finished just now');

assert.equal(agentFace([line({ id: 'a', end: finished }), line({ id: 'b', end: finished })], alive, now).status, '2 to review');
assert.equal(agentFace([line({ end: { kind: 'stopped', atMs: now, text: 'Out of credit.' } })], alive, now).status, 'Stopped early');
assert.equal(agentFace([line()], dead, now).status, 'No result');
assert.equal(agentFace([line({ signal: 'none' })], alive, now).status, 'No finish signal');
assert.equal(agentFace([line({ signal: 'none' })], alive, now).last, 'Sent 1m ago, no finish signal');

const going = agentFace([line()], alive, now);
assert.equal(going.status, 'Running');
assert.ok(going.running);
assert.equal(going.last, 'Started 1m ago');
assert.equal(agentFace([line({ atMs: now - QUIET_AFTER_MS - 1 })], alive, now).status, 'No finish signal yet');
assert.equal(agentFace([line({ atMs: now - QUIET_AFTER_MS - 1, reviewedAtMs: now })], alive, now).status, null, 'let go of');
const longFace = agentFace([openTurn({ atMs: now - QUIET_AFTER_MS - 1 })], alive, now);
assert.equal(longFace.status, 'Not finished', 'a CLI that can report is not said to have no signal');
assert.ok(longFace.running, 'and it counts as going');
assert.equal(longFace.waiting.length, 0, 'with nothing to review yet');
assert.equal(longFace.last, 'Started 30m ago, not finished');
assert.equal(agentFace([line(), openTurn({ id: 'older', atMs: now - QUIET_AFTER_MS - 1 })], alive, now).status, 'Running', 'a run heard from says so first');
assert.equal(agentFace([openTurn({ atMs: now - QUIET_AFTER_MS - 1, reviewedAtMs: now })], alive, now).status, null, 'let go of');
assert.ok(canMarkReviewed(line(), 'long'), 'the owner can let go of it');
assert.ok(!canMarkReviewed(line({ reviewedAtMs: now }), 'long'));
assert.ok(!needsReview(line(), 'long'), 'nothing has come back to read');
const heldFace = agentFace(quietPile, alive, now);
assert.equal(heldFace.status, `${UNCHECKED_MAX} to review`, 'a schedule waiting on the owner says so');
assert.equal(heldFace.waiting.length, UNCHECKED_MAX);
assert.equal(agentFace(quietPile.slice(1), alive, now).status, 'No finish signal yet', 'short of that it stays as it was');
assert.equal(agentFace(quietPile.slice(1), alive, now).waiting.length, 0);

assert.equal(agentFace([line({ outcome: 'failed', signal: undefined, sentence: 'x' })], alive, now).last, 'Did not run, 1m ago');
assert.equal(agentFace([line({ outcome: 'ran', signal: undefined })], alive, now).last, 'Ran 1m ago', 'a run from before results');
assert.equal(agentFace([line({ outcome: 'pending', signal: undefined })], alive, now).last, 'Starting now');
assert.equal(agentFace([line({ id: 'm', outcome: 'missed', signal: undefined }), line({ end: finished })], alive, now).last, 'just now: Found two stale branches.', 'a missed line is about the schedule, not the work');


const log = () => useRunLog.getState().runs;
const space = routine({ lastRunAtMs: 500 });
useRunLog.setState({ runs: [] });

openRun({ runId: 'a', routine: space, signal: 'hook', sessionId: 't7', archiveId: 'a1', cli: 'claude' });
assert.equal(log()[0].atMs, 500, 'filed under the time the shell gave it');
assert.equal(log()[0].cli, 'claude');
openRun({ runId: 'a', routine: space, signal: 'none' });
assert.equal(log().length, 1, 'one run, one line');
assert.equal(log()[0].signal, 'hook');

recordRun({ runId: 'a', routine: space, ok: true, sessionId: 't7' });
assert.equal(log().length, 1, 'the report does not add a line');
assert.equal(log()[0].outcome, 'sent');

pinRun('a', 'native-1');
assert.equal(log()[0].nativeId, 'native-1');
pinRun('a', undefined, 550);
assert.equal(log()[0].turnAtMs, 550, 'a turn beginning is kept, so a reload does not forget it');
assert.equal(log()[0].nativeId, 'native-1');
const turned = log();
pinRun('a', 'native-1', 550);
assert.equal(log(), turned, 'the same again writes nothing');
endRun('a', { kind: 'finished', atMs: 600, text: 'First.' });
endRun('a', { kind: 'stopped', atMs: 700, text: 'Later.' });
assert.equal(log()[0].end?.text, 'First.', 'the first end stands');
endRun('missing', { kind: 'finished', atMs: 1, text: null });
assert.equal(log().length, 1, 'a report for no line writes nothing');

markReviewed(['a'], 900);
markReviewed(['a'], 1000);
assert.equal(log()[0].reviewedAtMs, 900, 'reviewed once');
markReviewed(['missing']);

useRunLog.setState({ runs: [] });
openRun({ runId: 'b', routine: space, signal: 'hook', sessionId: 't7' });
endRun('b', { kind: 'finished', atMs: 600, text: 'x'.repeat(RESULT_MAX + 50) });
assert.equal(log()[0].end?.text?.length, RESULT_MAX, 'a result is bounded');
assert.ok(log()[0].end?.cut, 'and says it was cut');
useRunLog.setState({ runs: [] });
openRun({ runId: 'b2', routine: space, signal: 'mail' });
endRun('b2', { kind: 'finished', atMs: 600, text: 'x'.repeat(RESULT_MAX) });
assert.equal(log()[0].end?.cut, undefined, 'a result that fits whole is not cut');
useRunLog.setState({ runs: [] });
openRun({ runId: 'b3', routine: space, signal: 'hook', sessionId: 't7' });
endRun('b3', { kind: 'finished', atMs: 600, text: 'Short.', cut: true });
assert.ok(log()[0].end?.cut, 'a cut made on the way here stands');

useRunLog.setState({ runs: [] });
openRun({ runId: 'c', routine: space, signal: 'hook', sessionId: 't7' });
recordRun({ runId: 'c', routine: space, ok: false, error: 'The agent started but would not take the prompt.', sessionId: 't7' });
assert.equal(log()[0].outcome, 'failed', 'a brief that did not get through is a failure');
assert.equal(log()[0].sentence, 'The agent started but would not take the prompt.');
assert.equal(runPhase(log()[0], true, now), 'none', 'and nothing waits on it');
recordRun({ runId: 'c', routine: space, ok: false, error: 'Other.' });
assert.equal(log()[0].sentence, 'The agent started but would not take the prompt.');

useRunLog.setState({ runs: [] });
openRun({ runId: 'd', routine: space, signal: 'mail', swarmName: 'Core' });
noteReport('d', { atMs: 1, text: 'Halfway.', from: 'Coordinator' });
const noted = log();
noteReport('d', { atMs: 1, text: 'Halfway.', from: 'Coordinator' });
assert.equal(log(), noted, 'the same report writes nothing');
removeRun('d');
assert.equal(log().length, 0);
removeRun('d');

openRun({ runId: 'e', routine: space, signal: 'hook', sessionId: 't7', asked: 'x'.repeat(500), atMs: 50 });
assert.equal(log()[0].asked?.length, 240, 'a follow-up keeps a short copy');
assert.equal(log()[0].atMs, 50);

openRun({ runId: 'to-swarm', routine: space, signal: 'mail', asked: 'And the docs?', answers: { targetLabel: 'Swarm: Core', workspaceId: 'w1' } });
assert.equal(log()[0].workspaceId, 'w1', 'a routine moved to One CLI does not take its swarm follow-up with it');
assert.equal(log()[0].targetLabel, 'Swarm: Core');
const nowOnSwarm = routine({ target: { kind: 'swarm', workspaceId: 'w1', label: 'Core' } });
openRun({ runId: 'to-terminal', routine: nowOnSwarm, signal: 'hook', sessionId: 't7', asked: 'Keep going.', answers: { targetLabel: 'Claude · fixture', workspaceId: null } });
assert.equal(log()[0].workspaceId, null, 'nor one moved to a swarm its terminal follow-up');
assert.equal(lineWords(log()[0], 'running'), 'Follow-up. Running on Claude · fixture');

useRunLog.setState({ runs: [] });
const pending = routine({ lastRunAtMs: 800, pendingRunId: 'p', lastSessionId: 'older' });
assert.deepEqual(runsFor(pending, log()).map((l) => l.outcome), ['pending']);
openRun({ runId: 'p', routine: pending, signal: 'hook', sessionId: 't9' });
assert.deepEqual(runsFor(pending, log()).map((l) => [l.id, l.outcome, l.sessionId]), [['p', 'sent', 't9']]);

useRunLog.setState({ runs: [] });
openRun({ runId: 'q', routine: space, signal: 'hook', sessionId: 't7', archiveId: 'a1' });
markReviewed(['q'], 900);
endRun('q', { kind: 'finished', atMs: 1000, text: 'It came after all.' });
assert.equal(log()[0].reviewedAtMs, null, 'an end takes back a review of a run gone quiet');
assert.ok(needsReview(log()[0], runPhase(log()[0], true, now)), 'and the result waits');
markReviewed(['q'], 1100);
endRun('q', { kind: 'stopped', atMs: 1200, text: 'Later.' });
assert.equal(log()[0].reviewedAtMs, 1100, 'a second report changes nothing, the first end stands');

useRunLog.setState({ runs: [] });
openRun({ runId: 'typed', routine: space, signal: 'hook', sessionId: 't7', archiveId: 'a1', asked: 'Go on.', typing: true });
assert.equal(log()[0].typing, true, 'it opens before they are in');
markDelivered('typed');
assert.equal('typing' in log()[0], false, 'and says so once they are');
const delivered = log();
markDelivered('typed');
assert.equal(log(), delivered, 'the same again writes nothing');
openRun({ runId: 'plain', routine: space, signal: 'hook', sessionId: 't7' });
assert.equal('typing' in log()[0], false, 'a routine\'s own run does not use this');
assert.equal('mailMark' in log()[0], false, 'nor does a line sent to no swarm keep a mark');
openRun({ runId: 'marked', routine: space, signal: 'mail', mailMark: null });
assert.equal(log()[0].mailMark, null, 'no mail yet is a mark too');

useRunLog.setState({ runs: [] });
openRun({ runId: 'long', routine: space, signal: 'mail' });
noteReport('long', { atMs: 1, text: 'r'.repeat(RESULT_MAX + 50), from: 'Coordinator' });
assert.equal(log()[0].report?.text.length, RESULT_MAX, 'one report is bounded');
assert.ok(log()[0].report?.cut, 'and says it was cut');
const reported = log();
noteReport('long', { atMs: 1, text: 'r'.repeat(RESULT_MAX + 50), from: 'Coordinator' });
assert.equal(log(), reported, 'the same report writes nothing, cut or not');
noteReport('long', { atMs: 2, text: 'Short.', from: 'Coordinator' });
assert.equal(log()[0].report?.cut, undefined, 'a later whole report is not cut');

const reports = Array.from({ length: 40 }, (_, i) => ({
  id: `sw${i}`, routineId: `r${i}`, outcome: 'sent', atMs: i, sentence: null, sessionId: null, targetLabel: 'x', workspaceId: 'w', signal: 'mail',
  report: { atMs: i, from: 'Coordinator', text: 'y'.repeat(100_000) },
}) as RunRecord);
const roomy = boundRuns(reports);
assert.ok(roomy.reduce((total, r) => total + (r.report?.text.length ?? 0), 0) <= TEXT_ROOM + 241 * reports.length, 'all the reports fit the room the text has, with the start of each one left over');
assert.equal(roomy[0].report?.text.length, 100_000, 'the newest stays whole');
assert.ok(roomy.at(-1)?.report?.cut, 'the oldest is cut and says so');
assert.deepEqual(boundRuns(roomy), roomy, 'bounding twice changes nothing');

const missedWords = 'Missed while SpaleStudio was closed.';
const skippedWords = 'Skipped: the previous run had not finished.';
const atNine = { kind: 'clock', hour: 9, minute: 0, weekdays: null } as const;
const atTen = { ...atNine, hour: 10 };
const onSchedule = (nextRunAtMs: number, patch: Partial<Routine> = {}) => routine({ id: 'sched', cadence: atNine, lastError: missedWords, nextRunAtMs, ...patch });
useRunLog.setState({ runs: [] });
observeSchedule([onSchedule(1000)], now);
assert.equal(log().length, 1, 'one missed day, one line');
observeSchedule([onSchedule(1000)], now + 1000);
assert.equal(log().length, 1, 'the same list again adds nothing');
observeSchedule([onSchedule(2000, { cadence: atTen })], now + 2000);
assert.equal(log().length, 1, 'a changed schedule did not miss another day');
assert.equal(log()[0].id, 'missed:sched:2000', 'the line follows it');
assert.equal(log()[0].atMs, now, 'and keeps when it was seen');
const followed = log();
observeSchedule([onSchedule(2000, { cadence: atTen })], now + 3000);
assert.equal(log(), followed, 'the same again writes nothing');
observeSchedule([onSchedule(3000, { cadence: atTen })], now + 4000);
assert.equal(log().length, 2, 'the next one missed on the new schedule is a real second day');
observeSchedule([onSchedule(4000, { enabled: false, cadence: atNine })], now + 5000);
assert.equal(log().length, 2, 'an edit made while paused invents nothing either');
useRunLog.setState({ runs: [] });
observeSchedule([onSchedule(0, { enabled: false, cadence: { kind: 'once', atMs: 1 } })], now);
observeSchedule([onSchedule(5000, { enabled: false, cadence: { kind: 'once', atMs: 5000 } })], now + 1000);
assert.equal(log().length, 1, 'a one-time agent given a new date missed nothing new');
useRunLog.setState({ runs: [] });
observeSchedule([onSchedule(1000)], now);
observeSchedule([onSchedule(1000, { cadence: atTen })], now + 1000);
observeSchedule([onSchedule(2000, { cadence: atTen })], now + 2000);
assert.equal(log().length, 2, 'an edit that left the next moment alone is still known about');
useRunLog.setState({ runs: [] });
observeSchedule([onSchedule(1000)], now);
assert.ok(log()[0].cadence, 'a standing mark keeps its schedule');
observeSchedule([onSchedule(2000, { lastError: null })], now + 1000);
assert.equal(log()[0].cadence, undefined, 'and lets go of it when the mark clears');
observeSchedule([onSchedule(3000, { cadence: atTen })], now + 2000);
assert.equal(log().length, 2, 'so a miss after that is its own day, whatever was edited in between');
useRunLog.setState({ runs: [] });
observeSchedule([onSchedule(1000, { lastError: skippedWords })], now);
observeSchedule([onSchedule(2000, { lastError: skippedWords })], now + 1000);
assert.equal(log().length, 2, 'skipped occurrences are counted the same way');
observeSchedule([onSchedule(3000)], now + 2000);
assert.equal(log().length, 3, 'and a missed one after a skipped one is its own line');
useRunLog.setState({ runs: [{ id: 'missed:sched:1000', routineId: 'sched', outcome: 'missed', atMs: 1, sentence: null, sessionId: null, targetLabel: 'x', workspaceId: null }] });
observeSchedule([onSchedule(1000)], now);
assert.equal(log().length, 1, 'a line from before schedules were kept is not written twice');
assert.deepEqual(log()[0].cadence, atNine, 'and takes up the mark');

useRunLog.setState({ runs: [] });
const deleted = routine({ id: 'deleted' });
assert.ok(!isForgotten('deleted'));
forgetRuns('deleted');
assert.ok(isForgotten('deleted'), 'a send can ask');
openRun({ runId: 'late', routine: deleted, signal: 'hook', sessionId: 't7', asked: 'Too late.' });
recordRun({ runId: 'late', routine: deleted, ok: false, error: 'x' });
assert.deepEqual(log(), [], 'nothing comes back for an agent that was deleted');

useRunLog.setState({ runs: [] });
recordRun({ runId: 'tile', routine: space, ok: false, error: 'x', sessionId: 't7', tileAtMs: 77 });
assert.equal(log()[0].tileAtMs, 77);

assert.ok(awaitsReport(line()));
assert.ok(awaitsReport(line({ signal: 'mail' })));
assert.ok(!awaitsReport(line({ end: finished })));
assert.ok(!awaitsReport(line({ signal: 'none' })));
assert.ok(!awaitsReport(line({ signal: 'off' })));
assert.ok(!awaitsReport(line({ outcome: 'failed' })));

assert.deepEqual(hearingOrder([line({ id: 'new', atMs: 20 }), line({ id: 'old', atMs: 10 })]).map((l) => l.id), ['old', 'new'], 'the oldest hears first');
assert.deepEqual(hearingOrder([line({ id: 'new', atMs: 20 }), line({ id: 'old', atMs: 10, reviewedAtMs: 15 })]).map((l) => l.id), ['new', 'old'], 'one the owner let go of does not stand in front');

const record = (patch: Partial<RunRecord>): RunRecord => ({
  id: 'n', routineId: 'r', outcome: 'sent', atMs: 1, sentence: null, sessionId: null, targetLabel: 'x', workspaceId: null, signal: 'hook', ...patch,
});
const texts = Array.from({ length: RESULTS_KEPT + 2 }, (_, i) => record({ id: `n${i}`, atMs: i, reviewedAtMs: 99, end: { kind: 'finished', atMs: i, text: 'y'.repeat(1000) } }));
const bounded = boundRuns(texts);
assert.equal(bounded.length, RESULTS_KEPT + 2);
assert.equal(bounded.filter((r) => r.end?.text?.length === 1000).length, RESULTS_KEPT, 'the newest stay whole');
assert.equal(bounded.at(-1)?.end?.text?.length, 241, 'the older keep the start of it');
assert.ok(bounded.at(-1)?.end?.cut, 'and say so');
assert.deepEqual(boundRuns(bounded), bounded, 'bounding twice changes nothing');

const unreadRuns = Array.from({ length: RESULTS_KEPT + 3 }, (_, i) => record({ id: `u${i}`, atMs: i, end: { kind: 'finished', atMs: i, text: 'z'.repeat(1000) } }));
assert.equal(boundRuns(unreadRuns).filter((r) => r.end?.text?.length === 1000).length, unreadRuns.length, 'an unread result keeps its whole text');

const missedDays = Array.from({ length: RUNS_KEPT + 3 }, (_, i) => record({ id: `m${i}`, atMs: 100 + i, outcome: 'missed', signal: undefined }));
const oneUnread = boundRuns([record({ id: 'keep', atMs: 1, end: { kind: 'finished', atMs: 1, text: 'Never read.' } }), ...missedDays]);
assert.ok(oneUnread.some((r) => r.id === 'keep'), 'missed days do not push an unread result out');
assert.equal(oneUnread.filter((r) => r.outcome === 'missed').length, RUNS_KEPT, 'and are capped themselves');
assert.ok(boundRuns([record({ id: 'open', atMs: 1 }), ...missedDays]).some((r) => r.id === 'open'), 'a run still owed its report keeps a line for it');
assert.ok(!boundRuns([record({ id: 'gone', atMs: 1, end: finished, reviewedAtMs: 2 }), ...missedDays]).some((r) => r.id === 'gone'), 'a read result does not stay for ever');

const flood = Array.from({ length: UNREAD_KEPT + 3 }, (_, i) => record({ id: `f${i}`, atMs: i, end: { kind: 'finished', atMs: i, text: 'x' } }));
const flooded = boundRuns(flood);
assert.equal(flooded.length, UNREAD_KEPT, 'unread lines are bounded too');
assert.equal(flooded.at(-1)?.id, 'f3');
assert.equal(flooded.at(-1)?.lost, 3, 'the oldest line left says how many went');
assert.deepEqual(boundRuns(flooded), flooded, 'and says it once');
const moreFlood = boundRuns([...flooded, record({ id: 'f-next', atMs: 1000, end: { kind: 'finished', atMs: 1000, text: 'x' } })]);
assert.equal(moreFlood.at(-1)?.id, 'f4');
assert.equal(moreFlood.at(-1)?.lost, 4, 'the count moves on with the oldest line');

const huge = 'h'.repeat(RESULT_MAX);
const crowd = Array.from({ length: Math.ceil(TEXT_ROOM / RESULT_MAX) + 2 }, (_, i) => record({ id: `c${i}`, routineId: `r${i}`, atMs: i, end: { kind: 'finished', atMs: i, text: huge } }));
const crowded = boundRuns(crowd);
assert.ok(crowded.reduce((total, r) => total + (r.end?.text?.length ?? 0), 0) <= TEXT_ROOM + 1000);
assert.equal(crowded[0].end?.text?.length, RESULT_MAX, 'the newest stays whole');
assert.ok(crowded.at(-1)?.end?.cut, 'the oldest is cut and says so');
assert.deepEqual(boundRuns([record({ end: { kind: 'finished', atMs: 1, text: null } })])[0].end, { kind: 'finished', atMs: 1, text: null });

useRunLog.setState({ runs: [] });
observeSchedule([routine({ id: 'gone-soon', lastError: 'Missed while SpaleStudio was closed.' })], 5);
assert.equal(log()[0].outcome, 'missed');

useRunLog.setState({ runs: [record({ id: 'k1', routineId: 'kept', end: finished }), record({ id: 'k2', routineId: 'other', end: finished })] });
observeSchedule([], 5);
assert.equal(log().length, 2, 'an empty list is what a damaged file reads as, so it wipes nothing');
observeSchedule([routine({ id: 'kept', lastError: null })], 5);
assert.deepEqual(log().map((r) => r.id), ['k1'], 'a list that names other routines is believed');
forgetRuns('kept');
assert.equal(log().length, 0, 'deleting an agent takes its results with it');
forgetRuns('kept');

const scope = globalThis as unknown as { window?: unknown };
const windowBefore = scope.window;
let storageFull = true;
scope.window = { localStorage: { setItem() { if (storageFull) throw new Error('full'); } } };
useRunLog.setState({ runs: [], unsaved: false });
openRun({ runId: 's', routine: space, signal: 'hook', sessionId: 't7', archiveId: 'a1' });
assert.ok(useRunLog.getState().unsaved, 'a write the storage refused is flagged');
assert.equal(log().length, 1, 'and the line stays for this session');
storageFull = false;
endRun('s', { kind: 'finished', atMs: 1, text: 'Fits now.' });
assert.ok(!useRunLog.getState().unsaved, 'the next write that lands clears it');
let written = '';
let capacity = Infinity;
scope.window = { localStorage: { setItem(_key: string, value: string) { if (value.length > capacity) throw new Error('full'); written = value; } } };
useRunLog.setState({ runs: [], unsaved: false });
const lineCount = RESULTS_KEPT + 6;
for (let i = 0; i < lineCount; i += 1) {
  openRun({ runId: `big${i}`, routine: routine({ id: `room${i}`, lastRunAtMs: 1000 + i }), signal: 'hook', sessionId: 't7', archiveId: 'a1' });
  endRun(`big${i}`, { kind: 'finished', atMs: 1000 + i, text: 'x'.repeat(RESULT_MAX) });
}
assert.ok(!useRunLog.getState().unsaved, 'all of it fits while there is room');
capacity = 20_000;
openRun({ runId: 'small', routine: routine({ id: 'room-small', lastRunAtMs: 5000 }), signal: 'hook', sessionId: 't7', archiveId: 'a1' });
endRun('small', { kind: 'finished', atMs: 5000, text: 'A short result that must not wait for the long ones.' });
assert.ok(useRunLog.getState().unsaved, 'less than everything is still said');
assert.equal(log().find((r) => r.id === 'big0')?.end?.text?.length, RESULT_MAX, 'this window keeps it all');
const onDisk = (JSON.parse(written) as { runs: RunRecord[] }).runs;
assert.equal(onDisk.length, lineCount + 1, 'one full result does not hold back the rest of the list');
assert.equal(onDisk[0].end?.text, 'A short result that must not wait for the long ones.', 'the newest result is on disk whole');
capacity = 2;
endRun('big1', { kind: 'finished', atMs: 1, text: 'x' });
markReviewed(['small'], 6000);
assert.equal(log().find((r) => r.id === 'small')?.reviewedAtMs, 6000, 'a storage that refuses everything still leaves the window working');
capacity = Infinity;
markReviewed(['big0'], 6100);
assert.ok(!useRunLog.getState().unsaved, 'room coming back clears it');
assert.equal((JSON.parse(written) as { runs: RunRecord[] }).runs.find((r) => r.id === 'big2')?.end?.text?.length, RESULT_MAX, 'and the whole text goes back in');
scope.window = windowBefore;


const fallback = 'The run did not finish.';
assert.equal(plainFailure('RESOURCE_DEFERRED: Startup reservation expired or was cancelled.', fallback), 'Startup reservation expired or was cancelled.');
assert.equal(plainFailure('Error: RESOURCE_QUEUED: Waiting for room', fallback), 'Waiting for room.', 'every code in front goes');
assert.equal(plainFailure('ENOENT: no such file', fallback), 'no such file.');
assert.equal(plainFailure('Access is denied. (os error 5)', fallback), 'Access is denied.');
assert.equal(plainFailure('not_found', fallback), fallback, 'a message that is only a code has no words to keep');
assert.equal(plainFailure('ENOENT', fallback), fallback);
assert.equal(plainFailure('RESOURCE_DEFERRED:', fallback), fallback);
assert.equal(plainFailure('AbortError', fallback), fallback);
assert.equal(plainFailure('', fallback), fallback);
assert.equal(plainFailure('  The  folder\nis gone ', fallback), 'The folder is gone.', 'one line, and a sentence');
assert.equal(plainFailure('The agent did not start.', fallback), 'The agent did not start.', 'a sentence stays as it is');
assert.equal(plainFailure('SpaleStudio could not reach it', fallback), 'SpaleStudio could not reach it.', 'a name is not a code');
assert.equal(plainFailure('x'.repeat(500), fallback).length, 201, 'short enough for a row');


setFollowUp('a', { text: 'Half a thought', lineId: 'run-1' });
setFollowUp('b', { text: 'Another agent' });
assert.deepEqual(useFollowUps.getState().a, { text: 'Half a thought', sending: false, error: null, lineId: 'run-1' });
setFollowUp('a', { sending: true });
assert.equal(useFollowUps.getState().a.text, 'Half a thought', 'a change keeps the rest');
assert.equal(useFollowUps.getState().b.sending, false, 'and stays with its own agent');
dropFollowUp('a');
assert.equal(useFollowUps.getState().a, undefined);
settleFollowUp('a', { sending: false, error: 'It came back late.' });
assert.equal(useFollowUps.getState().a, undefined, 'a send that returns after the agent was deleted writes nothing');
settleFollowUp('b', { error: 'Refused.' });
assert.equal(useFollowUps.getState().b.error, 'Refused.', 'one that returns to a living agent does');
assert.equal(useFollowUps.getState().b.text, 'Another agent');


const today = now + 60_000;
const a = routine({ id: 'a', name: 'a', nextRunAtMs: today });
const b = routine({ id: 'b', name: 'b', nextRunAtMs: today + 1000, lastError: 'The agent did not start.' });
const c = routine({ id: 'c', name: 'c', enabled: false });
const once = routine({ id: 'd', name: 'd', cadence: { kind: 'once', atMs: 1 }, enabled: false, nextRunAtMs: 0 });

const everything = [a, b, c, once];
const plain = agendaGroups(everything, now);
assert.deepEqual(plain.map((g) => g.id[0] === 'd' && g.id !== 'finished' ? 'day' : g.id), ['attention', 'day', 'paused', 'finished'], 'with no marks the agenda is what it was');

const marked = agendaGroups(everything, now, { review: new Set(['a', 'b', 'c']), running: new Set(['d']) });
assert.deepEqual(marked.map((g) => g.id), ['review', 'running'], 'a result outranks the schedule, an error and a pause');
assert.equal(marked[0].title, 'To review');
assert.ok(marked[0].showsDay);
assert.deepEqual(marked[1].routines.map((r) => r.id), ['d'], 'a one-time agent still working is not finished');
assert.equal(marked.flatMap((g) => g.routines).length, everything.length, 'every agent still appears, and once');

assert.equal(summaryWords([a], now, { review: new Set(['a']) }).startsWith('1 Bud to review'), true);
assert.equal(summaryWords([], now, { review: new Set(['a']) }), 'Nothing scheduled');


{
  useRunLog.setState({ runs: [], unsaved: false });
  const held = routine({ id: 'held', lastRunAtMs: now });
  openRun({ runId: 'first', routine: { ...held, lastRunAtMs: now - 900_000 }, signal: 'hook', sessionId: 't1', archiveId: 'a1' });
  holdRun({ runId: 'skip-1', routine: held, heldFor: 'first' });
  const lines = runsFor(held, useRunLog.getState().runs);
  assert.deepEqual(lines.map((l) => l.id), ['skip-1', 'first'], 'the shell moved its last run, and no run is invented for that');
  assert.equal(lines[0].outcome, 'skipped');
  assert.equal(lineWords(lines[0], 'none'), 'Skipped: the previous run was still working.');
  assert.equal(agentFace(lines, () => true, now).status, 'Running', 'the agent still reads as what it is doing');
  assert.equal(agentFace(lines, () => true, now).last, 'Started 15m ago', 'and what it did last is the run, not the skip');

  const later = { ...held, lastRunAtMs: now + 900_000 };
  holdRun({ runId: 'skip-2', routine: later, heldFor: 'first' });
  holdRun({ runId: 'skip-2', routine: later, heldFor: 'first' });
  const again = runsFor(later, useRunLog.getState().runs);
  assert.equal(again.length, 2, 'a job that meets many moments stays one line');
  assert.equal(again[0].sentence, 'Skipped 2 times: the previous run was still working.');
  assert.equal(again[0].atMs, later.lastRunAtMs, 'the line keeps up with the shell, so no run is invented later either');

  holdRun({ runId: 'skip-3', routine: { ...held, lastRunAtMs: now + 1_800_000 }, heldFor: 'other' });
  assert.equal(useRunLog.getState().runs.length, 3, 'another run held back is another line');

  forgetRuns('held');
  holdRun({ runId: 'skip-4', routine: held, heldFor: 'first' });
  assert.equal(useRunLog.getState().runs.length, 0, 'a deleted agent has no list to write to');
}

{
  useRunLog.setState({ runs: [], unsaved: false });
  const full = routine({ id: 'full', lastRunAtMs: now });
  holdRun({ runId: 'full-1', routine: full, heldFor: 'newest', why: UNCHECKED_WORDS });
  assert.equal(useRunLog.getState().runs[0].sentence, `Skipped: ${UNCHECKED_MAX} runs with no finish signal are waiting for you. Mark one reviewed or close its terminal.`);
  holdRun({ runId: 'full-2', routine: { ...full, lastRunAtMs: now + 900_000 }, heldFor: 'newest', why: UNCHECKED_WORDS });
  assert.equal(useRunLog.getState().runs[0].sentence, `Skipped 2 times: ${UNCHECKED_WORDS}`);
  assert.equal(useRunLog.getState().runs.length, 1);
}

{
  useRunLog.setState({ runs: [], unsaved: false });
  openRun({ runId: 'heard', routine: routine({ id: 'loud' }), signal: 'hook', atMs: now, sessionId: 't1', archiveId: 'a1' });
  const heard = () => useRunLog.getState().runs[0].heardAtMs;
  noteHeard('heard', now + 30_000);
  assert.equal(heard(), undefined, 'under a minute is not worth a write');
  noteHeard('heard', now + 61_000);
  assert.equal(heard(), now + 61_000);
  noteHeard('heard', now + 90_000);
  assert.equal(heard(), now + 61_000);
  noteHeard('heard', now - 5_000_000);
  assert.equal(heard(), now + 61_000, 'old mail moves nothing back');
  endRun('heard', { kind: 'finished', atMs: now + 120_000, text: null });
  noteHeard('heard', now + 300_000);
  assert.equal(heard(), now + 61_000, 'an ended run has been heard for the last time');
}

console.log('routines finish signals, results and review: all assertions passed');
