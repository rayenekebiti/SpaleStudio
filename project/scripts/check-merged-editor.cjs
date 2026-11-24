const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createStore } = require('zustand/vanilla');
const root = path.resolve(__dirname, '..');
const memory = new Map(), notices = [], writes = [], reads = [];
const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
let saveReply = async () => ({ success: true }), readReply = async () => 'disk';
const native = {
  fsStat: async () => ({ exists: true, isDirectory: false, size: 4, modifiedAt: 1 }),
  fsReadFile: async file => { reads.push(file); return { content: await readReply(file), isBinary: false, encoding: 'utf-8', size: 4, modifiedAt: 1 }; },
  fsWriteFile: async (file, content) => { writes.push({ file, content }); return saveReply(); },
  fsWatchFile: () => {}, fsUnwatchFile: () => {},
};
const modules = { zustand: { create: createStore },
  './toast-store': { useToastStore: createStore(() => ({ addToast: (...args) => notices.push(args) })) },
  '../components/common/UnsavedChangesDialog': { confirmUnsavedChanges: async () => 'cancel' },
};
function load(file) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { exports, require: name => { assert(name in modules, 'Unmocked import: ' + name); return modules[name]; },
    window: { spalestudio: native }, localStorage: storage, console,
    setTimeout: () => 1, clearTimeout: () => {}, Date, Set, Map,
  }, { filename: file });
  return exports;
}
modules['../../shared/draft-timing'] = load('src/shared/draft-timing.ts');
modules['../../shared/explorer-ignore'] = load('src/shared/explorer-ignore.ts');
modules['../lib/right-panel-owners'] = load('src/renderer/lib/right-panel-owners.ts');
const panel = load('src/renderer/components/right-panel/right-panel-store.ts').useRightPanelStore;
modules['../components/right-panel/right-panel-store'] = { useRightPanelStore: panel };
const fileModule = load('src/renderer/stores/file-explorer-store.ts');
const files = fileModule.useFileExplorerStore;
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
let passed = 0;
async function check(name, run) { await run(); passed++; console.log('PASS ' + name); }
async function main() {
  panel.getState().setWorkspace('row:a');
  files.setState({ rootPath: 'D:/project' });
  await check('empty Editor cleanup preserves close approval without publishing state', async () => {
    const owners = modules['../lib/right-panel-owners'];
    const scope = 'row:a', before = panel.getState(), stored = memory.get('spale.right-panel.state.' + scope);
    let changes = 0, guard = owners.registerRightPanelCloseGuard(scope, async () => true);
    const unsubscribe = panel.subscribe((next, previous) => {
      changes++;
      if (next.states[scope].editorTabs !== previous.states[scope].editorTabs) {
        guard(); guard = owners.registerRightPanelCloseGuard(scope, async () => true);
      }
    });
    const cleanup = owners.registerRightPanelCleanup(scope, async () => {
      panel.getState().closeAllEditorTabs(scope);
      return true;
    });
    try {
      assert.equal(await owners.confirmAllRightPanelClose(), true);
      assert.equal(await owners.runAllRightPanelCleanup(), true);
      assert.equal(changes, 0);
      assert.equal(panel.getState(), before);
      assert.equal(memory.get('spale.right-panel.state.' + scope), stored);
    } finally { cleanup(); unsubscribe(); guard(); }
  });
  await check('closing populated Editor tabs still persists only their owner and repeated close is inert', () => {
    panel.getState().openEditorFile('D:/other/one.txt', null, 'row:close-owner');
    const other = panel.getState().states['row:a'];
    let changes = 0; const unsubscribe = panel.subscribe(() => changes++);
    try {
      panel.getState().closeAllEditorTabs('row:close-owner');
      const after = panel.getState();
      assert.equal(after.states['row:close-owner'].editorTabs.length, 0);
      assert.equal(after.states['row:close-owner'].editorOpenFile, null);
      assert.equal(after.states['row:a'], other);
      assert.equal(JSON.parse(memory.get('spale.right-panel.state.row:close-owner')).editorTabs.length, 0);
      panel.getState().closeAllEditorTabs('row:close-owner');
      assert.equal(panel.getState(), after);
      assert.equal(changes, 1);
    } finally { unsubscribe(); }
  });
  await check('opening a file reveals the sidebar Editor with a shared buffer', async () => {
    await files.getState().openFile('D:/project/one.txt');
    assert.equal(panel.getState().collapsed, false);
    assert.equal(panel.getState().current().view, 'editor');
    assert.equal(panel.getState().current().editorOpenFile, 'D:/project/one.txt');
    assert.equal(files.getState().openFiles.length, 1);
  });
  await check('reopening a Windows path alias keeps one tab and one buffer', async () => {
    await files.getState().openFile('d:\\project\\ONE.txt');
    assert.equal(files.getState().openFiles.length, 1);
    assert.equal(panel.getState().current().editorTabs.length, 1);
    assert.equal(panel.getState().current().editorOpenFile, 'D:/project/one.txt');
  });
  await check('file switching preserves unsaved contents', async () => {
    files.getState().updateFileContent('D:/project/one.txt', 'unsaved');
    await files.getState().openFile('D:/project/two.txt');
    files.getState().setActiveFile('D:/project/one.txt');
    assert.equal(files.getState().getOpenFile('D:/project/one.txt').content, 'unsaved');
    assert.equal(files.getState().getOpenFile('D:/project/one.txt').isDirty, true);
    assert.equal(writes.length, 0);
  });
  await check('typing during a slow save remains dirty and concurrent saves are refused', async () => {
    const reply = deferred(); saveReply = () => reply.promise;
    const saving = files.getState().saveFile('D:/project/one.txt');
    files.getState().updateFileContent('D:/project/one.txt', 'newer typing');
    assert.equal(await files.getState().saveFile('D:/project/one.txt'), false);
    reply.resolve({ success: true }); assert.equal(await saving, true);
    const file = files.getState().getOpenFile('D:/project/one.txt');
    assert.equal(file.originalContent, 'unsaved'); assert.equal(file.content, 'newer typing');
    assert.equal(file.isDirty, true); assert.equal(file.isSaving, false); assert.equal(writes.length, 1);
  });
  await check('a failed save keeps the shared dirty buffer', async () => {
    saveReply = async () => ({ success: false, error: 'fixture disk busy' });
    assert.equal(await files.getState().saveFile('D:/project/one.txt'), false);
    assert.equal(files.getState().getOpenFile('D:/project/one.txt').isDirty, true);
    assert.equal(files.getState().getOpenFile('D:/project/one.txt').isSaving, false);
    assert(notices.some(item => item[1].includes('fixture disk busy')));
  });
  await check('read-only files never reach the disk writer', async () => {
    files.getState().updateFileMeta('D:/project/two.txt', { isReadOnly: true });
    const count = writes.length;
    assert.equal(await files.getState().saveFile('D:/project/two.txt'), false);
    assert.equal(writes.length, count);
  });
  await check('concurrent foreground and Focus reads share one disk read', async () => {
    const reply = deferred(); readReply = () => reply.promise;
    const first = files.getState().openFile('D:/project/shared.txt');
    const second = files.getState().openFile('D:/project/shared.txt', { background: true });
    reply.resolve('shared'); await Promise.all([first, second]);
    assert.equal(reads.filter(p => p === 'D:/project/shared.txt').length, 1);
    assert.equal(files.getState().openFiles.filter(f => f.path === 'D:/project/shared.txt').length, 1);
  });
  await check('a late file read does not select it in another workspace', async () => {
    const reply = deferred(); readReply = () => reply.promise;
    const opening = files.getState().openFile('D:/project/late.txt');
    panel.getState().setWorkspace('row:b'); panel.getState().setView('browser');
    reply.resolve('late'); await opening;
    assert.equal(panel.getState().current().view, 'browser');
    assert.equal(panel.getState().current().editorOpenFile, null);
    assert.equal(panel.getState().states['row:a'].editorOpenFile, 'D:/project/late.txt');
  });
  await check('closing a loading file fences its late disk reply', async () => {
    const reply = deferred(); readReply = () => reply.promise;
    const opening = files.getState().openFile('D:/project/closed.txt');
    await Promise.resolve();
    files.getState().closeFile('D:/project/closed.txt'); reply.resolve('closed'); await opening;
    assert.equal(files.getState().getOpenFile('D:/project/closed.txt'), undefined);
    assert(!panel.getState().current().editorTabs.includes('D:/project/closed.txt'));
  });
  await check('background Focus loading does not reveal or select another workspace', async () => {
    readReply = async () => 'focus'; panel.getState().setCollapsed(true);
    const before = files.getState().activeFilePath;
    await files.getState().openFile('D:/project/focus.txt', { background: true });
    assert.equal(panel.getState().collapsed, true); assert.equal(files.getState().activeFilePath, before);
    assert.equal(panel.getState().current().editorOpenFile, null);
  });
  await check('App file synchronization keeps dirty and close updates without creating dock editors', () => {
    const source = fs.readFileSync(path.join(root, 'src/renderer/App.tsx'), 'utf8');
    const start = source.indexOf('  useEffect(() => {\n    const prevPaths = prevFilePathsRef.current;');
    const end = source.indexOf('  useEffect(() => {\n    const pending = new Map', start);
    assert(start >= 0 && end > start);
    const code = source.slice(start, end);
    const events = [], previous = { current: ['closed'] };
    const context = { useEffect: action => action(), openFiles: [{ path: 'new', name: 'new', isDirty: true }], prevFilePathsRef: previous,
      useDockStore: { getState: () => ({ removeTab: id => events.push(['remove', id]),
        openTabs: new Map([['dock_editor_new', { isDirty: false }]]), updateTabDirty: (...args) => events.push(['dirty', ...args]),
        addEditorTab: () => { throw Error('New dock editor'); }, activateTab: () => { throw Error('Activated dock editor'); },
      }) } };
    vm.runInNewContext(code, context);
    assert.deepEqual(events, [['remove', 'dock_editor_closed'], ['dirty', 'dock_editor_new', true]]);
  });
  const app = fs.readFileSync(path.join(root, 'src/renderer/App.tsx'), 'utf8');
  const watcherStart = app.indexOf('  useEffect(() => {\n    const pending = new Map');
  const watcherEnd = app.indexOf('  }, []);', watcherStart) + '  }, []);'.length;
  assert(watcherStart >= 0 && watcherEnd > watcherStart, 'actual App watcher effect found');
  let changed, disposeWatcher;
  native.onFileChanged = callback => { changed = callback; return () => { changed = undefined; }; };
  vm.runInNewContext(ts.transpileModule(app.slice(watcherStart, watcherEnd), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText, { useEffect: effect => { disposeWatcher = effect(); }, useFileExplorerStore: files,
    window: { spalestudio: native }, Map }, { filename: 'App.tsx:external-file-change-effect' });
  const target = 'D:/project/watcher.txt';
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  const clean = async () => {
    files.setState({ openFiles: [] }); readReply = async () => 'disk'; saveReply = async () => ({ success: true });
    await files.getState().openFile(target);
  };
  await check('external refresh updates the unchanged clean buffer', async () => {
    await clean(); readReply = async () => 'new disk'; changed(target, 'change'); await settle();
    assert.equal(files.getState().getOpenFile(target).content, 'new disk');
    assert.equal(files.getState().getOpenFile(target).isDirty, false);
  });
  await check('deferred external refresh preserves newer unsaved typing', async () => {
    await clean(); const disk = deferred(); readReply = () => disk.promise; changed(target, 'change');
    files.getState().updateFileContent(target, 'new typing'); disk.resolve('stale disk'); await settle();
    const current = files.getState().getOpenFile(target);
    assert.equal(current.content, 'new typing'); assert.equal(current.originalContent, 'disk'); assert.equal(current.isDirty, true);
  });
  await check('dirty and saving buffers do not begin an external refresh', async () => {
    await clean(); files.getState().updateFileContent(target, 'saving text'); const count = reads.length;
    changed(target, 'change'); assert.equal(reads.length, count);
    const disk = deferred(); saveReply = () => disk.promise; const saving = files.getState().saveFile(target);
    changed(target, 'change'); assert.equal(reads.length, count);
    disk.resolve({ success: true }); await saving;
  });
  await check('a save after refresh starts fences its late disk reply', async () => {
    await clean(); const disk = deferred(); readReply = () => disk.promise; changed(target, 'change');
    files.getState().updateFileContent(target, 'saved after read'); await files.getState().saveFile(target);
    disk.resolve('before save'); await settle();
    const current = files.getState().getOpenFile(target);
    assert.equal(current.content, 'saved after read'); assert.equal(current.originalContent, 'saved after read');
    assert.equal(current.isDirty, false);
  });
  await check('close and reopen of the same path rejects the old refresh', async () => {
    await clean(); const disk = deferred(); readReply = () => disk.promise; changed(target, 'change');
    await files.getState().closeFile(target); readReply = async () => 'reopened'; await files.getState().openFile(target);
    disk.resolve('old generation'); await settle(); assert.equal(files.getState().getOpenFile(target).content, 'reopened');
  });
  for (const newestFirst of [false, true]) await check('overlapping refreshes retain the newest request (' + (newestFirst ? 'new first' : 'old first') + ')', async () => {
    await clean(); const old = deferred(), fresh = deferred(); let request = 0;
    readReply = () => (++request === 1 ? old.promise : fresh.promise);
    changed(target, 'change'); changed(target, 'change');
    if (newestFirst) { fresh.resolve('newest'); await settle(); old.resolve('older'); }
    else { old.resolve('older'); await settle(); assert.equal(files.getState().getOpenFile(target).content, 'disk'); fresh.resolve('newest'); }
    await settle(); assert.equal(files.getState().getOpenFile(target).content, 'newest');
  });
  await check('unmount cancels an in-flight external refresh', async () => {
    await clean(); const disk = deferred(); readReply = () => disk.promise; changed(target, 'change');
    disposeWatcher(); disk.resolve('late unmounted read'); await settle();
    assert.equal(files.getState().getOpenFile(target).content, 'disk'); assert.equal(changed, undefined);
  });
  await check('mutation guard blocks old-path saves and opens until relocation completes', async () => {
    readReply = async () => 'original'; saveReply = async () => ({ success: true });
    const old = 'D:/project/moving/file.txt', next = 'D:/project/moved/file.txt';
    await files.getState().openFile(old);
    files.getState().updateFileContent(old, 'unsaved move');
    const count = writes.length, countReads = reads.length;
    const release = files.getState().beginFileMutation('D:/project/moving');
    assert.equal(await files.getState().saveFile(old), false);
    await files.getState().openFile('D:/project/moving/second.txt');
    assert.equal(writes.length, count); assert.equal(reads.length, countReads);
    files.getState().updateFileMeta(old, { path: next, name: 'file.txt' });
    release();
    assert.equal(files.getState().getOpenFile(next).content, 'unsaved move');
    assert.equal(files.getState().getOpenFile(next).isDirty, true);
    assert.equal(await files.getState().saveFile(next), true);
    assert.equal(writes.at(-1).file, next); assert.equal(writes.at(-1).content, 'unsaved move');
  });
  await check('mutations refuse a saving file or an outstanding descendant read', async () => {
    const target = 'D:/project/moved/file.txt';
    files.getState().updateFileContent(target, 'new typing');
    const save = deferred(); saveReply = () => save.promise;
    const saving = files.getState().saveFile(target);
    assert.throws(() => files.getState().beginFileMutation('D:/project/moved'), /Wait for/);
    save.resolve({ success: true }); await saving;
    const read = deferred(); readReply = () => read.promise;
    const loading = files.getState().openFile('D:/project/pending/new.txt');
    assert.throws(() => files.getState().beginFileMutation('D:/project/pending'), /Wait for/);
    read.resolve('loaded'); await loading;
    files.getState().beginFileMutation('D:/project/pending')();
  });
  await check('relocation rebinds native watch and retargets file inventories', async () => {
    const events = [];
    native.fsUnwatchFile = path => events.push(['unwatch', path]);
    native.fsWatchFile = path => events.push(['watch', path]);
    const old = 'D:/project/pending/new.txt', next = 'D:/project/pending/renamed.txt';
    files.setState({ favorites: [old], recentFiles: [old], activeFilePath: old });
    files.getState().updateFileMeta(old, { path: next });
    assert.deepEqual(events, [['unwatch', old], ['watch', next]]);
    assert.equal(files.getState().activeFilePath, next);
    assert.equal(files.getState().favorites[0], next); assert.equal(files.getState().recentFiles[0], next);
    assert.equal(JSON.parse(memory.get('spale_file_favorites'))[0], next);
  });
  await check('explicit file owner keeps late create completion out of another workspace', async () => {
    readReply = async () => 'created'; panel.getState().setWorkspace('row:other');
    panel.getState().setView('browser'); panel.getState().setCollapsed(true);
    const before = panel.getState().current().editorOpenFile;
    await files.getState().openFile('D:/created/new.txt', { workspaceKey: 'row:origin', rootPath: 'D:/created' });
    assert.equal(panel.getState().workspaceId, 'row:other'); assert.equal(panel.getState().collapsed, true);
    assert.equal(panel.getState().current().view, 'browser'); assert.equal(panel.getState().current().editorOpenFile, before);
    assert.equal(panel.getState().states['row:origin'].editorOpenRootPath, 'D:/created');
    assert.equal(panel.getState().states['row:origin'].editorOpenFile, 'D:/created/new.txt');
  });
  await check('cancelled or superseded root reads never replace the active tree', async () => {
    const a = deferred(), b = deferred();
    native.fsReadDirectory = path => path === 'D:/root-a' ? a.promise : b.promise;
    let active = true;
    const first = files.getState().setRootPath('D:/root-a', { isCurrent: () => active, syncEditor: false });
    active = false;
    const second = files.getState().setRootPath('D:/root-b', { syncEditor: false });
    b.resolve([]); await second; a.resolve([]); await first;
    assert.equal(files.getState().rootPath, 'D:/root-b');
    native.fsReadDirectory = async () => [];
    await files.getState().setRootPath('D:/cancelled', { isCurrent: () => false });
    assert.equal(files.getState().rootPath, 'D:/root-b');
  });
  console.log(`${passed} merged-editor checks passed`);
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
