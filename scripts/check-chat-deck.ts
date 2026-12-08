#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  canChat, deckCandidates, deckMembers, planIsEmpty, planReorder, planStack, planStackAll, planUnstack, planUnstackAll, shownTab,
  type DeckPlan, type DeckSession,
} from '../src/renderer/lib/chat-deck-model';

const agent = (id: string, over: Partial<DeckSession> = {}): DeckSession => ({ id, type: 'agent', cliId: 'claude', ...over });
const apply = (sessions: DeckSession[], plan: DeckPlan): DeckSession[] => sessions.map((session) => {
  const next = { ...session };
  if (session.id in plan.places) { if (plan.places[session.id] === null) delete next.chatDeck; else next.chatDeck = plan.places[session.id]!; }
  if (session.id in plan.faces) next.guiMode = plan.faces[session.id];
  return next;
});
const tabs = (sessions: DeckSession[]) => deckMembers(sessions).map((member) => member.id).join('');
const faces = (sessions: DeckSession[]) => sessions.map((session) => `${session.id}${session.guiMode ? 'c' : 't'}`).join(' ');

const space: DeckSession[] = [
  agent('a'), agent('b', { guiMode: true }), { id: 's', type: 'terminal' }, agent('c', { cliId: 'codex' }),
  agent('p', { background: true }), agent('o', { chatOwned: true }), { id: 'r', type: 'terminal', cliId: 'opencode' },
];
assert.equal(canChat({ id: 'x', type: 'terminal' }), false, 'a plain shell has no chat face');
assert.equal(canChat({ id: 'x', type: 'terminal', cliId: 'codex' }), true, 'a terminal running a CLI has one');
assert.deepEqual(deckCandidates(space).map((s) => s.id), ['a', 'b', 'c', 'r'], 'the agents of the Space on screen: not a shell, a parked Space\'s, or a standalone chat\'s');

let all = apply(space, planStackAll(space));
assert.equal(tabs(all), 'abcr', 'every agent is a tab, in the order of their tiles');
assert.equal(faces(all), 'ac bc st cc pt ot rc', 'each shows its chat; the shell and the others are untouched');
assert.equal(all.find((s) => s.id === 's')!.chatDeck, undefined, 'the shell keeps its tile');
assert.ok(planIsEmpty(planStackAll(all)), 'gathering again changes nothing');
assert.ok(planIsEmpty(planStackAll([{ id: 's', type: 'terminal' }])), 'a Space with no agent has no tabs to make');
const some = [agent('a'), agent('b', { chatDeck: 1 }), agent('c', { chatDeck: 0 }), agent('d')];
assert.equal(tabs(apply(some, planStackAll(some))), 'cbad');

let three = apply(all, planUnstack(all, 'b'));
assert.equal(tabs(three), 'acr', 'the tabs left behind close ranks');
assert.deepEqual(deckMembers(three).map((m) => m.chatDeck), [0, 1, 2]);
assert.equal(three.find((s) => s.id === 'b')!.guiMode, false, 'it comes back as its terminal');
assert.equal(three.find((s) => s.id === 'b')!.chatDeck, undefined);
assert.equal(apply(all, planUnstack(all, 'b', 'chat')).find((s) => s.id === 'b')!.guiMode, true, 'or as its chat, when asked');
assert.ok(planIsEmpty(planUnstack(all, 's')), 'a tile that is not a tab cannot be pulled out');
assert.ok(planIsEmpty(planUnstack(all, 'nobody')));

const joined = apply(three, planStack(three, 'b'));
assert.equal(tabs(joined), 'acrb', 'it joins at the end');
assert.equal(joined.find((s) => s.id === 'b')!.guiMode, true, 'showing its chat');
assert.ok(planIsEmpty(planStack(joined, 'b')), 'a tab cannot join twice');
assert.ok(planIsEmpty(planStack(joined, 's')), 'a shell cannot join');
assert.ok(planIsEmpty(planStack(joined, 'p')), 'nor a parked Space\'s agent');

assert.equal(tabs(apply(all, planReorder(all, 'a', 2))), 'bcar');
assert.equal(tabs(apply(all, planReorder(all, 'r', 0))), 'rabc');
assert.equal(tabs(apply(all, planReorder(all, 'b', 99))), 'acrb', 'past the end lands at the end');
assert.equal(tabs(apply(all, planReorder(all, 'c', -5))), 'cabr', 'before the start lands at the start');
assert.ok(planIsEmpty(planReorder(all, 'b', 1)), 'a tab dropped where it stood changes nothing');
assert.ok(planIsEmpty(planReorder(all, 's', 0)), 'a tile that is not a tab has no place to move');
const moved = planReorder(all, 'a', 1);
assert.deepEqual(Object.keys(moved.places).sort(), ['a', 'b'], 'only the tabs whose place changed are written');

const grid = apply(all, planUnstackAll(all));
assert.equal(tabs(grid), '', 'no tabs are left');
assert.equal(faces(grid), 'at bt st ct pt ot rt', 'every tile is a terminal again');
assert.ok(planIsEmpty(planUnstackAll(grid)));

const tied = [agent('a', { chatDeck: 0 }), agent('b', { chatDeck: 0 }), agent('c', { chatDeck: 0 })];
assert.equal(tabs(tied), 'abc');
assert.equal(tabs(apply(tied, planReorder(tied, 'c', 0))), 'cab', 'and a reorder writes whole places again');
assert.equal(tabs([agent('a', { chatDeck: 0 }), agent('b', { chatDeck: 1, background: true })]), 'a');

assert.equal(shownTab(['a', 'b', 'c'], 'b', 'a'), 'b', 'the active terminal, when it is a tab');
assert.equal(shownTab(['a', 'b', 'c'], 's', 'c'), 'c', 'else the one last shown');
assert.equal(shownTab(['a', 'b', 'c'], 's', 'gone'), 'a', 'else the first');
assert.equal(shownTab(['a', 'b', 'c'], null, null), 'a');
assert.equal(shownTab([], 'a', 'a'), null);

const root = join(__dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const app = read('src/renderer/App.tsx');
assert.match(app, /visibleSessions = sessions\.filter\(\(s\) => !s\.background && !detachedIds\.has\(s\.id\) && s\.chatDeck === undefined\)/, 'the grid leaves out a tile that stands among the tabs');
assert.ok(app.indexOf('syncChatDeckBlock();') > app.indexOf('prevSessionIdsRef.current = currentVisibleIds;'), 'the tabs\' block is settled after the grid has its cells');
const panel = read('src/renderer/components/terminal/TerminalPanel.tsx');
assert.match(panel, /if \(amongChatTabs && !props\.deck && !props\.embedded && !props\.isFloating\) return null;/, 'only the tabs\' block draws a tile that stands among them');
assert.match(read('src/renderer/components/terminal/ChatDeck.tsx'), /<TerminalPanel session=\{member\} embedded deck visible=\{on\}/, 'the block draws each tab\'s own tile, the one on show visible');
assert.match(read('src/renderer/stores/project-store.ts'), /chatDeck: s\.chatDeck,/, 'a tab\'s place is saved with the project');
assert.match(read('src/renderer/stores/enhanced-workspace-store.ts'), /chatDeck: s\.chatDeck[,} ]/, 'and with the workspace');
assert.match(read('src/renderer/lib/saved-terminal-continuation.ts'), /Number\.isInteger\(config\.chatDeck\) && config\.chatDeck >= 0\) session\.chatDeck = config\.chatDeck;/, 'and restored only as a whole number');

const dock = read('src/renderer/stores/dock-store.ts');
assert.match(dock, /normalizeTerminalGridItems\(items \|\| \[\]\)\.filter\(\(item\) => !amongChatTabs\(item\.sessionId\)\)/, "a re-tile never gives a tab's tile a cell");
assert.match(dock, /addTerminalToGrid: \(item, activeSessionId\) => \{\s*if \(amongChatTabs\(item\.sessionId\)\) return;/, 'nor does appending one');
assert.match(dock, /sessions\.filter\(\(session\) => !session\.background && session\.chatDeck === undefined\)/, "nor the dock's own list of the terminals on screen");

const header = read('src/renderer/components/terminal/TerminalHeader.tsx');
assert.match(header, /className="terminal-view-switch"[\s\S]{0,900}onClick=\{\(\) => onChatViewChange\(true\)\} onDoubleClick=\{onChatTabs\}/, "an agent tile's switch is Terminal | Chat and nothing else: a double press on Chat is the way into the tabs, not a third button");
assert.match(header, /onClick=\{\(\) => onChatViewChange\(false\)\} onDoubleClick=\{onAllTerminals\}/, 'and a double press on Terminal is the way back out, for every agent');
assert.doesNotMatch(header, /terminal-view-tabs/, 'the Tabs button is gone');
assert.match(panel, /onAllTerminals=\{chatAvailable && !isFloating && !liveSession\.background \? \(\) => \{ allToTerminals\(\); \} : undefined\}/, 'offered where the tabs are offered');
assert.match(panel, /onChatTabs=\{chatAvailable && !isFloating && !liveSession\.background \? \(\) => \{ if \(hasChatTabs\(\)\) addToChatTabs\(session\.id\); else showAllAsChatTabs\(session\.id\); \} : undefined\}/, "it gathers the Space's agents, or joins the tabs once there are some; a shell, a floating window and a parked Space have none");
assert.match(read('src/shared/constants.ts'), /\{ id: 'toggleChatTabs', label: '[^']+', keys: 'Ctrl\+Alt\+C', category: 'Layout' \}/, 'the shortcut is listed, so it can be rebound');
const keys = read('src/renderer/hooks/useShortcuts.ts');
assert.match(keys, /if \(stepChatTab\(e\.shiftKey \? -1 : 1\)\) return;/, 'Ctrl+Tab walks the tabs while working in them');
assert.match(keys, /if \(jumpToChatTab\(parseInt\(e\.key\) - 1\)\) return;/, 'and Ctrl+1..9 jumps to one');
assert.match(app, /id: 'chat-tabs', label: 'Space: Chat tabs/, 'the palette gathers them');
assert.match(app, /id: 'chat-tabs-back', label: 'Space: Back to grid/, 'and sends them back');
assert.match(read('src/renderer/components/dock/DockLayout.tsx'), /HEADERLESS_PANELS = new Set\(\['terminal', 'agent', 'editor', 'chat-deck'\]\)/, "the tabs' block draws its own row: the dock gives it no second frame");

console.log('PASS chat deck: candidates, gathering, pulling out, joining, reordering, back to grid, the tab on show, where the tabs are drawn and saved, and the ways in');
