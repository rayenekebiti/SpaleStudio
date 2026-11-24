import assert from 'node:assert/strict';
import { focusLocationMarkers } from '../src/renderer/lib/presence/focus-markers';
import type { EditorMarker } from '../src/renderer/lib/presence/editor';
import type { AgentFocusTarget, FocusAgent } from '../src/renderer/lib/swarm/agent-focus';
import type { PresenceMark } from '../src/renderer/stores/presence-store';
const agents: FocusAgent[] = ['a', 'b'].map(sessionId => ({ sessionId, root: 'D:/same', label: sessionId, accent: '#999', active: true }));
const file = 'D:/same/code.ts', text = 'first line\nsecond line\nlast';
const target = (line: number, column?: number): AgentFocusTarget => ({ path: file, line, column, at: 100, source: 'tool' });
const run = (patch: Partial<Parameters<typeof focusLocationMarkers>[0]> = {}) => focusLocationMarkers({ saved: [], marks: [], agents,
  locations: new Map([['a', target(1, 3)], ['b', target(2, 4)], ['foreign', target(3, 2)]]),
  file, text, following: 'a', pinned: null, now: 100, ...patch });
const checks: string[] = [];
function check(name: string, fn: () => void) { fn(); checks.push(name); }
check('global view places both owned agents at distinct exact coordinates', () => {
  assert.deepEqual(run().map(m => [m.key, m.pos, m.focused]), [['a', 2, true], ['b', 14, false]]);
});
check('pinned view includes only the pinned agent', () => assert.deepEqual(run({ following: 'b', pinned: 'b' }).map(m => m.key), ['b']));
check('unknown file-only location never invents an offset', () => assert.equal(run({ locations: new Map([['a', { path: file, at: 100, source: 'tool' }]]) })[0].pos, null));
check('an imprecise writing row never claims a precise column', () => assert.equal(run({ locations: new Map([['a', { ...target(2), writing: true }]]) })[0].pos, null));
check('a unique tool excerpt resolves the actual changed phrase', () => assert.equal(run({ locations: new Map([['a', { ...target(2), writing: true, excerpt: 'second' }]]) })[0].pos, 17));
const saved: EditorMarker = { key: 'a', label: 'a', accent: '#999', pos: 5, span: { from: 2, to: 5 }, fidelity: 'exact', at: 120, tier: 'active' };
const mark: PresenceMark = { agentId: 'a', label: 'a', accent: '#999', path: file, at: 120, kind: 'edit', source: 'hook', fidelity: 'exact', confidence: 'certain' };
check('newer exact save is preserved against earlier terminal coordinates', () => assert.deepEqual(run({ saved: [saved], marks: [mark] })[0].span, saved.span));
check('newer location in another file removes the stale marker', () => assert.equal(run({ saved: [saved], marks: [mark], locations: new Map([['a', { ...target(2), path: 'D:/same/other.ts', at: 130 }]]) }).some(m => m.key === 'a'), false));
check('foreign saved marks and targets are excluded even in the same file', () => assert.equal(run({ saved: [{ ...saved, key: 'foreign' }] }).some(m => m.key === 'foreign'), false));
check('CRLF locations match CodeMirror LF offsets', () => assert.equal(run({ text: text.replaceAll('\n', '\r\n') })[1].pos, 14));
check('waiting for the file read does not manufacture a marker', () => assert.deepEqual(run({ text: null }), []));
check('paused following retains simultaneous markers without a focused agent', () => assert.ok(run({ following: null }).every(m => !m.focused)));
check('retained stopped-agent targets cannot recreate a removed cursor', () => assert.deepEqual(run({ agents: agents.map(a => ({ ...a, active: false })), saved: [saved] }), []));
console.log(JSON.stringify({ passed: checks.length, checks }));
