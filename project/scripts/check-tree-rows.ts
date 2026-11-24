import type { FileTreeNode } from '../src/renderer/stores/file-explorer-store';
import type { FileEntry } from '../src/shared/types';
import type { FlatRow } from '../src/renderer/components/files/tree-rows';

async function main() {
const {
  flattenTree, windowRows, rowOffset, moreRowLabel, filterTree,
  DIR_CAP, WINDOW_THRESHOLD, WINDOW_OVERSCAN,
} = await import('../src/renderer/components/files/tree-rows');
const { ExplorerIgnore, DEFAULT_IGNORED_NAMES, globMatch, relativeToRoot } = await import('../src/shared/explorer-ignore');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}


function entry(path: string, isDirectory = false): FileEntry {
  const name = path.split('/').pop() || path;
  const dot = name.lastIndexOf('.');
  return {
    name, path, isDirectory, isFile: !isDirectory, size: 0, modifiedAt: 0, createdAt: 0,
    extension: dot > 0 ? name.slice(dot) : '', isHidden: name.startsWith('.'), isSymlink: false,
  };
}
function file(path: string): FileTreeNode {
  return { entry: entry(path), isExpanded: false, children: null, isLoading: false };
}
function dir(path: string, children: FileTreeNode[] | null, isExpanded = true, isLoading = false): FileTreeNode {
  return { entry: entry(path, true), isExpanded, children, isLoading };
}
const files = (dirPath: string, n: number) =>
  Array.from({ length: n }, (_, i) => file(`${dirPath}/f${String(i).padStart(4, '0')}.txt`));

const ROOT = 'D:/proj';
const opts = (showAll: string[] = [], cap: number | null = DIR_CAP) => ({
  sortMode: 'name' as const, creating: null, showAll: new Set(showAll), cap,
});
const flat = (nodes: FileTreeNode[], o = opts()) => {
  const rows: FlatRow[] = [];
  flattenTree(nodes, ROOT, 0, o, rows);
  return rows;
};

{
  check('the cap is 50', DIR_CAP === 50, DIR_CAP);

  const exact = flat(files(ROOT, 50));
  check('50 files draw as 50 rows and no cap row', exact.length === 50 && exact.every((r) => r.kind === 'node'), exact.length);

  const over = flat(files(ROOT, 51));
  const last = over[over.length - 1];
  check('51 files draw the first 50 plus one cap row', over.length === 51 && last.kind === 'more', over.length);
  check('the cap row knows the folder, the total and what is hidden',
    last.kind === 'more' && last.dir === ROOT && last.total === 51 && last.hidden === 1, last);
  check('the cap row sits at the depth of the rows it stands in for', last.kind === 'more' && last.depth === 0, last);
  check('the cap row says exactly what Bridge said', moreRowLabel(51, 1) === 'Show all 51 items (1 more)', moreRowLabel(51, 1));

  const big = flat(files(ROOT, 5000));
  const bigLast = big[big.length - 1];
  check('5,000 files are 50 rows and a cap row, not 5,000 rows', big.length === 51 && bigLast.kind === 'more' && bigLast.hidden === 4950, big.length);

  const shown = flat(files(ROOT, 5000), opts([ROOT]));
  check('"Show all" on that folder draws every row', shown.length === 5000 && shown.every((r) => r.kind === 'node'), shown.length);

  const uncapped = flat(files(ROOT, 5000), opts([], null));
  check('a null cap disables it (the filtered view)', uncapped.length === 5000, uncapped.length);

  const nested = flat([dir(`${ROOT}/src`, files(`${ROOT}/src`, 70)), file(`${ROOT}/README.md`)]);
  const moreRows = nested.filter((r) => r.kind === 'more');
  check('a nested folder is capped on its own', moreRows.length === 1 && moreRows[0].kind === 'more' && moreRows[0].dir === `${ROOT}/src`, moreRows);
  check('...at the depth of ITS children', moreRows[0].kind === 'more' && moreRows[0].depth === 1, moreRows[0]);
  check('the row after a capped folder is the next root entry',
    nested[nested.length - 1].kind === 'node' && nested[nested.length - 1].key === `${ROOT}/README.md`, nested[nested.length - 1]);
  check('the root itself was not capped', nested.filter((r) => r.kind === 'node' && r.depth === 0).length === 2);

  const mixed = flat([...files(ROOT, 60), dir(`${ROOT}/zeta`, null, false)]);
  check('folders come first and survive the cap', mixed[0].kind === 'node' && mixed[0].node.entry.isDirectory, mixed[0]);

  const collapsed = flat([dir(`${ROOT}/src`, files(`${ROOT}/src`, 70), false)]);
  check('a collapsed folder contributes one row', collapsed.length === 1, collapsed.length);

  const loading = flat([dir(`${ROOT}/src`, null, true, true)]);
  check('an expanding folder shows the skeleton row', loading.length === 2 && loading[1].kind === 'loading', loading);
  const creating = flat([dir(`${ROOT}/src`, files(`${ROOT}/src`, 2))], { ...opts(), creating: { dir: `${ROOT}/src`, kind: 'file' } });
  check('the create row is first inside its folder', creating[1].kind === 'create' && creating[1].depth === 1, creating);
}

{
  check('windowing starts above 200 rows', WINDOW_THRESHOLD === 200, WINDOW_THRESHOLD);
  check('overscan is 20 rows a side', WINDOW_OVERSCAN === 20, WINDOW_OVERSCAN);

  const rows = flat(files(ROOT, 5000), opts([ROOT]));
  const H = 24;

  const top = windowRows(rows, 0, 480, H);
  check('at the top: rows 0..(20 visible + 20 overscan)', top.start === 0 && top.end === 40, top);
  check('...with no top spacer and the rest below', top.padTop === 0 && top.padBottom === (5000 - 40) * H, top);
  check('the total height is every row', top.total === 5000 * H, top.total);

  const mid = windowRows(rows, 2400, 480, H);
  check('scrolled to row 100: 80..140 rendered', mid.start === 80 && mid.end === 140, mid);
  check('...spacers stand in for the rest', mid.padTop === 80 * H && mid.padBottom === (5000 - 140) * H, mid);
  check('...and padTop + rendered + padBottom is still the total', mid.padTop + (mid.end - mid.start) * H + mid.padBottom === mid.total, mid);

  const bottom = windowRows(rows, 5000 * H - 480, 480, H);
  check('at the bottom: the last 20 visible plus 20 above, nothing below', bottom.start === 4960 && bottom.end === 5000 && bottom.padBottom === 0, bottom);

  const past = windowRows(rows, 10 * 5000 * H, 480, H);
  check('scrolled past the end still answers sanely', past.start === 4980 && past.end === 5000, past);

  const fractional = windowRows(rows, 2410, 480, H);
  check('a fractional scroll keeps the partly visible row', fractional.start === 80 && fractional.end === 141, fractional);

  const withSkeleton = flat([dir(`${ROOT}/a`, null, true, true), ...files(ROOT, 300)], opts([ROOT]));
  check('a skeleton row is three rows tall in the offsets', rowOffset(withSkeleton, 2, H) === H + 3 * H, rowOffset(withSkeleton, 2, H));
  const sk = windowRows(withSkeleton, 0, 240, H);
  check('...and the window height accounts for it', sk.total === (withSkeleton.length - 1) * H + 3 * H, sk.total);

  check('rowOffset of the first row is 0 and of row 100 is 100 rows', rowOffset(rows, 0, H) === 0 && rowOffset(rows, 100, H) === 2400);

  const empty = windowRows([], 0, 480, H);
  check('an empty list windows to nothing', empty.start === 0 && empty.end === 0 && empty.total === 0, empty);
}

{
  const tree = [dir(`${ROOT}/src`, files(`${ROOT}/src`, 70))];
  const narrowed = filterTree(tree, 'f006');
  const rows = flat(narrowed, opts([], null));
  check('the filter keeps only the matches and the folder above them', rows.length === 1 + 10, rows.length);
}

{
  check('the default list has the 26 names Bridge ships', DEFAULT_IGNORED_NAMES.length === 26, DEFAULT_IGNORED_NAMES.length);
  const names = new ExplorerIgnore(DEFAULT_IGNORED_NAMES, null);
  check('node_modules is ignored at any depth and any case', names.matches('node_modules', 'a/b/node_modules', true) && names.matches('THUMBS.DB', 'x/THUMBS.DB', false));
  check('a name on the list is a name, not a prefix', !names.matches('node_modules.txt', 'node_modules.txt', false) && !names.matches('src', 'src', true));
  const ig = new ExplorerIgnore([], '# out\n\ndist/\n*.log\ntarget\n!keep.log\n/build\ndocs/*.tmp\n**/generated\nsrc/**/*.snap\n');
  check('a dir/ rule takes the folder and what is in it, not a file of that name',
    ig.matches('dist', 'dist', true) && ig.matches('x.js', 'dist/x.js', false) && !ig.matches('dist', 'dist', false));
  check('*.log is by name, anywhere', ig.matches('a.log', 'deep/a.log', false) && !ig.matches('log.txt', 'log.txt', false));
  check('negation is skipped, not honoured', ig.matches('keep.log', 'keep.log', false));
  check('a bare name takes files and folders and everything below', ig.matches('target', 'target', false) && ig.matches('a.o', 'target/debug/a.o', false));
  check('/build is anchored to the root', ig.matches('build', 'build', true) && !ig.matches('build', 'tools/build', true));
  check('docs/*.tmp is one level under docs', ig.matches('a.tmp', 'docs/a.tmp', false) && !ig.matches('a.tmp', 'docs/deep/a.tmp', false));
  check('**/generated is a name at any depth', ig.matches('generated', 'src/lib/generated', true));
  check('src/**/*.snap spans directories', ig.matches('a.snap', 'src/x/y/a.snap', false) && !ig.matches('a.snap', 'test/a.snap', false));
  check('src is not ignored by any of that', !ig.matches('src', 'src', true));
  check('glob: * stops at a slash, ** does not', globMatch('*.log', 'app.log') && !globMatch('*.log', 'd/app.log') && globMatch('**/*.log', 'd/app.log'));
  check('relativeToRoot is case-insensitive and forward-slashed',
    relativeToRoot('D:\\Proj', 'd:/proj') === '' && relativeToRoot('D:\\Proj', 'D:\\Proj\\src\\lib') === 'src/lib' && relativeToRoot('D:\\Proj', 'D:\\Other') === null);
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
