const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(r => {resolve=r;}); return {promise,resolve}; }
function load(file, modules={}, window={}) {
  const exports={};
  const js=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(js,{exports,require:name=>{assert(name in modules,'Unmocked '+name);return modules[name];},window,console,AbortController,DOMException,Symbol,setTimeout,clearTimeout},{filename:file});
  return exports;
}
const file='src/renderer/lib/boot-session-sweep.ts';
let checks=0;
function check(name, fn) {fn();checks++;console.log('PASS '+name);}
function fixture(overrides={}) {
  const api=load(file), page={}, calls=[];
  let project='p1',epoch=0, active=true, views=false;
  const ports={
    preserveRendererSessions:()=>views,
    captureProject:()=>{const id=project, before=epoch;return{id,isCurrent:()=>project===id&&epoch===before};},
    list:async()=>{calls.push('list');return[{id:'old-1'},{id:'old-2'}];},
    close:async id=>{calls.push('close:'+id);},
    endProject:async()=>{calls.push('end');active=false;},
    adoptProject:async id=>{calls.push('adopt:'+id);active=true;},
    swept:n=>calls.push('swept:'+n),closeFailed:()=>calls.push('close-failed'),...overrides,
  };
  return {api,page,calls,ports,run:()=>api.sweepBootSessions(api.pageBootSessionSweep(page),ports),
    change:id=>{project=id;epoch++;},views:()=>{views=true;},active:()=>active};
}
async function main() {
  const f=fixture();
  await f.run();
  check('orphan drain re-adopts the current project before completing',()=>{assert.deepEqual(f.calls,['list','close:old-1','close:old-2','end','adopt:p1','swept:2']);assert(f.active());});
  const refreshed=load(file);
  await refreshed.sweepBootSessions(refreshed.pageBootSessionSweep(f.page),f.ports);
  check('actual module reevaluation shares the page barrier and never sweeps twice',()=>assert.equal(f.calls.filter(x=>x==='end').length,1));
  await refreshed.sweepBootSessions(refreshed.pageBootSessionSweep({}),f.ports);
  check('a full new page still retires its orphan processes',()=>assert.equal(f.calls.filter(x=>x==='end').length,2));
  const hot=fixture();hot.views();await hot.run();
  check('first hot update preserves renderer-owned sessions without any native calls',()=>assert.deepEqual(hot.calls,[]));
  const listed=deferred(), duringList=fixture({list:()=>listed.promise});
  const listRun=duringList.run();duringList.change('p2');listed.resolve([{id:'old'}]);await listRun;
  check('project changed while listing is never closed or re-adopted by stale boot work',()=>assert.deepEqual(duringList.calls,[]));
  const close=deferred(), closing=fixture({close:()=>close.promise});
  const closeRun=closing.run();await turn();closing.change(null);close.resolve();await closeRun;
  check('project closed while terminal archives drain is not reopened',()=>assert.deepEqual(closing.calls,['list']));
  const ending=deferred(), draining=fixture({endProject:()=>ending.promise});
  const endRun=draining.run();await turn();draining.change('p2');ending.resolve();await endRun;
  check('project switch while native drain completes cannot adopt the old project',()=>assert(!draining.calls.some(x=>x.startsWith('adopt:'))));
  const empty=fixture({list:async()=>[]});await empty.run();
  check('no orphan sessions means no project shutdown or implicit adoption',()=>assert.deepEqual(empty.calls,[]));
  const failed=fixture({endProject:async()=>false});await assert.rejects(failed.run(),/could not release/);
  check('failed native shutdown blocks admission and is never reported as successful',()=>assert(!failed.calls.some(x=>x.startsWith('adopt:')||x.startsWith('swept:'))));
  const lateList=deferred(), live=fixture({list:()=>lateList.promise});const lateRun=live.run();live.views();lateList.resolve([{id:'new-live'}]);await lateRun;
  check('a terminal published during the initial list is preserved',()=>assert.deepEqual(live.calls,[]));

  const factoryRun=fixture();let gate=false;const payloads=[];
  factoryRun.ports.adoptProject=async()=>{gate=true;};
  const native={terminalCreate:async payload=>{if(!gate)throw Error('PROJECT_CLOSED: the project has closed');payloads.push(payload);return{id:'fixture-'+payloads.length,...payload};},terminalClose:async()=>{}};
  const modules={
    './resource-client':{awaitResourceAdmission:async()=> 'ticket',cancelResourceRequests:async()=>{}},
    './resource-command':{registerTerminalAdmission:()=>{},prepareGovernedCommand:async()=>{throw Error('Unexpected command');}},
    './resource-provider':{},
    '../stores/enhanced-workspace-store':{captureWorkspaceProjectContext:()=>({signal:new AbortController().signal,isCurrent:()=>true}),useEnhancedWorkspaceStore:{getState:()=>({currentWorkspaceId:'space'}),subscribe:()=>()=>{}}},
    '../stores/toast-store':{},'../../shared/agent-clis':{},'../../shared/constants':{},
    '../stores/file-explorer-store':{},'../stores/settings-store':{},'../stores/terminal-store':{},'../stores/cli-install-store':{},
    './terminal-io':{beginTerminalIO:()=>{}},'./memory/capture':{},
    './resource-launch-witness':load('src/renderer/lib/resource-launch-witness.ts'),
  };
  const factory=load('src/renderer/lib/create-terminal-session.ts',modules,{spalestudio:native});
  await assert.rejects(factory.createQueuedTerminal({type:'terminal',cwd:'C:/fixture'}),/PROJECT_CLOSED/);
  await factoryRun.run();
  await factory.createQueuedTerminal({type:'terminal',cwd:'C:/fixture'});
  const saved={type:'agent',name:'Mae',cwd:'C:/fixture',cliId:'claude',resourceProvider:'claude',launch:{file:'fixture-never-executed',args:[]},historyKey:'saved-history',historyArchiveIds:['saved-archive'],resumeNativeSessionId:'verified-saved-conversation'};
  await factory.createQueuedTerminal(saved);
  check('new Plain shell and saved restore both pass the reopened native gate',()=>assert.equal(payloads.length,2));
  check('saved restore preserves native continuation and archive identity',()=>{assert.equal(payloads[1].historyKey,saved.historyKey);assert.deepEqual([...payloads[1].historyArchiveIds],saved.historyArchiveIds);assert.equal(payloads[1].resumeNativeSessionId,saved.resumeNativeSessionId);});
  console.log('Boot session sweep: '+checks+' checks passed; no native processes or agents launched.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
