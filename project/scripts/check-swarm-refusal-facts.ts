import assert from 'node:assert/strict';
import { swarmRefusalFacts } from '../src/renderer/lib/swarm/refusal-facts';
import { DIAGNOSTIC_SCHEMA } from '../src/shared/diagnostic-details';

const CLI_DIR = 'Swarm CLI directory differs from its installed profile';
const npm = 'C:\\Users\\someone\\AppData\\Roaming\\npm';
const bin = 'D:\\work\\.spalecontest\\swarms\\00112233445566\\bin';

const shapes = [
  swarmRefusalFacts(CLI_DIR, 'C:\\WINDOWS\\system32\\cmd.exe', ['/d', '/s', '/c', `${npm}\\claude.cmd`], [bin, npm]),
  swarmRefusalFacts(CLI_DIR, 'pwsh.exe', ['-ExecutionPolicy', 'Bypass', '-NoProfile', '-File', `${npm}\\codex.ps1`], [bin, npm]),
  swarmRefusalFacts(CLI_DIR, 'C:\\tools\\codex\\codex.exe', [], [bin, 'D:\\elsewhere']),
];
for (const facts of shapes) {
  assert.ok(facts);
  for (const [key, value] of Object.entries(facts)) {
    assert.ok((DIAGNOSTIC_SCHEMA.facts as readonly string[]).includes(key), `${key} is not in the schema`);
    assert.equal(typeof value, 'number', key);
    assert.ok(Number.isSafeInteger(value) && value >= 0, key);
  }
}

assert.deepEqual(shapes[0], { swarmRefusal: 1, swarmLauncherKind: 2, swarmScriptExt: 2, swarmArgCount: 4,
  swarmWrapperMatched: 1, swarmCliDirMatched: 1, swarmPathCount: 2 });

assert.deepEqual(shapes[1], { swarmRefusal: 1, swarmLauncherKind: 4, swarmScriptExt: 4, swarmArgCount: 5,
  swarmWrapperMatched: 1, swarmCliDirMatched: 1, swarmPathCount: 2 });

assert.deepEqual(shapes[2], { swarmRefusal: 1, swarmLauncherKind: 1, swarmScriptExt: 1, swarmArgCount: 0,
  swarmWrapperMatched: 0, swarmCliDirMatched: 0, swarmPathCount: 2 });

assert.equal(swarmRefusalFacts(CLI_DIR, 'cmd.exe', ['/c', `${npm}\\claude.cmd`], [bin, npm])?.swarmWrapperMatched, 0);
assert.equal(swarmRefusalFacts(CLI_DIR, 'cmd.exe', ['/d', '/s', '/c', `${npm}\\claude.cmd`, '--extra'], [bin, npm])?.swarmWrapperMatched, 0);

assert.equal(swarmRefusalFacts(CLI_DIR, 'C:\\Program Files\\nodejs\\node.exe', [`${npm}\\node_modules\\x\\cli.js`], [bin, npm])?.swarmLauncherKind, 5);

assert.equal(swarmRefusalFacts('Swarm helper directory changed', 'cmd.exe', [], [bin])?.swarmRefusal, 2);
assert.equal(swarmRefusalFacts('Swarm CLI profile differs from its resolved launch', 'D:\\evil\\x.exe', [`${npm}\\claude.cmd`], [bin, npm])?.swarmRefusal, 3);
assert.equal(swarmRefusalFacts('The reviewed launch could not be confirmed; it will not be replayed automatically. Error: Swarm executable paths must be absolute',
  'C:\\WINDOWS\\system32\\cmd.exe', ['/d', '/s', '/c', 'npm\\claude.cmd'], [bin, 'npm'])?.swarmRefusal, 4);
for (const other of ['Terminal history changed', 'RESOURCE_DEFERRED: waiting', '', 'Folder is not trusted']) {
  assert.equal(swarmRefusalFacts(other, 'cmd.exe', ['/d', '/s', '/c', `${npm}\\claude.cmd`], [bin, npm]), undefined, other);
}

assert.deepEqual(swarmRefusalFacts(CLI_DIR, undefined, undefined, undefined), { swarmRefusal: 1,
  swarmLauncherKind: 0, swarmScriptExt: 0, swarmArgCount: 0, swarmWrapperMatched: 0, swarmCliDirMatched: 0, swarmPathCount: 0 });

console.log('Swarm refusal facts: shapes are distinguishable and carry numbers only');
