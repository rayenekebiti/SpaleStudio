import { SWARM_SNAPSHOT_KEY, claimLegacy, isUnder, projectDirOf, snapshotKeyFor } from '../src/renderer/lib/swarm/snapshot-scope';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, detail ?? ''); }
}

check('no project reads the old single key', snapshotKeyFor(null) === SWARM_SNAPSHOT_KEY);
check('a project has a key of its own', snapshotKeyFor('proj_1') === `${SWARM_SNAPSHOT_KEY}:proj_1` && snapshotKeyFor('proj_2') !== snapshotKeyFor('proj_1'));

check('the project folder is the .spv file\'s folder', projectDirOf('D:\\examples\\pf\\pf.spv') === 'D:\\examples\\pf' && projectDirOf('/home/s/pf/pf.spv') === '/home/s/pf' && projectDirOf(null) === null);
check('isUnder: the folder itself, a child, not a sibling with the same prefix',
  isUnder('D:\\examples\\pf', 'D:/examples/pf') && isUnder('d:/examples/pf/src', 'D:\\examples\\pf') && !isUnder('D:\\examples\\pf2', 'D:\\examples\\pf') && !isUnder(undefined, 'D:\\x'));

const legacy = {
  stamped: { workspaceId: 'stamped', projectId: 'proj_1', rootPath: 'C:\\elsewhere' },
  other: { workspaceId: 'other', projectId: 'proj_2', rootPath: 'D:\\examples\\pf' },
  inside: { workspaceId: 'inside', rootPath: 'D:\\examples\\pf\\app' },
  outside: { workspaceId: 'outside', rootPath: 'D:\\examples\\site' },
  default: { workspaceId: 'default', rootPath: 'D:\\examples\\pf' },
};
const { claimed, rest } = claimLegacy(legacy, 'proj_1', 'D:\\examples\\pf');
check('a record stamped with the project is claimed wherever it works', 'stamped' in claimed);
check('one stamped with another project is not, even inside the folder', 'other' in rest && !('other' in claimed));
check('an unstamped record working inside the project folder is claimed', 'inside' in claimed && 'default' in claimed);
check('an unstamped record elsewhere is left for its owner', 'outside' in rest);
check('a claimed record carries the project id from now on', Object.values(claimed).every((r) => r.projectId === 'proj_1'));
check('nothing is lost or doubled', Object.keys(claimed).length + Object.keys(rest).length === Object.keys(legacy).length);
const none = claimLegacy(legacy, 'proj_3', null);
check('a project with no folder claims only what is stamped for it', Object.keys(none.claimed).length === 0);

if (failures) { console.log(`\n${failures} swarm-scope check(s) failed.`); process.exit(1); }
console.log('\nAll swarm-scope checks passed.');
