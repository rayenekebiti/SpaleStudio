const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const compile = source => ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const exportsStore = {};
vm.runInNewContext(compile(fs.readFileSync(path.join(root,'src/renderer/stores/space-launch-store.ts'),'utf8')), {exports:exportsStore, require, Date, Map});
const source = fs.readFileSync(path.join(root,'src/renderer/components/workspace/WorkspaceRail.tsx'),'utf8');
const ast = ts.createSourceFile('WorkspaceRail.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function declaration(name){let found;function visit(node){if(ts.isVariableDeclaration(node)&&node.name.getText(ast)===name)found=node;ts.forEachChild(node,visit);}visit(ast);assert(found,name);return 'const '+found.getText(ast)+';';}
const code = compile(declaration('createNewGrid')+'\n'+declaration('runLaunch')+'\nthis.create=createNewGrid;this.run=runLaunch;');
async function exercise(failAt){
  exportsStore.useSpaceLaunchStore.setState({launch:null});
  let count=0;const result={wizard:true,error:null,progress:null,revealed:[],toasts:[]};
  const allocation={claude:1,codex:1};
  const context={signal:new AbortController().signal,isCurrent:()=>true};
  const scope={...exportsStore,console:{log(){},error(){}},DOMException,
    getAgentCli:id=>({id,name:id==='codex'?'Codex':'Claude'}),isCustomBucket:()=>false,customCommands:[],
    draftIdRef:{current:'fixture-draft'},useOpenWorkspacesStore:{getState:()=>({entries:[{key:'fixture-owner',spaceDraftId:'fixture-draft'}],completeSpaceSetupRow(){}})},
    layout:2,folder:'C:/fixture',name:'My configured Space',allocation,mode:'create',isSwarm:false,swarmGoal:'',running:{current:false},
    useEnhancedWorkspaceStore:{getState:()=>({currentWorkspaceId:null})},spaceProjectId:()=> 'fixture-project',
    useToastStore:{getState:()=>({addToast:(...args)=>result.toasts.push(args)})},
    setWizardOpen:value=>result.wizard=value,setLaunchError:value=>result.error=value,setLaunchProgress:value=>result.progress=value,
    failureMessage:error=>error.message,reveal:ids=>result.revealed=Array.from(ids),
    ensureMemoryFor:async()=>{assert.deepEqual(Array.from(exportsStore.useSpaceLaunchStore.getState().launch.rows,row=>row.name),['Claude','Codex']);if(failAt==='memory')throw Error('Memory preparation unavailable');},
    spawn:async bucket=>{count++;if(failAt==='first'||(failAt==='second'&&count===2))throw Error('Resource admission refused');return{id:'fixture-'+count,name:bucket,type:'agent',cliId:bucket};},
  };
  vm.runInNewContext(code,scope);
  scope.launchNew=withAgents=>scope.create(withAgents,context);
  await scope.run(true);
  assert.deepEqual(allocation,{claude:1,codex:1});
  assert.equal(scope.folder,'C:/fixture');assert.equal(scope.name,'My configured Space');
  assert.equal(scope.running.current,false);assert.equal(result.progress,null);
  if(failAt==='second'){
    assert.equal(result.wizard,false);assert.deepEqual(result.revealed,['fixture-1']);
    const launch=exportsStore.useSpaceLaunchStore.getState().launch;
    assert.equal(launch.rows[0].sessionId,'fixture-1');assert.equal(launch.rows[1].phase,'failed');
    assert.match(result.error,/1 of 2 shells opened/);
  }else{
    assert.equal(result.wizard,true,'zero-created failure returns to the same configured wizard');
    assert.deepEqual(result.revealed,[]);assert.equal(exportsStore.useSpaceLaunchStore.getState().launch,null);
    assert.match(result.error,failAt==='memory'?/Memory preparation unavailable/:/Resource admission refused/);
  }
  console.log('PASS Space creation '+failAt+' failure preserves configuration and correct launch ownership');
}
(async()=>{await exercise('memory');await exercise('first');await exercise('second');console.log('3 actual Space creation failure checks passed (mocked native IO).');})().catch(error=>{console.error(error);process.exitCode=1;});
