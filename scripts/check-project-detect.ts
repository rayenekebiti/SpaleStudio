import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';


interface Bridge {
  fsListNames?: (dir: string) => Promise<string[]>;
  fsReadDirectory?: (dir: string) => Promise<Array<{ name: string }>>;
  pickerListFolders?: (dir: string) => Promise<{ ok: boolean; folders?: Array<{ name: string }> }>;
}

function shell(trustedRoots: string[] = []): Bridge {
  const inside = (dir: string) =>
    trustedRoots.some((root) => {
      const rel = path.relative(root, path.resolve(dir));
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });

  return {
    fsListNames: async (dir) => {
      if (!inside(dir)) throw new Error('That folder is not one you have trusted.');
      return fs.readdirSync(dir);
    },
    fsReadDirectory: async (dir) => fs.readdirSync(dir).map((name) => ({ name })),
    pickerListFolders: async (dir) => ({
      ok: true,
      folders: fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => ({ name: e.name })),
    }),
  };
}

function install(bridge: Bridge) {
  (globalThis as Record<string, unknown>).window = { spalestudio: bridge };
}


let failures = 0;
function check(what: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  install(shell());
  const { readFolder, readingSentence, markersIn } = await import('../src/renderer/lib/project-markers');

  const renderer = process.cwd();
  const tauri = [path.resolve(renderer, 'src-tauri')].find((p) =>
    fs.existsSync(path.join(p, 'Cargo.toml')),
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-detect-'));
  const empty = path.join(tmp, 'empty');
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(empty);
  fs.mkdirSync(plain);
  fs.writeFileSync(path.join(plain, 'notes.txt'), 'hello');
  fs.writeFileSync(path.join(plain, 'photo.jpg'), 'x');

  let refused = false;
  try {
    await shell().fsListNames!(renderer);
  } catch {
    refused = true;
  }
  check('fsListNames refuses an untrusted folder (this is why the list was empty)', refused);

  const self = await readFolder(renderer);
  const names = self.markers.map((m) => m.name);
  check('this repo is read while untrusted', self.state === 'found', `state=${self.state}`);
  check('  package.json found', names.includes('package.json'), names.join(', '));
  check('  .git found', names.includes('.git'));
  check('  tsconfig.json found', names.includes('tsconfig.json'));
  check(
    '  package.json is called an npm project',
    self.markers.some((m) => m.name === 'package.json' && m.means === 'npm project'),
  );

  if (tauri) {
    const shellRepo = await readFolder(tauri);
    check(
      'the Tauri shell reads as a Rust crate',
      shellRepo.markers.some((m) => m.name === 'Cargo.toml' && m.means === 'Rust crate'),
      shellRepo.markers.map((m) => `${m.name}=${m.means}`).join(', '),
    );
  } else {
    console.log('  --   the Tauri shell is not on this machine; skipped');
  }

  const e = await readFolder(empty);
  check('an empty folder reads as empty', e.state === 'empty' && e.markers.length === 0, e.state);
  check(
    '  and says one plain sentence',
    readingSentence(e) === 'Nothing here yet — an empty folder.',
    readingSentence(e),
  );

  const p = await readFolder(plain);
  check('a folder of ordinary files is not called empty', p.state === 'plain', p.state);
  check('  and counts what is in it', readingSentence(p).includes('2'), readingSentence(p));

  install({ pickerListFolders: shell().pickerListFolders });
  const viaPicker = await readFolder(renderer);
  check(
    'with only the picker door, .git is still found',
    viaPicker.markers.some((m) => m.name === '.git'),
    viaPicker.state,
  );

  install({});
  const blind = await readFolder(renderer);
  check('a folder that cannot be read is not reported empty', blind.state === 'unreadable', blind.state);
  check('  and says so', readingSentence(blind) === 'This folder could not be read.');

  check('MAKEFILE is a Makefile', markersIn(['MAKEFILE']).some((m) => m.means === 'make build'));
  check('a build folder is not a Bazel package', markersIn(['build']).length === 0);
  check('BUILD is', markersIn(['BUILD']).some((m) => m.means === 'Bazel package'));
  check('a .spv file is a SpaleStudio project', markersIn(['Website.spv']).some((m) => m.means === 'SpaleStudio project'));

  const modal = fs.readFileSync(
    path.join(renderer, 'src', 'renderer', 'components', 'modals', 'TrustPromptModal.tsx'),
    'utf8',
  );
  check('the dialog reads the folder itself', /readFolder\s*\(/.test(modal));

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failures ? `\ncheck-project-detect: ${failures} wrong` : '\ncheck-project-detect: OK');
  process.exit(failures ? 1 : 0);
}

void main();
