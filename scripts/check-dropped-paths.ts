const bridgePaths = new Map<object, string>();
(globalThis as unknown as { window: unknown }).window = {
  spalestudio: {
    getPathForFile: (file: object) => bridgePaths.get(file) ?? '',
  },
};

async function main() {
const {
  SPALE_PATHS_MIME, dragHasPaths, dragHasOutsideFiles, countDraggedFiles, readDroppedPaths,
  readDroppedPathsAsync, resolveFilePath, quotePath, formatPathsForTerminal,
} = await import('../src/renderer/lib/dropped-paths');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}

function dt(opts: {
  types?: string[];
  files?: object[];
  data?: Record<string, string>;
}): DataTransfer {
  const files = opts.files ?? [];
  return {
    types: opts.types ?? [],
    files,
    items: files.map(() => ({ kind: 'file' })),
    getData: (type: string) => opts.data?.[type] ?? '',
  } as unknown as DataTransfer;
}

function file(path?: string): object {
  const f = { name: path ? path.split(/[\\/]/).pop() : 'remote.png' };
  if (path) bridgePaths.set(f, path);
  return f;
}


{
  const dragging = dt({ types: ['Files'] });
  check('an OS file drag is recognised before the drop', dragHasPaths(dragging));
  check('...and so is a drag out of our own file tree',
    dragHasPaths(dt({ types: [SPALE_PATHS_MIME] })));
  check('a terminal dragged onto a terminal is not mistaken for one',
    !dragHasPaths(dt({ types: ['application/x-spale-terminal'] })));
  check('and neither is dragged text', !dragHasPaths(dt({ types: ['text/plain'] })));
  check('no DataTransfer at all is not a file drag', !dragHasPaths(null));

  check('a drag from outside the app is the only one that carries Files',
    dragHasOutsideFiles(dragging));
  check('...and our own drag is not one of those',
    !dragHasOutsideFiles(dt({ types: [SPALE_PATHS_MIME] })));
  check('nor is anything else, or nothing',
    !dragHasOutsideFiles(dt({ types: ['text/plain'] })) && !dragHasOutsideFiles(null));
}

{
  const two = dt({ types: ['Files'], files: [file('C:\\a.txt'), file('C:\\b.txt')] });
  check('the overlay can count the files', countDraggedFiles(two) === 2, countDraggedFiles(two));
  check('our own drag reports no file count', countDraggedFiles(dt({ types: [SPALE_PATHS_MIME] })) === 0);
}


{
  const dropped = readDroppedPaths(dt({
    types: ['Files'],
    files: [file('D:\\projects\\a.ts'), file('D:\\projects\\b.ts')],
  }));
  check('every dropped file resolves to its path',
    JSON.stringify(dropped) === JSON.stringify(['D:\\projects\\a.ts', 'D:\\projects\\b.ts']), dropped);
}

{
  const mixed = readDroppedPaths(dt({ types: ['Files'], files: [file(), file('D:\\real.png')] }));
  check('a File with nothing on disk behind it is dropped',
    JSON.stringify(mixed) === JSON.stringify(['D:\\real.png']), mixed);
}

{
  const own = readDroppedPaths(dt({
    types: [SPALE_PATHS_MIME],
    data: { [SPALE_PATHS_MIME]: 'D:\\one.ts\nD:\\two.ts\n' },
  }));
  check('our own drag needs no bridge at all',
    JSON.stringify(own) === JSON.stringify(['D:\\one.ts', 'D:\\two.ts']), own);
}

{
  check('a drop carrying neither yields nothing', readDroppedPaths(dt({ types: ['text/plain'] })).length === 0);
}

{
  const valid = ['C:\\My Files\\a.txt', '\\\\nas\\my share\\\u6587\u4ef6.txt', '/home/me/\u010das.txt', '/tmp/trailing space ', '/tmp/a"quote.txt'];
  const own = dt({ types: [SPALE_PATHS_MIME], data: { [SPALE_PATHS_MIME]: valid.join('\n') + '\n' } });
  check('custom paths preserve Windows, UNC, Unicode, POSIX quotes and path spaces in both readers',
    JSON.stringify(readDroppedPaths(own)) === JSON.stringify(valid)
      && JSON.stringify(await readDroppedPathsAsync(own)) === JSON.stringify(valid));

  for (const [name, bad] of [
    ['relative name', 'photo.png'],
    ['drive-relative path', 'C:photo.png'],
    ['current-drive root path', '\\photos\\a.png'],
    ['file URL', 'file:///C:/photo.png'],
    ['web URL', 'https://example.com/photo.png'],
    ['Windows quote injection', 'C:\\safe.txt" & echo INJECTED & rem "'],
    ['UNC quote injection', '\\\\nas\\share\\safe.txt" & echo INJECTED & rem "'],
    ['carriage return', 'C:\\safe.txt\recho INJECTED'],
    ['tab', 'C:\\safe\tname.txt'],
    ['escape sequence', 'C:\\safe\x1b[201~name.txt'],
    ['DEL control', 'C:\\safe\x7fname.txt'],
    ['C1 control', '/tmp/safe\x85name.txt'],
  ]) {
    const payload = dt({ types: [SPALE_PATHS_MIME, 'Files'], files: [file('D:\\real.png')],
      data: { [SPALE_PATHS_MIME]: 'C:\\valid.txt\n' + bad } });
    check('both readers reject the whole custom drop containing ' + name,
      readDroppedPaths(payload).length === 0 && (await readDroppedPathsAsync(payload)).length === 0);
  }
  for (const count of [256, 257]) {
    const payload = dt({ types: [SPALE_PATHS_MIME], data: {
      [SPALE_PATHS_MIME]: Array.from({length:count}, () => 'C:\\duplicate.txt').join('\n'),
    } });
    const expected = count === 256 ? count : 0;
    check(count === 256 ? 'both readers preserve 256 custom paths including duplicates' : 'both readers reject a custom drop above the native 256-file limit',
      readDroppedPaths(payload).length === expected && (await readDroppedPathsAsync(payload)).length === expected);
  }
}

{
  const saved = (globalThis as unknown as { window: { spalestudio: unknown } }).window.spalestudio;
  (globalThis as unknown as { window: { spalestudio: unknown } }).window.spalestudio = {};
  let threw = false;
  let got = 'x';
  try { got = resolveFilePath(file('D:\\a.txt') as File); } catch { threw = true; }
  (globalThis as unknown as { window: { spalestudio: unknown } }).window.spalestudio = saved;
  check('no bridge (browser build) yields no path and no throw', !threw && got === '', { threw, got });
}


{
  check('a Windows path with a space is quoted',
    quotePath('C:\\My Files\\a.txt') === '"C:\\My Files\\a.txt"', quotePath('C:\\My Files\\a.txt'));
  check('a Windows path without one is left bare',
    quotePath('C:\\src\\a.txt') === 'C:\\src\\a.txt', quotePath('C:\\src\\a.txt'));
  check('a UNC path with a space is quoted',
    quotePath('\\\\nas\\my share\\a.txt') === '"\\\\nas\\my share\\a.txt"');
  check('a Windows path with a shell metacharacter is quoted',
    quotePath('C:\\src\\a(1).txt') === '"C:\\src\\a(1).txt"', quotePath('C:\\src\\a(1).txt'));
}

{
  check('a posix path with a space is single-quoted',
    quotePath('/home/me/my file.txt') === "'/home/me/my file.txt'", quotePath('/home/me/my file.txt'));
  check('a plain posix path is left bare',
    quotePath('/home/me/file.txt') === '/home/me/file.txt');
  check("a posix path containing ' escapes it",
    quotePath("/home/me/it's.txt") === "'/home/me/it'\\''s.txt'", quotePath("/home/me/it's.txt"));
}

{
  check('a dropped screenshot stays a bare path',
    formatPathsForTerminal(['C:\\shots\\2026-08-06.png']) === 'C:\\shots\\2026-08-06.png');
  check('several paths are separated by a space',
    formatPathsForTerminal(['C:\\a.txt', 'C:\\My Files\\b.txt']) === 'C:\\a.txt "C:\\My Files\\b.txt"',
    formatPathsForTerminal(['C:\\a.txt', 'C:\\My Files\\b.txt']));
}

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
