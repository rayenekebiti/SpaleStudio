const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {webcrypto}=require('node:crypto'),{createStore}=require('zustand/vanilla');
let checks=0;
function load(file,deps={}){
  const filename=path.resolve(file),mod={exports:{}};
  const source=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const requireFixture=id=>id in deps?deps[id]:load(path.resolve(path.dirname(filename),id)+'.ts');
  vm.runInNewContext(source,{module:mod,exports:mod.exports,require:requireFixture,crypto:webcrypto,TextEncoder,console,DOMException,Object},{filename});return mod.exports;
}
const source=load('src/renderer/lib/runner-source.ts'),freeze=load('src/renderer/lib/resource-launch-witness.ts').freezeQueuedLaunch;
const fixtureSource={path:'D:/fixture',target:{kind:'file',filePath:'D:/fixture/app.py',action:'run'}};
function fixture(){
  const calls=[];let failLaunch=false,dirty=false,revoked=false,closeBlocked=false,changeOnScope=false;
  const tasks=[{id:'old',name:'Run app',command:'python app.py',cwd:'D:/fixture',status:'running',terminalId:'old-terminal',startedAt:1,sourceTarget:source.captureRunSource(fixtureSource.path,fixtureSource.target)},
    {id:'unrelated',name:'Keep running',command:'never touch',cwd:'D:/other',status:'running',terminalId:'other-terminal',startedAt:1}];
  const runner=createStore(()=>({tasks,launchConfigs:[{id:'custom',type:'custom',command:'never replay'}],
    addConfig:target=>runner.setState(s=>({launchConfigs:[...s.launchConfigs,target]})),removeConfig:id=>runner.setState(s=>({launchConfigs:s.launchConfigs.filter(t=>t.id!==id)})),
    adoptApprovedRun:(plan,session)=>{calls.push(['adopt',plan,session]);return 'replacement';}}));
  const terminals=createStore(()=>({sessions:[{id:'old-terminal',cwd:'D:/fixture',createdAt:1},{id:'other-terminal',cwd:'D:/other',createdAt:2}],
    closeSessionAndWait:async id=>{calls.push(['close',id]);if(!closeBlocked)terminals.setState(s=>({sessions:s.sessions.filter(t=>t.id!==id)}));}}));
  const deps={
    '../stores/runner-store':{useRunnerStore:runner},'../stores/terminal-store':{useTerminalStore:terminals},
    '../stores/settings-store':{useSettingsStore:{getState:()=>({loadSettings:async()=>calls.push(['settings-load'])})}},
    '../stores/file-explorer-store':{useFileExplorerStore:{getState:()=>({hasUnsavedFiles:()=>dirty})}},
    '../stores/trust-store':{useTrustStore:{getState:()=>({isReadOnly:()=>false})}},'./runner-source':source,
  };
  const adapter=load('src/renderer/lib/automation-runner-controls.ts',deps);
  const invoke=(operation,input={})=>adapter.executeRunnerControls({job:{operation,input,rootPath:'D:/fixture',sessionId:'session',requestId:'receipt'},active:async()=>{if(revoked)throw Error('revoked');},call:async(method,...args)=>{
    calls.push([method,...args]);
    if(method==='automationCheckPaths'){if(changeOnScope)runner.setState(s=>({tasks:s.tasks.map(t=>t.id==='old'?{...t,startedAt:999}:t)}));return true;}
    if(method==='automationNativeExecute')return operation==='runner_saved_target_add'?{saved:true,target:{id:'saved-file',filePath:'D:/fixture/app.py'}}:operation==='runner_restart_plan'?{revision:'n'.repeat(64),target:fixtureSource.target}: {ok:true};
    if(method==='automationRunnerStart'){if(failLaunch)throw Error('native launch failed');return {plan:{cwd:'D:/fixture',name:'Run',command:'reviewed',ownerPath:null,target:fixtureSource.target},session:{id:'new-terminal'}};}
    throw Error('Unexpected native method: '+method);
  }});
  return {calls,runner,terminals,invoke,set:(key,value)=>{if(key==='dirty')dirty=value;if(key==='revoked')revoked=value;if(key==='failLaunch')failLaunch=value;if(key==='closeBlocked')closeBlocked=value;if(key==='changeOnScope')changeOnScope=value;}};
}
async function check(name,fn){await fn();checks++;console.log('PASS '+name);}
(async()=>{
  await check('queued snapshot detaches and freezes nested launch, permission and history input',()=>{
    const input={cwd:'D:/fixture',launch:{file:'codex',args:['--sandbox','workspace-write']},env:{POLICY:'original'},resumeContentRevision:'exact'};
    const snap=freeze(input);input.launch.args[1]='changed';input.env.POLICY='changed';input.resumeContentRevision='changed';
    assert.equal(snap.launch.args[1],'workspace-write');assert.equal(snap.env.POLICY,'original');assert.equal(snap.resumeContentRevision,'exact');assert(Object.isFrozen(snap.launch.args));assert(Object.isFrozen(snap.env));
  });
  await check('source equality is key-order independent and task revision binds source and terminal generation',async()=>{
    assert(source.sameRunSource(fixtureSource,{target:{action:'run',filePath:'D:/fixture/app.py',kind:'file'},path:'D:/fixture'}));
    const f=fixture(),task=f.runner.getState().tasks[0],terminal=f.terminals.getState().sessions[0];
    const first=await source.runTaskRevision(task,terminal);assert.notEqual(first,await source.runTaskRevision({...task,status:'success'},terminal));assert.notEqual(first,await source.runTaskRevision(task,{...terminal,createdAt:99}));
  });
  await check('read and queued-start only pass native receipt identities',async()=>{
    for(const op of ['runner_saved_targets','resource_queue_read','resource_queue_start']){const f=fixture();await f.invoke(op,{command:'not forwarded'});assert.deepEqual(f.calls,[['automationNativeExecute','session','receipt']]);}
  });
  await check('saved file add updates normal stores after native acknowledgement and preserves custom config',async()=>{
    const f=fixture();await f.invoke('runner_saved_target_add');assert.equal(f.runner.getState().launchConfigs[0].id,'custom');assert.equal(f.runner.getState().launchConfigs[1].id,'saved-file');assert(f.calls.some(c=>c[0]==='settings-load'));assert(!f.calls.some(c=>c[0]==='close'||c[0]==='adopt'));
  });
  await check('saved target removal neither stops tasks nor launches commands',async()=>{
    const f=fixture();await f.invoke('runner_saved_target_remove',{id:'saved-file'});assert.equal(f.runner.getState().tasks.length,2);assert(!f.calls.some(c=>c[0]==='close'||c[0]==='automationRunnerStart'));
  });
  await check('restart plan reads exact task source without mutation',async()=>{
    const f=fixture(),plan=await f.invoke('runner_restart_plan',{id:'old',...fixtureSource});assert.equal(plan.stopRequired,true);assert.match(plan.taskRevision,/^[0-9a-f]{64}$/);assert(!f.calls.some(c=>c[0]==='close'));assert.equal(f.runner.getState().tasks[0].status,'running');
  });
  await check('restart closes only exact old task before native replacement and preserves unrelated work',async()=>{
    const f=fixture(),plan=await f.invoke('runner_restart_plan',{id:'old',...fixtureSource});f.calls.length=0;
    const result=await f.invoke('runner_restart',{id:'old',...fixtureSource,expectedTaskRevision:plan.taskRevision,expectedRevision:plan.plan.revision});
    assert.equal(result.oldTaskStopped,true);assert.equal(result.taskId,'replacement');assert.equal(f.runner.getState().tasks[1].status,'running');assert(f.terminals.getState().sessions.some(t=>t.id==='other-terminal'));
    assert(f.calls.findIndex(c=>c[0]==='close')<f.calls.findIndex(c=>c[0]==='automationRunnerStart'));assert.deepEqual(f.calls.filter(c=>c[0]==='close'),[['close','old-terminal']]);
  });
  await check('unbound legacy task and mismatched source fail before native action',async()=>{
    const f=fixture();await assert.rejects(()=>f.invoke('runner_restart_plan',{id:'old',path:'D:/fixture',target:{kind:'project',id:'npm:test'}}),/does not match/);
    f.runner.setState(s=>({tasks:s.tasks.map(t=>({...t,sourceTarget:undefined}))}));await assert.rejects(()=>f.invoke('runner_restart_plan',{id:'old',...fixtureSource}),/no retained/);assert.equal(f.calls.length,0);
  });
  await check('stale revision, dirty buffers and revoked grants never close a task',async()=>{
    for(const kind of ['stale','dirty','revoked']){const f=fixture(),plan=await f.invoke('runner_restart_plan',{id:'old',...fixtureSource});f.calls.length=0;if(kind!=='stale')f.set(kind,true);
      await assert.rejects(()=>f.invoke('runner_restart',{id:'old',...fixtureSource,expectedTaskRevision:kind==='stale'?'0'.repeat(64):plan.taskRevision,expectedRevision:plan.plan.revision}));assert(!f.calls.some(c=>c[0]==='close'||c[0]==='automationRunnerStart'));}
  });
  await check('task changing during native scope validation invalidates restart review',async()=>{
    const f=fixture();f.set('changeOnScope',true);await assert.rejects(()=>f.invoke('runner_restart_plan',{id:'old',...fixtureSource}),/changed while planning/);assert(!f.calls.some(c=>c[0]==='close'));
  });
  await check('failed close blocks replacement and failed replacement reports stopped old task',async()=>{
    for(const kind of ['closeBlocked','failLaunch']){const f=fixture(),plan=await f.invoke('runner_restart_plan',{id:'old',...fixtureSource});f.calls.length=0;f.set(kind,true);
      await assert.rejects(()=>f.invoke('runner_restart',{id:'old',...fixtureSource,expectedTaskRevision:plan.taskRevision,expectedRevision:plan.plan.revision}),kind==='closeBlocked'?/old task did not close/:/old task was stopped/);
      if(kind==='closeBlocked')assert(!f.calls.some(c=>c[0]==='automationRunnerStart'));assert(!f.calls.some(c=>c[0]==='adopt'));}
  });
  await check('completed task restart does not close its terminal',async()=>{
    const f=fixture();f.runner.setState(s=>({tasks:s.tasks.map(t=>t.id==='old'?{...t,status:'success'}:t)}));const plan=await f.invoke('runner_restart_plan',{id:'old',...fixtureSource});assert.equal(plan.stopRequired,false);
    const out=await f.invoke('runner_restart',{id:'old',...fixtureSource,expectedTaskRevision:plan.taskRevision,expectedRevision:plan.plan.revision});assert.equal(out.oldTaskStopped,false);assert(!f.calls.some(c=>c[0]==='close'));
  });
  await check('closed fragments require revisions and mutation confirmations',()=>{
    const {operations}=JSON.parse(fs.readFileSync('src/shared/automation-additions-runner-controls.json','utf8'));assert.equal(operations.length,7);
    for(const op of operations){assert.equal(op.inputSchema.additionalProperties,false);if(op.effect==='mutate'){assert.equal(op.confirmation,'always');assert(op.inputSchema.required.includes('expectedRevision'));}}
  });
  console.log(`${checks} runner/queue isolated checks passed`);
})().catch(error=>{console.error(error);process.exitCode=1;});
