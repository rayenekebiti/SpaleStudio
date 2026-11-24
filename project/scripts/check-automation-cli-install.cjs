const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const plain=value=>JSON.parse(JSON.stringify(value));
function moduleFixture(path,imports,globals={}){
  const output=ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const module={exports:{}};
  vm.runInNewContext(output,{module,exports:module.exports,require:name=>{assert.ok(name in imports,`Unexpected import ${name}`);return imports[name];},Date,...globals},{filename:path});
  return module.exports;
}
function fixture(){
  const timers=[],terminalCalls=[],pending=new Set();let output;
  let terminalState={sessions:[{id:'real-terminal',background:true}],removeSession:id=>terminalCalls.push(['remove',id])};
  const terminalStore={getState:()=>terminalState,setState:fn=>{terminalCalls.push(['set']);terminalState={...terminalState,...fn(terminalState)};}};
  const native={onTerminalData:callback=>{output=callback;return()=>{};},terminalClose:id=>terminalCalls.push(['close',id])};
  const globals={window:{spalestudio:native},setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout:()=>{},setInterval:fn=>{timers.push(fn);return timers.length;},clearInterval:()=>{}};
  const store=moduleFixture('src/renderer/stores/cli-install-store.ts',{'zustand':require('zustand'),'./terminal-store':{useTerminalStore:terminalStore}},globals).useCliInstallStore;
  const api=moduleFixture('src/renderer/lib/automation-cli-install.ts',{
    '../../shared/agent-clis':{AGENT_CLIS:[{id:'codex',name:'Codex'},{id:'claude',name:'Claude'}]},
    '../stores/cli-install-store':{useCliInstallStore:store},'./install-agent-cli':{cliInstallPreparationPending:id=>pending.has(id)},
  },globals);
  const job=(patch={})=>({jobId:'job-one',provider:'codex',phase:'preparing',sequence:1,startedAt:100,blocksLaunch:true,...patch});
  const snapshot=(jobs=[job()],scope='fixture-account')=>({scope,jobs});
  return{api,store,job,snapshot,pending,timers,terminalCalls,output:(id,data)=>output?.(id,data)};
}
let passed=0;
async function check(name,fn){await fn();passed++;console.log('PASS '+name);}
(async()=>{
  await check('unchanged idle and active snapshots do not re-render subscribers',()=>{
    const f=fixture();let changes=0;const off=f.store.subscribe(()=>changes++);
    f.api.applyCliInstallSnapshot({scope:null,jobs:[]});f.api.applyCliInstallSnapshot({scope:null,jobs:[]});
    assert.equal(changes,0,'Idle snapshots are no-ops');
    f.api.applyCliInstallSnapshot(f.snapshot());assert.equal(changes,1);
    f.api.applyCliInstallSnapshot(f.snapshot());assert.equal(changes,1,'Same revision is a no-op');
    f.api.applyCliInstallSnapshot(f.snapshot([f.job({sequence:2,phase:'ready',blocksLaunch:false})]));assert.equal(changes,2);off();
  });
  await check('native preparing, staged and published remain distinct and obey native launch ownership',()=>{
    const f=fixture();f.api.applyCliInstallSnapshot(f.snapshot());assert(f.store.getState().isInstalling('codex'));
    f.api.applyCliInstallSnapshot(f.snapshot([f.job({phase:'ready',sequence:2,blocksLaunch:false})]));assert.equal(f.store.getState().installs.codex.phase,'staged');assert(!f.store.getState().isInstalling('codex'));
    f.api.applyCliInstallSnapshot(f.snapshot([f.job({phase:'published',sequence:3,blocksLaunch:false})]));assert.equal(f.store.getState().installs.codex.phase,'done');assert.equal(f.terminalCalls.length,0);
  });
  await check('native failures and partial outcomes never reveal or close a terminal',()=>{
    const f=fixture();f.api.applyCliInstallSnapshot(f.snapshot([f.job({phase:'partial',blocksLaunch:true,error:'Recovery required.'})]));
    assert(f.store.getState().isInstalling('codex'));f.store.getState().failInstall('codex','must not settle native');
    assert.equal(f.store.getState().installs.codex.error,'Recovery required.');assert.equal(f.terminalCalls.length,0);
  });
  await check('native progress cannot be completed by npm output, missing PTY or legacy timeouts',()=>{
    const f=fixture();f.store.getState().beginInstall('claude','Claude','real-terminal','fixture-token');f.api.applyCliInstallSnapshot(f.snapshot());
    f.output('', 'added 1 package');for(const fn of [...f.timers])fn();
    assert.equal(f.store.getState().installs.codex.phase,'starting');assert(f.store.getState().isInstalling('codex'));assert.equal(f.terminalCalls.length,0);
    f.output('real-terminal','[SpaleStudio:install:fixture-token:done]');assert.equal(f.store.getState().installs.claude.phase,'done');
  });
  await check('normal UI terminal installer owns its row during native observer refresh',()=>{
    const f=fixture();f.store.getState().beginInstall('codex','Codex','real-terminal','fixture-token');const old=f.store.getState().installs.codex;
    f.api.applyCliInstallSnapshot(f.snapshot([f.job({phase:'published',startedAt:Date.now()+1000,blocksLaunch:false})]));assert.equal(f.store.getState().installs.codex,old);
  });
  await check('completed legacy cleanup cannot remove a newer native installation owner',()=>{
    const f=fixture();f.store.getState().beginInstall('codex','Codex','real-terminal','fixture-token');f.output('real-terminal','[SpaleStudio:install:fixture-token:done]');
    f.api.applyCliInstallSnapshot(f.snapshot([f.job({startedAt:Date.now()+1000})]));for(const fn of [...f.timers])fn();
    assert.equal(f.store.getState().installs.codex.nativeJobId,'job-one');assert(f.store.getState().isInstalling('codex'));assert.deepEqual(f.terminalCalls,[['close','real-terminal'],['remove','real-terminal']]);
  });
  await check('late same-job snapshots and older jobs cannot rewind current progress',()=>{
    const f=fixture();f.api.applyCliInstallSnapshot(f.snapshot([f.job({phase:'ready',sequence:8,blocksLaunch:false})]));f.api.applyCliInstallSnapshot(f.snapshot());assert.equal(f.store.getState().installs.codex.phase,'staged');
    f.api.applyCliInstallSnapshot(f.snapshot([f.job({jobId:'newer',startedAt:200})]));f.api.applyCliInstallSnapshot(f.snapshot([f.job({phase:'published',sequence:99,blocksLaunch:false})]));assert.equal(f.store.getState().installs.codex.nativeJobId,'newer');
  });
  await check('changed account clears native presentation while preserving ordinary UI terminal',()=>{
    const f=fixture();f.api.applyCliInstallSnapshot(f.snapshot());f.store.getState().beginInstall('claude','Claude','real-terminal');f.api.applyCliInstallSnapshot(f.snapshot([],'different-account'));
    assert.equal(f.store.getState().installs.codex,undefined);assert.equal(f.store.getState().installs.claude.sessionId,'real-terminal');
  });
  await check('signed-out native snapshot clears old metadata and cannot carry jobs',()=>{
    const f=fixture();f.api.applyCliInstallSnapshot(f.snapshot([f.job({error:null})]));f.api.applyCliInstallSnapshot({scope:null,jobs:[]});assert.equal(f.store.getState().installs.codex,undefined);
    assert.throws(()=>f.api.applyCliInstallSnapshot({scope:null,jobs:[f.job()]}),/Invalid/);
  });
  await check('reservation covers pending native call and preserves previous staged state on refusal',()=>{
    const f=fixture();f.api.applyCliInstallSnapshot(f.snapshot([f.job({phase:'ready',blocksLaunch:false})]));const old=f.store.getState().installs.codex;
    const release=f.api.reserveCliInstall('codex','request');assert(f.store.getState().isInstalling('codex'));assert.throws(()=>f.api.reserveCliInstall('codex','other'),/in progress/);
    f.api.applyCliInstallSnapshot(f.snapshot([f.job({phase:'ready',sequence:2,blocksLaunch:false})]));assert(f.store.getState().isInstalling('codex'));release();release();assert.equal(f.store.getState().installs.codex,old);
  });
  await check('hidden-terminal creation gap blocks reviewed installs before native consumption',()=>{
    const f=fixture();f.pending.add('codex');assert.throws(()=>f.api.reserveCliInstall('codex','request'),/in progress/);assert.equal(Object.keys(f.store.getState().installs).length,0);
  });
  await check('closed bounded snapshot rejects injected paths, arbitrary providers and invalid counts',()=>{
    const f=fixture();for(const snapshot of [{...f.snapshot(),path:'private'},f.snapshot([f.job({token:'secret'})]),f.snapshot([f.job({provider:'shell'})]),f.snapshot([f.job({sequence:-1})]),f.snapshot([f.job({phase:'done'})]),f.snapshot([f.job(),f.job()]),f.snapshot(Array.from({length:65},(_,n)=>f.job({jobId:String(n)})))])assert.throws(()=>f.api.applyCliInstallSnapshot(snapshot),/Invalid/);
    assert.equal(Object.keys(f.store.getState().installs).length,0);
  });
  await check('older account response cannot replace a newer completed observation',async()=>{
    const f=fixture();let resolve;const first=f.api.refreshCliInstallSnapshot(()=>new Promise(r=>resolve=r));await f.api.refreshCliInstallSnapshot(async()=>f.snapshot([f.job({provider:'claude'})],'new-account'));resolve(f.snapshot());await first;
    assert.equal(f.store.getState().installs.codex,undefined);assert.equal(f.store.getState().installs.claude.cliId,'claude');
  });
  const job=(operation)=>({operation,sessionId:'fixture-session',requestId:'receipt',input:{provider:'codex',command:'NEVER FORWARD',path:'NEVER FORWARD'}});
  await check('mutation forwards only exact receipt and releases before status reconciliation',async()=>{
    const f=fixture(),calls=[];const result={jobId:'one',phase:'preparing',published:false};
    const actual=await f.api.runCliInstall({active:async()=>calls.push('active'),reserve:(...args)=>{calls.push(['reserve',...args]);return()=>calls.push('release');},call:async(...args)=>{calls.push(args);return result;},refresh:async()=>calls.push('refresh')},job('cli_install_start'));
    assert.equal(actual,result);assert.deepEqual(plain(calls),['active',['reserve','codex','receipt'],['automationNativeExecute','fixture-session','receipt'],'release','refresh']);
  });
  await check('refused native mutation retains its error even if observational reconciliation also fails',async()=>{
    const f=fixture(),calls=[];
    await assert.rejects(()=>f.api.runCliInstall({active:async()=>{},reserve:()=>()=>calls.push('released'),call:async()=>{throw Error('Native stale revision');},refresh:async()=>{calls.push('refresh');throw Error('Unavailable');}},job('cli_install_publish')),/stale revision/);
    assert.deepEqual(calls,['released','refresh']);
  });
  await check('status is read-only and revoked/unsupported requests never reserve or execute',async()=>{
    const f=fixture(),calls=[];const p={active:async()=>{},reserve:()=>{throw Error('Unexpected reservation');},call:async(...args)=>{calls.push(args);return{};},refresh:async()=>{}};
    await f.api.runCliInstall(p,job('cli_install_status'));assert.deepEqual(plain(calls),[['automationNativeExecute','fixture-session','receipt']]);calls.length=0;
    await assert.rejects(()=>f.api.runCliInstall(p,job('terminalWrite')),/Unsupported/);await assert.rejects(()=>f.api.runCliInstall({...p,active:async()=>{throw Error('revoked');}},job('cli_install_start')),/revoked/);assert.equal(calls.length,0);
  });
  console.log(`PASS ${passed} isolated CLI renderer fixtures; no app, npm process, installation or network action.`);
})().catch(error=>{console.error(error);process.exitCode=1;});
