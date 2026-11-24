const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const repo = path.resolve(__dirname, '..');
const ts = require(path.join(repo, 'node_modules/typescript'));
const source = fs.readFileSync(path.join(repo, 'src/renderer/App.tsx'), 'utf8');
const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let routeEffect, closeSetup, queueEffect, gateBranch;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect'
      && node.arguments[0]?.getText(ast).includes('addonsTakeOpenRequest')) routeEffect = node;
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'closeSetup') closeSetup = node.initializer;
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' && node.arguments[0]?.getText(ast).includes('if (!projectReady || !pendingAddonsOpen.current')) queueEffect=node;
  if (ts.isIfStatement(node) && node.expression.getText(ast)==='!projectReady') gateBranch=node;
  ts.forEachChild(node, visit);
}
visit(ast);
assert(routeEffect && closeSetup && queueEffect && gateBranch, 'production route effect and close handler must be present');
const compile = text => ts.transpileModule(text, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React,
  esModuleInterop: true,
}}).outputText;
const route = compile(`const closeSetup = ${closeSetup.getText(ast)}; ${routeEffect.getText(ast)}; exports.closeSetup = closeSetup; exports.openPending = ${queueEffect.arguments[0].getText(ast)};`);
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function fixture({ pending = false, shown = true, floating = false, busy = false, older = false, ready = true } = {}) {
  const cache = new Map();
  function load(relative, overrides = {}) {
    const file = path.join(repo, relative);
    if (cache.has(file)) return cache.get(file);
    const exports = {};
    cache.set(file, exports);
    const requireLocal = id => {
      if (id in overrides) return overrides[id];
      if (id.startsWith('.')) return load(path.relative(repo, path.resolve(path.dirname(file), id)) + '.ts');
      return require(require.resolve(id, { paths: [repo] }));
    };
    vm.runInNewContext(compile(fs.readFileSync(file, 'utf8')), { exports, require: requireLocal }, { filename: file });
    return exports;
  }
  const nav = load('src/renderer/components/addons/addons-navigation.ts');
  const dest = load('src/renderer/stores/destination-store.ts').useDestinationStore;
  dest.getState().show('dashboard');
  const window = new EventTarget();
  let nativeCallback, cleanup, consumeCount = 0, mutations = 0, openCount = 0;
  const state = { showSetup: busy, firstRun: false };
  const refs = { projectReadyRef:{current:ready}, setupBusy: { current: busy }, requestedAddons: { current: false }, pendingAddonsOpen: { current: false } };
  window.spalestudio = {
    isFloatingWindow: () => floating,
    setupWasShown: async () => shown,
    onAddonsOpen: callback => { nativeCallback = callback; return () => { nativeCallback = undefined; }; },
    addonsHooksInstall: () => { mutations++; throw Error('route must never install'); },
    setupRun: () => { mutations++; throw Error('route must never run setup'); },
    ...older ? {} : { addonsTakeOpenRequest: async () => { consumeCount++; const result = pending; pending = false; return result; } },
  };
  const exports = {};
  const context = { exports, window, ...refs, projectReady:ready, showSetup:busy, setupFirstRun:false,
    useEffect: callback => { cleanup = callback(); },
    setShowSetup: value => { state.showSetup = value; },
    setSetupFirstRun: value => { state.firstRun = value; },
    openAddons: tab => { openCount++; nav.openAddons(tab); },
  };
  vm.runInNewContext(route,context);
  return { state, refs, nav, dest, window, load, setReady:value=>{context.projectReady=value;refs.projectReadyRef.current=value;context.showSetup=state.showSetup;context.setupFirstRun=state.firstRun;exports.openPending();}, close: exports.closeSetup,
    nativeOpen: () => { pending = true; nativeCallback?.({ kind: 'hooks' }); },
    duplicateEvent: () => nativeCallback?.({ kind: 'hooks' }),
    rendererOpen: () => window.dispatchEvent(new Event('spalestudio:open-addons')),
    cleanup: () => cleanup?.(),
    get pending() { return pending; }, get consumes() { return consumeCount; },
    get mutations() { return mutations; }, get opens() { return openCount; },
  };
}
let passed = 0;
async function check(name, callback) { await callback(); passed++; console.log('PASS ' + name); }
(async () => {
  await check('first native request opens Hooks instead of first-run setup', async () => {
    const f = fixture({ pending: true, shown: false }); await settle();
    assert.equal(f.dest.getState().open, 'skills'); assert.equal(f.nav.useAddonsNavigation.getState().tab, 'hooks');
    assert.equal(f.state.showSetup, false); assert.equal(f.state.firstRun, false); assert.equal(f.mutations, 0); f.cleanup();
  });
  await check('normal first run still opens setup without installing', async () => {
    const f = fixture({ shown: false }); await settle();
    assert.equal(f.state.showSetup, true); assert.equal(f.state.firstRun, true); assert.equal(f.opens, 0); assert.equal(f.mutations, 0); f.cleanup();
  });
  await check('second instance opens existing project destination and consumes request once', async () => {
    const f = fixture(); await settle(); f.nativeOpen(); await settle(); f.duplicateEvent(); await settle();
    assert.equal(f.opens, 1); assert.equal(f.pending, false); assert.equal(f.dest.getState().open, 'skills'); assert.equal(f.mutations, 0); f.cleanup();
  });
  await check('request while setup runs neither dismisses wizard nor opens a competing dialog', async () => {
    const f = fixture({ busy: true }); await settle(); f.nativeOpen(); await settle();
    assert.equal(f.state.showSetup, true); assert.equal(f.refs.pendingAddonsOpen.current, true);
    assert.equal(f.opens, 0); assert.equal(f.dest.getState().open, 'dashboard');
    f.refs.setupBusy.current = false; await settle();
    assert.equal(f.state.showSetup, true, 'results remain visible until explicit close');
    f.close(); assert.equal(f.state.showSetup, false); assert.equal(f.opens, 1);
    assert.equal(f.refs.pendingAddonsOpen.current, false); assert.equal(f.mutations, 0); f.cleanup();
  });
  await check('repeated native and local requests coalesce while setup is busy', async () => {
    const f = fixture({ busy: true }); await settle(); f.nativeOpen(); f.rendererOpen(); await settle(); f.nativeOpen(); await settle();
    assert.equal(f.opens, 0); f.refs.setupBusy.current = false; f.close(); f.close();
    assert.equal(f.opens, 1); assert.equal(f.mutations, 0); f.cleanup();
  });
  await check('floating window never drains main request or registers local routes', async () => {
    const f = fixture({ floating: true, pending: true, shown: false }); await settle(); f.rendererOpen(); await settle();
    assert.equal(f.consumes, 0); assert.equal(f.pending, true); assert.equal(f.opens, 0); assert.equal(f.state.showSetup, false); f.cleanup();
  });
  await check('older native bridge remains safe and explicit renderer route works', async () => {
    const f = fixture({ older: true }); await settle(); f.rendererOpen(); await settle();
    assert.equal(f.opens, 1); assert.equal(f.mutations, 0); f.cleanup();
  });
  await check('effect cleanup releases native and renderer route listeners', async () => {
    const f = fixture(); await settle(); f.cleanup(); f.nativeOpen(); f.rendererOpen(); await settle();
    assert.equal(f.opens, 0); assert.equal(f.pending, true);
  });
  await check('returning user startup request stays queued at Home until explicit project selection', async () => {
    const f=fixture({pending:true,ready:false});await settle();
    assert.equal(f.opens,0);assert.equal(f.state.showSetup,false);assert.equal(f.refs.pendingAddonsOpen.current,true);assert.equal(f.dest.getState().open,'dashboard');
    f.nativeOpen();f.rendererOpen();await settle();assert.equal(f.opens,0);
    f.setReady(true);assert.equal(f.opens,1);assert.equal(f.dest.getState().open,'skills');assert.equal(f.nav.useAddonsNavigation.getState().tab,'hooks');assert.equal(f.nav.useAddonsNavigation.getState().shelf,'official');
    f.setReady(true);assert.equal(f.opens,1);assert.equal(f.mutations,0);f.cleanup();
  });
  await check('first-run marker still opens dedicated setup when Hooks request also arrives at Home',async()=>{
    const f=fixture({pending:true,shown:false,ready:false});await settle();assert.equal(f.opens,0);assert.equal(f.state.showSetup,true);assert.equal(f.state.firstRun,true);
    f.close();assert.equal(f.state.showSetup,false);assert.equal(f.opens,0);assert.equal(f.refs.pendingAddonsOpen.current,true);
    f.setReady(true);assert.equal(f.opens,1);assert.equal(f.mutations,0);f.cleanup();
  });
  await check('project readiness cannot dismiss an unfinished first-run setup',async()=>{
    const f=fixture({pending:true,shown:false,ready:false});await settle();f.setReady(true);assert.equal(f.opens,0);assert.equal(f.state.showSetup,true);f.close();assert.equal(f.opens,1);f.cleanup();
  });
  await check('ready app route immediately queues again after returning to Home',async()=>{
    const f=fixture();await settle();f.setReady(false);f.rendererOpen();await settle();assert.equal(f.opens,0);assert.equal(f.refs.pendingAddonsOpen.current,true);f.cleanup();
  });
  await check('actual Home render excludes full Addons and shows setup only when it was asked for',()=>{
    const React={Fragment:'Fragment',createElement:(tag,props,...children)=>({tag,props,children})};
    const context={React,projectReady:false,WindowDragStrip:'Drag',hub:null,HubOfflineNotice:'Hub',ProjectGateScreen:'ProjectGate',handleProjectReady:()=>{},showSetup:false,setupFirstRun:false,SetupWizard:'Setup',setupBusy:{current:false},closeSetup:()=>{},pendingCrash:null,CrashReportModal:'Crash',ToastContainer:'Toast'};
    vm.runInNewContext(compile('this.render=()=>{'+gateBranch.getText(ast)+'}'),context);
    const tags=tree=>tree&&typeof tree==='object'?[tree.tag,...(tree.children||[]).flatMap(tags)]:[];
    assert(!tags(context.render()).includes('Setup'),'no setup unless it was opened');
    context.showSetup=true;assert(tags(context.render()).includes('Setup'),'manual returning-user setup renders on Home');
    context.setupFirstRun=true;assert(tags(context.render()).includes('Setup'),'first-run setup renders on Home');
    assert(tags(context.render()).includes('ProjectGate'));
    assert(!source.includes('<AddonsGateOverlay />'));
  });
  await check('native source contract: only main drains flag; startup and second-instance record fixed route', () => {
    const main = fs.readFileSync(path.join(repo, 'src-tauri/src/main.rs'), 'utf8');
    assert.match(main, /"addonsTakeOpenRequest"\s*=>\s*(?:serde_json::)?json!\(window.label\(\) == "main"\s*&& ADDONS_OPEN_REQUEST.swap\(false/);
    assert.match(main, /ADDONS_OPEN_REQUEST.store\(std::env::args_os\(\).any\(\|arg\| arg == "--open-agent-setup"\)/);
    const second = main.slice(main.indexOf('tauri_plugin_single_instance::init('), main.indexOf('.plugin(tauri_plugin_dialog'));
    assert.match(second, /args.iter\(\).any\(\|arg\| arg == "--open-agent-setup"\)/);
    assert(second.indexOf('ADDONS_OPEN_REQUEST.store(true') < second.indexOf('events.emit("spalestudio:open-addons"'));
    assert(!/addons_hooks::install|setup::run|Command::new/.test(second));
  });
  console.log(`\n${passed} isolated route checks passed. Native launch and visual browser not exercised.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
