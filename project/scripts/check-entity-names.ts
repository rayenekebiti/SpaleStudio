import assert from 'node:assert/strict';
import {
  duplicateEntityNameMessage, entityNameError, entityNameKey, entityNamedLike, entityOwnerKey,
  freeEntityName, parseEntityOwnerKey,
} from '../src/shared/entity-names';

let passed = 0;
const pass = (name: string) => { passed++; console.log('PASS ' + name); };

{
  assert.equal(entityNameKey('  Spale   Studio '), 'spale studio');
  assert.equal(entityNameKey('SPALESTUDIO'), entityNameKey('spalestudio'));
  assert.equal(entityNameKey('Café'), entityNameKey('Café'), 'NFC: composed and decomposed é');
  assert.equal(entityNameKey('a b\tc﻿'), 'a b c', 'no-break space, tab and BOM read as spaces');
  assert.equal(entityNameKey('Ä'), 'ä');
  assert.equal(entityNameKey('   '), '');
  assert.notEqual(entityNameKey('spale studio'), entityNameKey('spalestudio'), 'a space inside is still a different name');
  pass('Names compare trimmed, collapsed, case-insensitive and in NFC');
}
{
  const spaces = [{ id: 's1', name: 'spalestudio' }, { id: 's2', name: 'Other' }];
  assert.equal(entityNamedLike(spaces, ' SpaleStudio ')?.id, 's1');
  assert.equal(entityNameError('space', spaces, 'SPALESTUDIO'), 'A Space named "SPALESTUDIO" already exists.');
  assert.equal(entityNameError('space', spaces, 'New one'), null);
  assert.equal(entityNameError('space', spaces, ''), null, 'blank is the field\'s own concern');
  assert.equal(entityNameError('space', spaces, 'spaleStudio', 's1'), null, 'renaming to its own name');
  assert.equal(entityNameError('space', spaces, 'spalestudio', 's2')?.startsWith('A Space named'), true);
  pass('A taken name is refused with the short sentence; its own name is not');
}
{
  const legacy = [{ id: 'old-1', name: 'Legacy' }, { id: 'old-2', name: 'Legacy' }];
  assert.equal(entityNameError('space', legacy, 'legacy', 'old-2'), null);
  assert.equal(entityNameError('space', legacy, 'Legacy'), duplicateEntityNameMessage('space', 'Legacy'));
  assert.equal(entityNameError('space', legacy, 'Legacy two', 'old-1'), null);
  pass('Existing duplicates stay; a rename to their own name is allowed, a new taker is not');
}
{
  const spaces = [{ id: 'x', name: 'spalestudio' }];
  const swarms = [{ id: 'x', name: 'spalestudio' }];
  const boards = [{ id: 'b', name: 'spalestudio' }];
  assert.equal(entityNameError('swarm', [], 'spalestudio'), null, 'a Swarm may share a Space\'s name');
  assert.equal(entityNameError('board', [], 'spalestudio'), null, 'a Board may share it too');
  assert.equal(entityNameError('space', spaces, 'spalestudio')?.includes('Space'), true);
  assert.equal(entityNameError('swarm', swarms, 'spalestudio'), 'A Swarm named "spalestudio" already exists.');
  assert.equal(entityNameError('board', boards, 'spalestudio'), 'A Board named "spalestudio" already exists.');
  assert.notEqual(entityOwnerKey('space', 'x'), entityOwnerKey('swarm', 'x'));
  assert.deepEqual(parseEntityOwnerKey('swarm:x'), { kind: 'swarm', id: 'x' });
  assert.equal(parseEntityOwnerKey('folder:x'), null);
  assert.equal(parseEntityOwnerKey(' space:x'), null);
  pass('Uniqueness is per kind: a Space, a Swarm and a Board may share a name, never an owner key');
}
{
  const list = [{ id: 'a', name: 'SpaleSpace' }, { id: 'b', name: 'SpaleSpace 2' }, { id: 'c', name: 'app' }];
  assert.equal(freeEntityName(list, 'SpaleSpace'), 'SpaleSpace 3');
  assert.equal(freeEntityName(list, 'spalespace 2'), 'spalespace 3', 'a trailing number is replaced, not stacked');
  assert.equal(freeEntityName(list, 'app'), 'app 2', 'a folder-named default moves on');
  assert.equal(freeEntityName(list, 'New'), 'New');
  assert.equal(freeEntityName(list, '', null, 'SpaleSwarm'), 'SpaleSwarm');
  assert.equal(freeEntityName(list, 'SpaleSpace', 'a'), 'SpaleSpace', 'its own name is free for itself');
  assert.equal(freeEntityName([{ id: 'x', name: 'Work (copy)' }], 'Work (copy)'), 'Work (copy) 2');
  for (let n = 0; n < 5; n++) {
    const next = freeEntityName(list, 'SpaleSpace');
    assert.equal(entityNamedLike(list, next), undefined, 'an automatic name never collides');
    list.push({ id: 'n' + n, name: next });
  }
  pass('A name the app makes up always lands on a free one ("X 2", "X 3")');
}
console.log(`\n${passed} entity name checks passed.`);
