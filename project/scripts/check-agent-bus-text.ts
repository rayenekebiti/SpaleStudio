import assert from 'node:assert/strict';
import { agentBusWords } from '../src/renderer/lib/agent-bus-text';

assert.equal(agentBusWords('{"bridge":2280,"reply_to":"Luna","text":"Not me.\\nI am on OpenCode."}'), 'Not me. I am on OpenCode.');
assert.equal(agentBusWords(JSON.stringify({ bridge: 1, reply_to: 'Iris', text: JSON.stringify({ bridge: 2, text: 'hi' }) })), 'hi');
assert.equal(agentBusWords('{"bridge":3,"text":"see this","attachments":["a.png","b.txt"]}'), 'see this (2 files attached)');
const odd = '{"bridge":4,"text":"hi","run":"rm -rf"}';
assert.equal(agentBusWords(odd), odd);
assert.equal(agentBusWords('  plain   words '), 'plain words');
assert.equal(agentBusWords('{"text": "unterminated'), '{"text": "unterminated');

console.log('agent bus text: envelopes unwrap, everything else stays visible');
