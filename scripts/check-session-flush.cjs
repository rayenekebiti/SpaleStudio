const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const source = ts.createSourceFile('App.tsx',fs.readFileSync('src/renderer/App.tsx','utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let callback, unload, autosave;
function visit(node) { if(ts.isVariableDeclaration(node)&&node.name.getText(source)==='onFlush'&&node.initializer?.getText(source).includes('SessionFlushRequest')) callback=node.initializer; if(ts.isVariableDeclaration(node)&&node.name.getText(source)==='handleBeforeUnload')unload=node.initializer;
 if(ts.isCallExpression(node)&&node.expression.getText(source)==='useEffect'&&node.arguments[0]?.getText(source).includes('sessionSaveTimer.current = setInterval'))autosave=node.arguments[0];
 ts.forEachChild(node,visit); }
visit(source); assert(callback,'actual App session flush found');
const compiled=ts.transpileModule('onFlush = '+callback.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({project=true,localOkay=true,suspended=false,nativeOkay=true,reject=false,ready=true}={}) {
 const calls=[];
 const context={onFlush:null,projectReadyRef:{current:ready},isRowTrackingSuspended:()=>suspended,persistOpenRows:()=>{calls.push('local');return localOkay;},
  useProjectStore:{getState:()=>({currentProject:project?{}:null})},useTerminalStore:{getState:()=>({sessions:[],layout:null,activeId:null})},
  useEnhancedWorkspaceStore:{getState:()=>({exportWorkspaceRecovery:()=>({})})},gatherWorkspaceState:()=>({openRows:{entries:[],activeKey:null}}),sidebarCollapsed:false,activeView:'terminals',
  saveSession:async()=>{calls.push('native');if(reject)throw Error('disk failure');return nativeOkay;}};
 vm.runInNewContext(compiled,context);
 return {calls,run:()=>new Promise(resolve=>context.onFlush({detail:{complete:resolve}}))};
}
(async()=>{
 let count=0; async function check(name,options,expected,calls){const f=fixture(options);assert.equal(await f.run(),expected);assert.deepEqual(f.calls,calls);count++;console.log('PASS '+name);}
 await check('unhydrated project gate cannot overwrite cached rows or native recovery',{project:false,ready:false},false,[]);
 await check('no-project failed local write cannot acknowledge closed state',{project:false,localOkay:false},false,['local']);
 await check('no-project durable empty row write acknowledges successfully',{project:false},true,['local','native']);
 await check('suspended restore writes no transient rows',{project:false,suspended:true},false,[]);
 await check('project snapshot uses native acknowledgement',{},true,['native']);
 await check('negative native acknowledgement propagates',{nativeOkay:false},false,['native']);
 await check('native disk rejection propagates',{reject:true},false,['native']);

 assert(unload&&autosave,'actual App unload and autosave callbacks found');
 const compile=node=>ts.transpileModule('this.callback = '+node.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 function captureFixture(ready,dirty=false){
  const calls=[],stored=new Map([['spale_workspace_fallback','retained cached workspace']]);let tick=null;
  const context={projectReady:ready,projectReadyRef:{current:ready},settings:{autosaveEnabled:false},sessionSaveTimer:{current:null},
   isRowTrackingSuspended:()=>false,hasUnsavedAgentDrafts:()=>dirty,flushAllAgentDrafts:async()=>{calls.push('drafts')},
   setInterval:fn=>{tick=fn;return 1},clearInterval:()=>{tick=null},
   useTerminalStore:{getState:()=>({sessions:[],layout:null,activeId:null})},useProjectStore:{getState:()=>({currentProject:null})},
   useEnhancedWorkspaceStore:{getState:()=>({exportWorkspaceRecovery:()=>({})})},gatherWorkspaceState:()=>{calls.push('capture');return{openRows:{entries:[],activeKey:null}}},
   saveSession:()=>{calls.push('native')},sidebarCollapsed:false,activeView:'terminals',localStorage:{setItem:(key,value)=>{calls.push('fallback');stored.set(key,value)}}};
  return{context,calls,stored,getTick:()=>tick};
 }
 function localCheck(name,fn){fn();count++;console.log('PASS '+name)}
 localCheck('gate unload preserves fallback while still flushing dirty agent drafts first',()=>{
  const f=captureFixture(false,true);vm.runInNewContext(compile(unload),f.context);let prevented=false;
  f.context.callback({preventDefault:()=>{prevented=true}});assert(prevented);assert.deepEqual(f.calls,['drafts']);assert.equal(f.stored.get('spale_workspace_fallback'),'retained cached workspace');
 });
 localCheck('gate never starts a workspace autosave interval',()=>{
  const f=captureFixture(false);vm.runInNewContext(compile(autosave),f.context);f.context.callback();assert.equal(f.getTick(),null);assert.deepEqual(f.calls,[]);
 });
 localCheck('already queued autosave tick cannot write after returning to gate',()=>{
  const f=captureFixture(true);vm.runInNewContext(compile(autosave),f.context);const cleanup=f.context.callback();assert.equal(typeof f.getTick(),'function');f.context.projectReadyRef.current=false;f.getTick()();assert.deepEqual(f.calls,[]);assert.equal(f.stored.get('spale_workspace_fallback'),'retained cached workspace');cleanup();
 });
 localCheck('hydrated zero-workspace autosave persists the intentional empty owner set',()=>{
  const f=captureFixture(true);vm.runInNewContext(compile(autosave),f.context);f.context.callback();f.getTick()();assert.deepEqual(f.calls,['capture','native','fallback']);assert.deepEqual(JSON.parse(f.stored.get('spale_workspace_fallback')).openRows.entries,[]);
 });
 localCheck('hydrated zero-workspace unload still saves current recovery',()=>{
  const f=captureFixture(true);vm.runInNewContext(compile(unload),f.context);f.context.callback({preventDefault:()=>{}});assert.deepEqual(f.calls,['capture','native','fallback']);assert.deepEqual(JSON.parse(f.stored.get('spale_workspace_fallback')).openRows.entries,[]);
 });
 console.log(count+' actual App flush/unload/autosave checks passed; no live persistence.');
})().catch(error=>{console.error(error);process.exitCode=1;});