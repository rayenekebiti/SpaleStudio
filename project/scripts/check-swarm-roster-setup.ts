import assert from 'node:assert/strict';
import { commonEngine, engineLine, engineOf, sameEngine } from '../src/renderer/lib/swarm/roster-setup';

let checks = 0;
const ok = (name: string, value: unknown) => { assert.equal(value, true, name); checks++; };

const claude = { agentType: 'claude' };
ok('an unset, an empty and a blank model are one default', sameEngine(claude, { agentType: 'claude', model: '', effort: '  ' }));
ok('another CLI is another setup', !sameEngine(claude, { agentType: 'codex' }));
ok('another model is another setup', !sameEngine({ agentType: 'claude', model: 'opus' }, { agentType: 'claude', model: 'sonnet' }));
ok('another effort is another setup', !sameEngine({ agentType: 'claude', effort: 'high' }, { agentType: 'claude' }));
assert.deepEqual(engineOf({ agentType: 'codex', model: ' gpt-5 ', effort: '' }), { agentType: 'codex', model: 'gpt-5', effort: undefined }); checks++;

const opus = { agentType: 'claude', model: 'opus', effort: 'high' };
assert.deepEqual(commonEngine([opus, opus, opus]), { engine: opus, count: 3 }); checks++;
assert.deepEqual(commonEngine([{ agentType: 'codex' }, opus, { ...opus, model: ' opus' }]), { engine: opus, count: 2 }); checks++;
assert.deepEqual(commonEngine([{ agentType: 'codex', effort: 'low' }, opus]), { engine: { agentType: 'codex', model: undefined, effort: 'low' }, count: 1 }); checks++;
assert.deepEqual(commonEngine([opus, { agentType: 'codex' }, { agentType: 'codex' }, opus]), { engine: opus, count: 2 }); checks++;
assert.deepEqual(commonEngine([]), { engine: { agentType: 'claude' }, count: 0 }); checks++;
assert.deepEqual(commonEngine([], 'codex'), { engine: { agentType: 'codex' }, count: 0 }); checks++;

assert.equal(engineLine(opus, 'Claude'), 'Claude · opus · high'); checks++;
assert.equal(engineLine({ agentType: 'claude', effort: 'high' }, 'Claude'), 'Claude · high'); checks++;
assert.equal(engineLine(claude, 'Claude (work)'), 'Claude (work)'); checks++;

const frozen = Object.freeze([Object.freeze({ agentType: 'claude', model: 'opus' }), Object.freeze({ agentType: 'codex' })]);
commonEngine(frozen); checks++;

console.log(`${checks} swarm roster setup checks passed.`);
