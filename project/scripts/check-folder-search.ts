import { readFileSync } from 'node:fs';
import { join } from 'node:path';

async function main() {
  const {
    searchFolders, matchesQuery, shouldEnterFolder, sortHits,
    HERE_LIMITS, COMPUTER_LIMITS, SKIPPED_FOLDERS,
  } = await import('../src/renderer/lib/folder-search');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }


  type Disk = Record<string, string[] | null>;
  const key = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

  function diskOf(entries: Disk) {
    const map = new Map<string, string[] | null>();
    for (const [k, v] of Object.entries(entries)) map.set(key(k), v);
    let calls = 0;
    const list = async (dir: string) => {
      calls += 1;
      const names = map.get(key(dir));
      if (names === undefined || names === null) return null;
      return names.map((n) => ({ name: n, path: `${dir.replace(/\\+$/, '')}\\${n}` }));
    };
    return { list, listed: () => calls };
  }

  const tree: Disk = {
    'D:\\': ['examples', 'SpaleStudio'],
    'D:\\examples': ['spale-docs', 'node_modules', '.cache', 'demo-notes'],
    'D:\\examples\\spale-docs': ['src', 'public'],
    'D:\\examples\\spale-docs\\src': ['pages', 'spale-parts'],
    'D:\\examples\\spale-docs\\src\\pages': ['spale-deep'],
    'D:\\examples\\spale-docs\\src\\pages\\spale-deep': [],
    'D:\\examples\\spale-docs\\public': [],
    'D:\\examples\\spale-docs\\src\\spale-parts': [],
    'D:\\examples\\node_modules': ['spale-never-walked'],
    'D:\\examples\\node_modules\\spale-never-walked': [],
    'D:\\examples\\.cache': ['spale-hidden'],
    'D:\\examples\\.cache\\spale-hidden': [],
    'D:\\examples\\demo-notes': [],
    'D:\\SpaleStudio': ['src'],
    'D:\\SpaleStudio\\src': [],
    'C:\\': ['Users', 'Windows', 'Program Files'],
    'C:\\Users': ['alex'],
    'C:\\Users\\alex': ['Desktop', 'AppData'],
    'C:\\Users\\alex\\Desktop': ['spale-desktop-thing'],
    'C:\\Users\\alex\\Desktop\\spale-desktop-thing': [],
    'C:\\Users\\alex\\AppData': ['spale-appdata-never'],
    'C:\\Users\\alex\\AppData\\spale-appdata-never': [],
    'C:\\Windows': ['spale-windows-never'],
    'C:\\Windows\\spale-windows-never': [],
    'C:\\Program Files': ['spale-pf-never'],
    'C:\\Program Files\\spale-pf-never': [],
  };

  const names = (r: { hits: Array<{ name: string }> }) => r.hits.map((h) => h.name);

  {
    check('a name matches on any part of it, in any case', matchesQuery('SpaleStudio', 'ales') && matchesQuery('spalestudio', 'SPALE'));
    check('and not fuzzily — a picker whose top row is a surprise is worse than none',
      !matchesQuery('PortfolioSite', 'posi'));
    check('an empty query matches nothing at all', !matchesQuery('anything', '') && !matchesQuery('anything', '   '));

    for (const skipped of SKIPPED_FOLDERS) {
      if (!shouldEnterFolder(skipped, 'x')) continue;
      check(`never walked into: ${skipped}`, false);
    }
    check(`never walked into any of the ${SKIPPED_FOLDERS.length} named folders`,
      SKIPPED_FOLDERS.every((n) => !shouldEnterFolder(n, 'x')));
    check('and the names are matched however they are cased', !shouldEnterFolder('NODE_MODULES', 'x'));
    check('a dot-folder is skipped', !shouldEnterFolder('.cache', 'spale'));
    check('unless the query itself starts with a dot', shouldEnterFolder('.cache', '.spalecontest'));
    check('but a dot query does not reopen the named ones', !shouldEnterFolder('.git', '.spalecontest'));
    check('an ordinary folder is always walked into', shouldEnterFolder('examples', 'spale'));
  }

  {
    const { list } = diskOf(tree);
    const r = await searchFolders({ roots: ['D:\\examples'], query: 'spale', list });
    check('finds a direct child', names(r).includes('spale-docs'));
    check('and one three levels down', names(r).includes('spale-deep'), names(r));
    check('a folder that matched is still walked into',
      names(r).includes('spale-docs') && names(r).includes('spale-parts'), names(r));
    check('never enters node_modules', !names(r).includes('spale-never-walked'), names(r));
    check('never enters a dot-folder for a query with no dot', !names(r).includes('spale-hidden'), names(r));
    check('a folder that does not match is not a hit', !names(r).includes('demo-notes'));
    check('the walk finished on its own terms', r.stop === 'done', r.stop);

    const dotted = await searchFolders({ roots: ['D:\\examples'], query: '.cache', list });
    check('a dot query finds the dot-folder itself', names(dotted).includes('.cache'), names(dotted));

    const deep = await searchFolders({ roots: ['D:\\examples'], query: 'spale', limits: { ...HERE_LIMITS, depth: 2 }, list });
    check('a shallower depth genuinely stops it', !names(deep).includes('spale-deep'), names(deep));
  }

  {
    const { list } = diskOf(tree);
    const r = await searchFolders({ roots: ['D:\\examples'], query: 'spale', list });
    const depths = r.hits.map((h) => h.depth);
    check('hits arrive shallowest first', depths.every((d, i) => i === 0 || depths[i - 1] <= d), depths);
    const streamed: string[] = [];
    await searchFolders({ roots: ['D:\\examples'], query: 'spale', list, onHit: (h) => streamed.push(h.name) });
    check('and they are streamed in that order, not handed over at the end',
      streamed.length === r.hits.length && streamed[0] === r.hits[0].name, streamed);
    check('sortHits keeps that order and settles ties by name',
      sortHits([
        { name: 'b', path: 'x\\b', depth: 2 },
        { name: 'c', path: 'x\\c', depth: 1 },
        { name: 'a', path: 'x\\a', depth: 1 },
      ]).map((h) => h.name).join('') === 'acb');
  }

  {
    const { list } = diskOf(tree);
    const places = ['C:\\Users\\alex', 'C:\\Users\\alex\\Desktop', 'C:\\', 'D:\\'];
    const r = await searchFolders({ roots: places, query: 'spale', limits: COMPUTER_LIMITS, list });
    check('reaches a project on another drive', names(r).includes('SpaleStudio'), names(r));
    check('reaches what is on the Desktop, because the Desktop is a root of its own',
      names(r).includes('spale-desktop-thing'), names(r));
    check('never enters AppData', !names(r).includes('spale-appdata-never'), names(r));
    check('never enters Windows', !names(r).includes('spale-windows-never'), names(r));
    check('never enters Program Files', !names(r).includes('spale-pf-never'), names(r));
    check('the same folder reached two ways is listed once',
      names(r).filter((n) => n === 'spale-desktop-thing').length === 1, names(r));
  }

  {
    const wide: Disk = { 'D:\\wide': Array.from({ length: 5000 }, (_, i) => `spale-${i}`) };
    for (let i = 0; i < 5000; i++) wide[`D:\\wide\\spale-${i}`] = [];
    const { list } = diskOf(wide);
    const r = await searchFolders({ roots: ['D:\\wide'], query: 'spale', list });
    check('five thousand matches are cut to the cap', r.hits.length === HERE_LIMITS.cap, r.hits.length);
    check('and it says it was cut short', r.stop === 'cap', r.stop);
  }

  {
    let clock = 0;
    const endless = async (dir: string) => {
      clock += 300;
      return [{ name: 'x', path: `${dir}\\x` }, { name: 'y', path: `${dir}\\y` }];
    };
    const r = await searchFolders({
      roots: ['D:\\endless'], query: 'zzz', list: endless, now: () => clock,
      limits: { depth: 50, cap: 1000, budgetMs: 2000 },
    });
    check('a walk with no bottom stops on the clock', r.stop === 'time', r.stop);
    check('and it stopped near the budget, not long after it', r.scanned <= 20, r.scanned);
  }

  {
    const { list, listed } = diskOf(tree);
    let live = true;
    const r = await searchFolders({
      roots: ['D:\\examples'], query: 'spale', list,
      cancelled: () => { const was = live; live = false; return !was; },
    });
    check('a keystroke retires the walk', r.stop === 'cancelled', r.stop);
    check('and it stops between listings, not at the next level', listed() <= 1, listed());
  }

  {
    const denied: Disk = {
      'D:\\p': ['locked', 'spale-after'],
      'D:\\p\\locked': null,
      'D:\\p\\spale-after': [],
    };
    const { list } = diskOf(denied);
    const r = await searchFolders({ roots: ['D:\\p'], query: 'spale', list });
    check('a folder Windows will not open costs one folder, not the search',
      names(r).includes('spale-after') && r.stop === 'done', r);
    const gone = await searchFolders({ roots: ['D:\\nothing-here'], query: 'spale', list });
    check('a root that is not there answers nothing rather than throwing', gone.hits.length === 0 && gone.stop === 'done');
    check('an empty query is answered without touching the disk at all',
      (await searchFolders({ roots: ['D:\\p'], query: '  ', list })).hits.length === 0);
  }

  {
    const src = readFileSync(join(__dirname, '..', 'src', 'renderer', 'lib', 'folder-search.ts'), 'utf8');
    check('the walker reads the disk through one door and no other',
      src.includes("from './folder-probe'") && !/fsRead|fsSearch|fsStat|readFile/.test(src));

    const probe = readFileSync(join(__dirname, '..', 'src', 'renderer', 'lib', 'folder-probe.ts'), 'utf8');
    check('and that door lists folder names only', probe.includes('pickerListFolders'));

    const picker = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'common', 'FolderPicker.tsx'), 'utf8');
    check('the picker searches with it', picker.includes('searchFolders('));
    check('the box says search, not filter', picker.includes('Search this folder') && !picker.includes('Filter this folder'));
    check('the scope is two words beside the box, not a capsule',
      /SCOPE_LABEL[\s\S]{0,200}?This folder[\s\S]{0,80}?Whole computer/.test(picker) && !picker.includes('fdp-pill'));
    check('a keystroke retires the walk already in flight',
      picker.includes('searchToken.current') && picker.includes('token !== searchToken.current'));
    check('a result says where it is, in the mono face', picker.includes('fdp-row-path'));
    check('Escape still clears the box before it closes the dialog',
      /if \(query\) \{ setQuery\(''\); setCursor\(-1\); return; \}/.test(picker));

    const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles', 'folder-picker.css'), 'utf8');
    check('the path is set in the mono face', /\.fdp-row-path \{[^}]*font-family: var\(--font-mono\)/.test(css));
    check('the live scope is marked with a rule, not a fill',
      /\.fdp-scope-opt\.is-on \{[^}]*border-bottom-color/.test(css) && !/\.fdp-scope-opt\.is-on \{[^}]*background:/.test(css));
    check('and the toolbar wraps rather than squeezing in a narrow window',
      /@media \(max-width: 560px\)[\s\S]*?\.fdp-toolbar \{[^}]*flex-wrap: wrap/.test(css));
  }

  console.log(failures === 0 ? '\nAll folder search checks passed.' : `\n${failures} folder search check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
