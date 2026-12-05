import assert from 'node:assert/strict';
import { reorderSlots } from '../src/renderer/lib/swarm/reorder-slots';

const slots = ['coordinator', 'builder', 'builder', 'reviewer', 'verifier', 'scout'].map((role, i) =>
  Object.freeze({ id: `slot-${i}`, role, model: `model-${i}`, effort: 'high', autoApprove: i % 2 === 0 }));
const original = [...slots];
Object.freeze(slots);
let checks = 0;
for (const source of slots) for (const target of slots) for (const edge of ['before', 'after'] as const) {
  const next = reorderSlots(slots, source.id, target.id, edge);
  assert.deepEqual(slots, original);
  assert.equal(next.length, slots.length);
  assert.equal(new Set(next.map(slot => slot.id)).size, slots.length);
  for (const slot of next) assert.equal(slot, slots.find(item => item.id === slot.id));
  if (source === target) assert.equal(next, slots);
  else {
    assert.equal(next.indexOf(source), next.indexOf(target) + (edge === 'before' ? -1 : 1));
    assert.deepEqual(next.filter(slot => slot !== source), slots.filter(slot => slot !== source));
  }
  checks++;
}
assert.equal(reorderSlots(slots, 'missing', slots[0].id, 'before'), slots);
assert.equal(reorderSlots(slots, slots[0].id, 'missing', 'before'), slots);
assert.equal(reorderSlots(slots, slots[0].id, slots[1].id, 'before'), slots);
assert.equal(reorderSlots(slots, slots[1].id, slots[0].id, 'after'), slots);
const empty: { id: string }[] = [];
assert.equal(reorderSlots(empty, 'missing', 'missing', 'after'), empty);
console.log(`${checks + 5} swarm reorder checks passed.`);
