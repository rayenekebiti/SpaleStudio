async function main() {
  const {
    gitTabFolder, pathUnderRepo, hookTouchedPath, gitWatchDirs, GitRefreshGate,
    GIT_WATCH_DIR_CAP, GIT_REFRESH_DEBOUNCE_MS,
  } = await import('../src/renderer/components/right-panel/git-bridge');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `  got: ${JSON.stringify(detail)}`}`);
  }
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

  check('the editor\'s open folder wins over the workspace root', gitTabFolder('D:\\proj\\sub', 'D:\\proj') === 'D:\\proj\\sub');
  check('no editor folder falls back to the workspace root', gitTabFolder(null, 'D:\\proj') === 'D:\\proj' && gitTabFolder(undefined, 'D:\\proj') === 'D:\\proj');
  check('a blank editor folder is no folder', gitTabFolder('   ', 'D:\\proj') === 'D:\\proj');
  check('nothing known is null', gitTabFolder(undefined, null) === null && gitTabFolder('', '') === null && gitTabFolder(null, '  ') === null);
  check('a folder outside the workspace is still the folder', gitTabFolder('C:\\elsewhere', 'D:\\proj') === 'C:\\elsewhere');

  check('the repository itself counts, however it is spelled', pathUnderRepo('D:\\proj', 'd:/proj/') && pathUnderRepo('D:/proj/', 'D:\\PROJ'));
  check('a file inside counts, whichever separator', pathUnderRepo('D:\\proj', 'D:/proj/src/a.ts') && pathUnderRepo('D:/proj', 'D:\\proj\\src\\a.ts'));
  check('.git and its files count', pathUnderRepo('D:\\proj', 'D:\\proj\\.git') && pathUnderRepo('D:\\proj', 'D:\\proj\\.git\\refs\\heads\\master'));
  check('a sibling that starts with the same name does not', !pathUnderRepo('D:\\proj', 'D:\\proj-old\\a.ts') && !pathUnderRepo('D:\\proj', 'D:\\projects'));
  check('a folder outside does not', !pathUnderRepo('D:\\proj', 'D:\\other\\a.ts') && !pathUnderRepo('D:\\proj\\sub', 'D:\\proj\\a.ts'));
  check('empty inputs are never inside', !pathUnderRepo('', 'D:\\x') && !pathUnderRepo('D:\\x', ''));
  check('a posix repository works the same way', pathUnderRepo('/home/u/proj', '/home/u/proj/.git/index') && !pathUnderRepo('/home/u/proj', '/home/u/proj2/a'));

  check('an Edit hook names its file', hookTouchedPath({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: 'D:\\proj\\a.ts', new_string: 'x' } }) === 'D:\\proj\\a.ts');
  check('a Write hook names its file', hookTouchedPath({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: ' D:\\proj\\b.ts ', content: '' } }) === 'D:\\proj\\b.ts');
  check('a notebook edit names its notebook', hookTouchedPath({ hook_event_name: 'PostToolUse', tool_name: 'NotebookEdit', tool_input: { notebook_path: 'D:\\proj\\n.ipynb' } }) === 'D:\\proj\\n.ipynb');
  check('a Bash hook names nothing (the .git watch sees its commit)', hookTouchedPath({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }) === null);
  check('a PreToolUse names nothing: the file has not changed yet', hookTouchedPath({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: 'D:\\proj\\a.ts' } }) === null);
  check('a Stop hook names nothing', hookTouchedPath({ hook_event_name: 'Stop' }) === null);
  check('garbage names nothing', hookTouchedPath(null) === null && hookTouchedPath(undefined) === null && hookTouchedPath({ hook_event_name: 'PostToolUse', tool_input: 'x' }) === null && hookTouchedPath({ hook_event_name: 'PostToolUse', tool_input: { file_path: '  ' } }) === null);

  const dirs = gitWatchDirs('D:\\proj', ['src/a.ts', 'src/b.ts', 'README.md', 'lib/x/y.rs', 'SRC/c.ts']);
  check('the root, .git and refs/heads come first', same(dirs.slice(0, 3), ['D:\\proj', 'D:\\proj\\.git', 'D:\\proj\\.git\\refs\\heads']), dirs);
  check('changed files add their folders once, case-insensitively', same(dirs.slice(3), ['D:\\proj\\src', 'D:\\proj\\lib\\x']), dirs);
  check('a root-level file adds nothing new', dirs.length === 5, dirs);
  check('no changed files is just the three', gitWatchDirs('D:\\proj', []).length === 3);
  check('the folder set is capped', gitWatchDirs('D:\\proj', Array.from({ length: 200 }, (_, i) => `d${i}/f.ts`)).length === 3 + GIT_WATCH_DIR_CAP);
  check('a posix root keeps its separator', gitWatchDirs('/home/u/proj', ['src/a.ts'])[1] === '/home/u/proj/.git' && gitWatchDirs('/home/u/proj', ['src/a.ts'])[3] === '/home/u/proj/src');
  check('a trailing separator on the root is not doubled', gitWatchDirs('D:\\proj\\', ['a.ts'])[1] === 'D:\\proj\\.git');

  check('the debounce is about half a second', GIT_REFRESH_DEBOUNCE_MS >= 300 && GIT_REFRESH_DEBOUNCE_MS <= 800, GIT_REFRESH_DEBOUNCE_MS);
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  const schedule = (fn: () => void, ms: number) => {
    const t = { fn, ms, cancelled: false };
    timers.push(t);
    return () => { t.cancelled = true; };
  };
  const fire = () => {
    const live = timers.splice(0).filter((t) => !t.cancelled);
    for (const t of live) t.fn();
    return live.length;
  };
  let runs = 0;
  const gate = new GitRefreshGate(() => { runs++; }, GIT_REFRESH_DEBOUNCE_MS, schedule);
  check('nothing is armed before a signal', !gate.armed && fire() === 0 && runs === 0);
  gate.signal(); gate.signal(); gate.signal();
  check('a burst arms one timer at the debounce delay', gate.armed && timers.filter((t) => !t.cancelled).length === 1 && timers[timers.length - 1].ms === GIT_REFRESH_DEBOUNCE_MS);
  fire();
  check('a burst is one re-read', runs === 1 && !gate.armed);
  check('nothing runs without a new signal', fire() === 0 && runs === 1);
  gate.suspend(); gate.signal(); gate.signal();
  check('a stage or commit in flight holds the signal', !gate.armed && fire() === 0 && runs === 1);
  gate.resume();
  check('the held signal runs once after the action', fire() === 1 && runs === 2);
  gate.signal(); gate.suspend();
  check('suspending cancels an armed timer and remembers it', !gate.armed && fire() === 0 && runs === 2);
  gate.resume();
  check('...and arms it again on resume', gate.armed && fire() === 1 && runs === 3);
  gate.resume();
  check('resuming with nothing pending runs nothing', fire() === 0 && runs === 3);
  gate.signal(); gate.dispose();
  check('a disposed gate never runs', fire() === 0 && runs === 3);
  gate.signal(); gate.resume();
  check('a disposed gate ignores late signals', !gate.armed && fire() === 0 && runs === 3);
  const real = new GitRefreshGate(() => { runs++; });
  real.signal();
  real.dispose();
  check('the default scheduler is a cancellable timeout', !real.armed);

  if (failures) { console.log(`\n${failures} git-follow check(s) failed.`); process.exit(1); }
  console.log('\nAll git-follow checks passed.');
}

void main();
