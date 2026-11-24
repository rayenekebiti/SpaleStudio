const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../src/renderer/lib/swarm/controller.ts'),'utf8');
const ast=ts.createSourceFile('controller.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const controller=ast.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='SwarmController');
const names=['start','initialize','hotResume'];
const methods=names.map(name=>{const method=controller.members.find(m=>m.name?.getText(ast)===name);assert(method,name);return method.getText(ast)}).join('\n');
const compiled=ts.transpileModule(`class Subject {startPromise=null;monitor=null;attached=new Set();watchOnly=new Set();activeView=new Set();${methods}};exports.Subject=Subject`,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve}};
let project='A',history=deferred(),hydrations=[],binds=0;const historyByProject={A:history};
const state={hydrated:false,hydratedFor:null,hydrate(){if(this.hydrated&&this.hydratedFor===project)return;hydrations.push(project);this.hydrated=true;this.hydratedFor=project;history=historyByProject[project]??=deferred()}};
const exportsObject={};new Function('exports','useSwarmStore','waitForSwarmHistory','SWARM_DEBUG_BUILD','installSwarmDebug','loadSwarmPermissions',compiled)(exportsObject,{getState:()=>state},()=>history.promise,false,()=>{},async()=>{});
const subject=new exportsObject.Subject();subject.bindRuntime=()=>{if(!subject.monitor){subject.monitor={};binds++}};
let checks=0;const failures=[];function check(name,fn){try{fn();checks++;console.log('PASS '+name)}catch(e){failures.push(name+': '+e.message);console.error('FAIL '+name)}}
(async()=>{
 const first=subject.start(),parallel=subject.start();
 check('first and concurrent starts synchronously hydrate only the current project',()=>{assert.deepEqual(hydrations,['A']);assert.equal(state.hydratedFor,'A');assert.equal(binds,0)});
 historyByProject.A.resolve();await Promise.all([first,parallel]);
 check('concurrent initialization binds one runtime after history is ready',()=>assert.equal(binds,1));
 project='B';historyByProject.B=deferred();let returned=false;const second=subject.start().then(()=>returned=true);await Promise.resolve();await Promise.resolve();
 check('cached runtime startup still hydrates the newly selected project',()=>assert.equal(state.hydratedFor,'B'));
 check('new project startup waits for its own history instead of the old promise',()=>assert.equal(returned,false));
 historyByProject.B.resolve();await second;
 check('project hydration never creates a second runtime',()=>assert.equal(binds,1));
 state.hydrated=false;subject.monitor=null;historyByProject.B=deferred();const hot=subject.hotResume();await Promise.resolve();
 check('HMR resume repairs an unhydrated current store before rebinding',()=>assert.equal(state.hydrated,true));
 historyByProject.B.resolve();await hot;
 check('HMR rebinds only the suspended runtime and preserves project scope',()=>{assert.equal(binds,2);assert.equal(state.hydratedFor,'B')});
 if(failures.length)throw Error(failures.join('\n'));console.log(`${checks}/${checks} controller startup checks passed`);
})().catch(error=>{console.error(error.message);process.exitCode=1});
