const path = require('path');
const os = require('os');

function isDriveRootOrHome(target) {
  try {
    const norm = path.resolve(target);
    if (path.parse(norm).root === norm) return true;
    if (/^\\\\[^\\/]+[\\/][^\\/]+[\\/]?$/.test(norm)) return true;
    if (path.relative(path.resolve(os.homedir()), norm) === '') return true;
    if (path.relative(path.dirname(path.resolve(os.homedir())), norm) === "") return true;
    const forbidden = [
      process.env.APPDATA,
      process.env.LOCALAPPDATA,
      process.env.ProgramData,
      process.env.SystemRoot ?? process.env.windir,
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
    ];
    for (const raw of forbidden) {
      if (!raw) continue;
      const dir = path.resolve(raw);
      const rel = path.relative(dir, norm);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return true;
    }
    return false;
  } catch { return true; }
}

const home = os.homedir();
const cases = [
  ['C:\\', true, 'drive root'],
  ['\\\\server\\share', true, 'UNC share root'],
  [home, true, 'home itself'],
  [path.join(home, '..'), true, 'home\\.. — the audit found this walked past'],
  ['C:\\Users', true, 'every account on the machine'],
  [process.env.APPDATA, true, 'roaming profile'],
  [path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'),
    true, 'the Startup folder — the actual clone attack'],
  [path.join(process.env.LOCALAPPDATA, 'Programs'), true, 'where our own programs install'],
  [process.env.SystemRoot, true, 'C:\\Windows'],
  [path.join(process.env.SystemRoot, 'Temp'), true, 'inside C:\\Windows — no door beside the wall'],
  [process.env.ProgramFiles, true, 'Program Files'],

  ['D:\\examples\\demo-project', false, 'a real project'],
  ['D:\\SpaleStudio', false, 'another real project'],
  [path.join(home, 'Desktop', 'thing'), false, 'under home, but not home'],
  [path.join(home, 'code', 'new-clone'), false, 'a clone destination that does not exist yet'],
];

let bad = 0;
for (const [p, want, why] of cases) {
  const got = isDriveRootOrHome(p);
  const ok = got === want;
  if (!ok) bad++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${(got ? 'refused' : 'allowed').padEnd(8)} ${why}`);
  if (!ok) console.log(`         path: ${p}`);
}
console.log(bad ? `\n${bad} wrong` : '\nevery case correct');
process.exit(bad ? 1 : 0);
