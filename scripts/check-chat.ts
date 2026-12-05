#!/usr/bin/env tsx

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SwarmMessage, SwarmMessageType } from '../src/renderer/lib/swarm/types';
import { OPERATOR_LABEL, SYSTEM_LABEL } from '../src/renderer/lib/swarm/types';
import type { SubAgent } from '../src/renderer/stores/subagent-store';
import {
  RUN_GAP_MS,
  addressOf,
  bodyParts,
  buildChatBlocks,
  dayLabel,
  deliveryLine,
  foldBody,
  isChatMessage,
  looksLikeCode,
  shortDuration,
  subEventsFrom,
  systemLine,
  type ChatAgent,
  type ChatBlock,
} from '../src/renderer/components/swarm/chat-model';
import { agentWorkLine } from '../src/renderer/components/swarm/swarm-ui';
import { extractActivityText } from '../src/renderer/lib/swarm/activity-text';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`);
  if (!ok) failed += 1;
}

const ROOT = join(__dirname, '..');
const AGENTS: ChatAgent[] = [
  { id: 'a1', label: 'Builder 1', role: 'builder' },
  { id: 'a2', label: 'Scout 1', role: 'scout' },
  { id: 'a3', label: 'Builder 10', role: 'builder' },
];

const DAY = new Date(2026, 0, 15, 10, 0, 0).getTime();

let seq = 0;
function msg(from: string, content: string, at: number, extra: Partial<SwarmMessage> = {}): SwarmMessage {
  seq += 1;
  return {
    id: `m${seq}`,
    workspaceId: 'ws',
    fromAgentId: from,
    fromAgentLabel: from,
    toAgentLabel: '@all',
    content,
    timestamp: at,
    type: 'message' as SwarmMessageType,
    read: false,
    ...extra,
  };
}

const runs = (bs: ChatBlock[]) => bs.filter((b) => b.kind === 'run') as Array<Extract<ChatBlock, { kind: 'run' }>>;
const subs = (bs: ChatBlock[]) => bs.filter((b) => b.kind === 'subs') as Array<Extract<ChatBlock, { kind: 'subs' }>>;
const syss = (bs: ChatBlock[]) => bs.filter((b) => b.kind === 'sys') as Array<Extract<ChatBlock, { kind: 'sys' }>>;

{
  const checkpoint = JSON.stringify({ nonce: 'checkpoint_nonce_1234', checkpoint: 'Tests passed; continue with links.', at: DAY });
  const typed = msg('Builder 1', 'checkpoint', DAY, { type: 'resource_yield' });
  const legacy = msg('Builder 1', checkpoint, DAY + 1);
  const ordinary = msg('Builder 1', '{"checkpoint":"user data"}', DAY + 2);
  const messages = [typed, legacy, ordinary];
  const before = JSON.stringify(messages);
  const blocks = buildChatBlocks(messages, [], AGENTS);
  check('typed and legacy JSON checkpoints are hidden', !isChatMessage(typed) && !isChatMessage(legacy));
  check('ordinary JSON remains visible', runs(blocks).length === 1 && runs(blocks)[0].messages[0] === ordinary);
  check('checkpoints alone leave no empty day or run', buildChatBlocks([typed, legacy], [], AGENTS).length === 0);
  check('filtering does not mutate durable mail or its read state', JSON.stringify(messages) === before);
  const view = readFileSync(join(ROOT, 'src/renderer/components/swarm/SwarmView.tsx'), 'utf8');
  check('unread count uses the same visibility predicate', view.includes('unreadFromAgents(swarm.messages.filter(isChatMessage),'));
  const pane = readFileSync(join(ROOT, 'src/renderer/components/swarm/SwarmChatPane.tsx'), 'utf8');
  check('a direct modal cannot expose a hidden checkpoint', pane.includes('if (!msg || !isChatMessage(msg)) return null'));
  check('pagination counts visible messages only', pane.includes('swarm.messages.filter(isChatMessage)'));
}

{
  const three = [msg(OPERATOR_LABEL, 'da li radis', DAY), msg(OPERATOR_LABEL, 'yo', DAY + 4_000), msg(OPERATOR_LABEL, 'pitanje', DAY + 9_000)];
  const b = buildChatBlocks(three, [], AGENTS);
  check('three lines from the operator are one run', runs(b).length === 1 && runs(b)[0].messages.length === 3, runs(b).map((r) => r.messages.length));
  check('the run is marked as the operator\'s and shows "You"', runs(b)[0].mine && runs(b)[0].label === 'You');
  check('a day separator opens the conversation', b[0].kind === 'day');
}
{
  const b = buildChatBlocks([msg(OPERATOR_LABEL, 'one', DAY), msg(OPERATOR_LABEL, 'two', DAY + RUN_GAP_MS + 1_000)], [], AGENTS);
  check('a gap longer than the run gap starts a new run', runs(b).length === 2);
}
{
  const b = buildChatBlocks([msg('Scout 1', 'a', DAY), msg('Builder 1', 'b', DAY + 1_000)], [], AGENTS);
  check('a different sender starts a new run', runs(b).length === 2 && runs(b)[1].role === 'builder');
  check('a run carries the sender\'s role, so the view can colour it', runs(b)[0].role === 'scout');
}
{
  const b = buildChatBlocks([
    msg('Scout 1', 'to all', DAY),
    msg('Scout 1', 'to you', DAY + 1_000, { toAgentLabel: OPERATOR_LABEL }),
  ], [], AGENTS);
  check('a change of addressing starts a new run', runs(b).length === 2 && runs(b)[1].to.kind === 'you');
}
{
  const b = buildChatBlocks([
    msg('Scout 1', 'normal', DAY),
    msg('Scout 1', 'blocked', DAY + 1_000, { type: 'escalation' }),
    msg('Scout 1', 'still blocked', DAY + 2_000, { type: 'escalation' }),
  ], [], AGENTS);
  check('an escalation is never folded into a run', runs(b).length === 3 && runs(b).every((r) => r.messages.length === 1));
}
{
  const b = buildChatBlocks([
    msg('Scout 1', 'yesterday', DAY - 86_400_000),
    msg('Scout 1', 'today', DAY),
  ], [], AGENTS);
  check('a new day separates the runs', b.filter((x) => x.kind === 'day').length === 2 && runs(b).length === 2);
}

{
  check('@all is the default and is not named', addressOf(msg('Scout 1', 'x', DAY)).kind === 'all');
  check('no addressee at all is the default too', addressOf(msg('Scout 1', 'x', DAY, { toAgentLabel: null })).kind === 'all');
  check('a message to the operator is "to you"', addressOf(msg('Scout 1', 'x', DAY, { toAgentLabel: OPERATOR_LABEL })).kind === 'you');
  check('the older "Operator" spelling is the same thing', addressOf(msg('Scout 1', 'x', DAY, { toAgentLabel: 'Operator' })).kind === 'you');
  const one = addressOf(msg('Scout 1', 'x', DAY, { toAgentLabel: 'Builder 1' }));
  check('a message to one agent names it', one.kind === 'agent' && one.label === 'Builder 1');
  check('an agent addressing itself is not worth a chip', addressOf(msg('Scout 1', 'x', DAY, { toAgentLabel: 'Scout 1' })).kind === 'all');
}

{
  const running: SubAgent = { id: 'a1:s1', parentAgentId: 'a1', label: 'code-review', startedAt: DAY + 500 };
  const finished: SubAgent = { id: 'a1:s2', parentAgentId: 'a1', label: 'Explore', startedAt: DAY + 600, endedAt: DAY + 72_600 };
  const events = subEventsFrom(AGENTS, { a1: [running, finished] });
  check('a running sub-agent contributes one line', events.filter((e) => e.subLabel === 'code-review').length === 1);
  check('a finished one contributes a start and a finish', events.filter((e) => e.subLabel === 'Explore').length === 2);
  const end = events.find((e) => e.ended);
  check('the finish line carries how long it ran', end?.ms === 72_000 && shortDuration(end!.ms!) === '1m 12s', end?.ms);
  check('a sub-agent line knows its parent and that parent\'s role', events[0].parentLabel === 'Builder 1' && events[0].role === 'builder');

  const b = buildChatBlocks([msg('Builder 1', 'starting', DAY)], events, AGENTS);
  const s = subs(b);
  check('consecutive sub-agent lines nest in one block under the parent', s.length === 1 && s[0].events.length === 3 && s[0].parentAgentId === 'a1');
  check('the sub-agent block sorts after the message it follows', b.indexOf(s[0]) > b.findIndex((x) => x.kind === 'run'));

  const two = subEventsFrom(AGENTS, { a1: [running], a2: [{ id: 'a2:s1', parentAgentId: 'a2', label: 'Explore', startedAt: DAY + 900 }] });
  check('two parents are two blocks, never one list', subs(buildChatBlocks([], two, AGENTS)).length === 2);

  const first = buildChatBlocks([msg('Builder 1', 'x', DAY)], events, AGENTS);
  const again = buildChatBlocks([msg('Builder 1', 'x', DAY)], events, AGENTS);
  check('rebuilding the timeline is idempotent', JSON.stringify(first.map((x) => x.kind)) === JSON.stringify(again.map((x) => x.kind)) && first.length === again.length);
}

{
  const done = msg(SYSTEM_LABEL, 'Builder 1 finished and is waiting for the next task', DAY + 10_000, { type: 'worker_done' });
  const back = msg(SYSTEM_LABEL, 'Builder 1 is back for: rewrite the roster', DAY + 20_000, { type: 'status' });
  const b = buildChatBlocks([msg('Builder 1', 'working', DAY), done, back, msg('Builder 1', 'again', DAY + 21_000)], [], AGENTS);
  check('a lifecycle line is its own block, not a bubble', syss(b).length === 2);
  check('it breaks the run around it', runs(b).length === 2, runs(b).length);

  const dl = systemLine(done, AGENTS);
  check('a finish line is marked DONE', dl.mark === 'DONE');
  check('the agent\'s name is split off so it can wear its role colour', dl.agentLabel === 'Builder 1' && dl.role === 'builder', dl);
  check('the rest of the sentence stays whole', dl.rest === 'finished and is waiting for the next task', dl.rest);
  const bl = systemLine(back, AGENTS);
  check('a return is marked BACK', bl.mark === 'BACK' && bl.rest === 'is back for: rewrite the roster', bl);
  const ten = systemLine(msg(SYSTEM_LABEL, 'Builder 10 finished and is waiting', DAY, { type: 'worker_done' }), AGENTS);
  check('the longest matching label wins, so "Builder 1" cannot swallow "Builder 10"', ten.agentLabel === 'Builder 10', ten.agentLabel);
  const nobody = systemLine(msg(SYSTEM_LABEL, 'The swarm halted', DAY, { type: 'status' }), AGENTS);
  check('a line that names nobody keeps its whole sentence', nobody.agentLabel === undefined && nobody.rest === 'The swarm halted');
}

{
  const short = 'one\ntwo\nthree';
  check('a short body is not folded', foldBody(short).folded === false && foldBody(short).head === short);
  const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
  const f = foldBody(long);
  check('a wall of lines folds at twelve', f.folded && f.head.split('\n').length === 12 && f.hiddenLines === 18, { lines: f.head.split('\n').length, hidden: f.hiddenLines });
  const para = `${'word '.repeat(400)}end`;
  const p = foldBody(para);
  check('one enormous paragraph folds by length, at a word boundary', p.folded && p.head.length <= 900 && !p.head.endsWith('wor'), p.head.length);

  check('prose is not set in the mono face', !looksLikeCode('Ziv sam, radim. Scout 1 skenira radni dir.\nIzvestaj ide na board za jedan minut.'));
  check('a listing is', looksLikeCode('  src/renderer/App.tsx\n  src/renderer/main.tsx\n  src/shared/types.ts'));
  const parts = bodyParts('before\n```ts\nconst a = 1;\n```\nafter');
  check('a fenced block is lifted out as code', parts.length === 3 && parts[1].code && parts[1].text === 'const a = 1;', parts);
  check('the prose around it is not code', !parts[0].code && !parts[2].code);
  check('a body with no fence is one part', bodyParts('just a sentence').length === 1);
}

{
  const pane = readFileSync(join(ROOT, 'src', 'renderer', 'components', 'swarm', 'SwarmChatPane.tsx'), 'utf8');
  check('the chat has no second input: the swarm types in the command bar', !pane.includes('<textarea'));
  check('Reply hands the label to the caller, which aims that bar', pane.includes('onReplyTo'));
  check('the live line is drawn from the agent record, not from a message', pane.includes('agentWorkLine(agent)'));
  check('sub-agents are read from the transient store', pane.includes('useSubagentStore'));
  const dock = readFileSync(join(ROOT, 'src', 'renderer', 'components', 'swarm', 'SwarmDock.tsx'), 'utf8');
  check('the dock imports the chat rather than keeping a second copy', dock.includes("from './SwarmChatPane'"));
  check('the Agent tab has no send box of its own either', !dock.includes('ssd-compose'));
  const css = ['swarm-styles.css', 'swarm-launch.css'].map(f => readFileSync(join(ROOT, 'src', 'renderer', 'components', 'swarm', f), 'utf8')).join('');
  check('the conversation is laid out top-down, not pinned to the floor', css.includes('.ssc-list { display: flex; flex-direction: column;') && !css.includes('.ssc-list { margin-top: auto'));
  check('motion is optional', css.includes('@media (prefers-reduced-motion: reduce)'));
}

{
  const boot = 'Welcome to Claude Code\r\n\r\n\x1b[2m────────────────────────────────\x1b[0m\r\n> \r\n\x1b[2m────────────────────────────────\x1b[0m\r\n';
  check('a rule is not activity text', extractActivityText(boot) === 'Welcome to Claude Code', extractActivityText(boot));
  check('a rule with nothing above it is nothing', extractActivityText('━━━━━━━━━━━━━━━━━━\n') === null);
  check('one edge of a framed prompt is not activity text either', extractActivityText('╭──────────╮\r\n│ >        │\r\n╰──────────╯\r\n') === null);
  check('a rule under a real line does not hide the line', extractActivityText('Read src/roster.ts\n────────────\n') === 'Read src/roster.ts');
  check('a rule with words in it is still a line', extractActivityText('── plan ──\n') === '── plan ──');
  check('with nothing scraped the live line says it is working, never nothing', agentWorkLine({ sessionId: 's', status: 'running', activityText: '' }) === 'working…');
  check('the live line never prints a bare rule', !/^[─━═—–]+$/u.test(agentWorkLine({ sessionId: 's', status: 'running', activityText: extractActivityText('────────\n') ?? '' })));
}

{
  check('no delivery, no line', deliveryLine(undefined) === null && deliveryLine([]) === null);
  check('a typed line says who has it', deliveryLine([{ label: 'Coordinator 1', state: 'typed' }]) === 'Delivered to Coordinator 1');
  check('a busy agent is said to answer after its step',
    deliveryLine([{ label: 'Coordinator 1', state: 'typed' }, { label: 'Builder 1', state: 'busy' }]) === 'Delivered to Coordinator 1 · Builder 1 is busy, will answer after its current step');
  check('a held line covers a silent terminal as well as an unanswered prompt', deliveryLine([{ label: 'Builder 1', state: 'held' }]) === 'Held: Builder 1 is not ready to receive input');
  check('a standby worker is starting, a done one coming back, a silent one is in its inbox',
    deliveryLine([{ label: 'Builder 2', state: 'started' }, { label: 'Scout 1', state: 'respawned' }, { label: 'Builder 3', state: 'inbox' }])
      === 'Builder 2 starting for this · Scout 1 coming back for this · Sent to Builder 3\'s inbox');
  const pane = readFileSync(join(ROOT, 'src', 'renderer', 'components', 'swarm', 'SwarmChatPane.tsx'), 'utf8');
  check('the pane draws the delivery line under the operator\'s run only', pane.includes('b.mine ? deliveryLine(last.delivery) : null') && pane.includes('ssc-delivery'));
}

{
  check('durations read the way a person says them', shortDuration(45_000) === '45s' && shortDuration(3_600_000) === '1h 00m');
  const now = new Date(2026, 0, 15, 12, 0, 0).getTime();
  check('today and yesterday are said in words', dayLabel(now - 3_600_000, now) === 'Today' && dayLabel(now - 86_400_000, now) === 'Yesterday');
}

console.log(failed === 0 ? '\nAll chat checks passed.' : `\n${failed} chat check(s) FAILED.`);
process.exit(failed === 0 ? 0 : 1);
