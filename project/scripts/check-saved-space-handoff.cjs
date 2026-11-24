
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const {createStore}=require('zustand/vanilla');const root=path.resolve(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const rail=read('src/renderer/components/workspace/WorkspaceRail.tsx'),rowSource=read('src/renderer/stores/open-workspaces-store.ts');
function extract(source,predicate){const ast=ts.createSourceFile('fixture.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let result;(function visit(n){if(predicate(n,ast))result=n.initializer.getText(ast);ts.forEachChild(n,visit)})(ast);assert(result,'actual source callback found');return result;}
const named=(s,name)=>extract(s,(n,a)=>ts.isVariableDeclaration(n)&&n.name.getText(a)===name);
const callback=named(rail,'openSavedSpace').replace(/^useCallback\(/,'').replace(/, \[parkWizard, bringWizardForward, forgetDraft\]\)$/,'');
const save=extract(rail,(n,a)=>ts.isVariableDeclaration(n)&&n.name.getText(a)==='save'&&n.initializer?.getText(a).includes('ensureSpaceSetupRow'));
const methods=['beginSavedSpaceOpen','finishSavedSpaceOpen'].map(name=>[name,extract(rowSource,(n,a)=>ts.isPropertyAssignment(n)&&n.name.getText(a)===name)]);
const js=s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
function fixture(existing=false){
 const events=[],drafts=new Set(['setup-a','setup-b']);
 const original={key:'chooser-a',spaceDraftId:'setup-a',kind:'terminals',contents:['terminals'],name:'My draft',renamed:true,frontView:'workspace',color:'#123456'};
 const entries=[{key:'old-row',workspaceId:'old',kind:'terminals',contents:['terminals']},original,{key:'chooser-b',spaceDraftId:'setup-b',kind:'terminals',contents:['terminals']}];
 if(existing)entries.push({key:'saved-row',workspaceId:'saved',kind:'terminals',contents:['terminals'],name:'Saved'});
 const rows=createStore(()=>({entries,activeKey:original.key,syncSwarmPresentation:()=>events.push(['sync']),ensureSpaceSetupRow:()=>events.push(['ensure'])}));
 const destination=createStore(()=>({open:null,close:()=>destination.setState({open:null})}));
 const f={events,drafts,rows,destination,original,valid:true,project:'p',visible:true};
 const exports={};vm.runInNewContext(js(read('src/renderer/stores/space-launch-store.ts')),{exports,require:id=>{assert.equal(id,'zustand');return{create:createStore}},Date,Map});f.launch=exports;
 const context={...exports,AbortController,running:{current:false},savedOpenRequest:{current:null},savedOpenDraftId:{current:null},draftIdRef:{current:'setup-a'},catalogProject:{current:'p'},spaceProjectId:()=>f.project,
 useOpenWorkspacesStore:rows,useDestinationStore:destination,useProjectStore:{getState:()=>({currentProject:{metadata:{id:f.project}}})},useToastStore:{getState:()=>({addToast:(...a)=>events.push(['toast',...a])})},
 get:rows.getState,commit:(entries,activeKey)=>rows.setState({entries,activeKey}),savedOpenSequence:0,savedOpenRows:new Map(),
 captureWorkspaceProjectContext:()=>({isCurrent:()=>f.valid,signal:new AbortController().signal}),
 parkWizard:()=>{events.push(['park','setup-a']);f.visible=false},bringWizardForward:()=>{events.push(['front']);f.visible=true;rows.setState({activeKey:original.key});destination.setState({open:null})},setWizardOpen:value=>{f.visible=value},
 forgetDraft:id=>{events.push(['forget',id]);drafts.delete(id);if(context.draftIdRef.current===id){context.draftIdRef.current=null;f.visible=false}},
 useEnhancedWorkspaceStore:{getState:()=>({workspaceList:[{id:'saved',name:'Saved'}],openWorkspace:async id=>{events.push(['open',id]);return new Promise((resolve,reject)=>{f.resolve=resolve;f.reject=reject})}})},
 draftId:'setup-a',catalog:{current:{drafts:[{id:'setup-a',value:{}}]}},wizardParked:true,withStart:true,step:'open',folder:'',name:'',layout:'',allocation:{},customCommands:[],isSwarm:false,swarmGoal:'',pairShape:'',publishCatalog:()=>events.push(['publish'])};
 vm.runInNewContext(js(methods.map(([n,s])=>'this.'+n+'='+s).join(';')+';this.openSaved='+callback+';this.saveDraft='+save),context);
 rows.setState(Object.fromEntries(methods.map(([n])=>[n,context[n]])));f.context=context;f.open=context.openSaved;return f;
}
let checks=0;const check=(name,fn)=>{fn();checks++;console.log('PASS '+name)};
const owner=f=>f.rows.getState().entries.find(r=>r.key==='chooser-a');
(async()=>{
 let f=fixture(),p=f.open('saved');
 check('Cold Open immediately converts the same key/color, preserves sibling and shows owned loading',()=>{assert.equal(owner(f).workspaceId,'saved');assert.equal(owner(f).spaceDraftId,undefined);assert.equal(owner(f).color,f.original.color);assert.equal(f.rows.getState().entries.length,3);assert.equal(f.rows.getState().activeKey,'chooser-a');assert(f.drafts.has('setup-a')&&f.drafts.has('setup-b'));assert(f.launch.spaceLaunchVisible(f.launch.useSpaceLaunchStore.getState().launch,{projectId:'p',destination:null,activeRow:owner(f)}));assert.equal(f.visible,false)});
 f.context.saveDraft();check('Already queued draft debounce cannot recreate the extra green setup row',()=>assert(!f.events.some(e=>e[0]==='ensure')));
 await f.open('saved');check('Repeated click is fenced while opening',()=>assert.equal(f.events.filter(e=>e[0]==='open').length,1));
 f.resolve(true);await p;check('Cold success consumes only original draft and keeps converted row identity',()=>{assert(!f.drafts.has('setup-a'));assert(f.drafts.has('setup-b'));assert.equal(f.rows.getState().entries.length,3);assert.equal(owner(f).workspaceId,'saved');assert.equal(owner(f).color,f.original.color);assert.equal(f.launch.useSpaceLaunchStore.getState().launch,null)});
 for(const thrown of [false,true]){f=fixture();p=f.open('saved');thrown?f.reject(Error('restore failed')):f.resolve(false);await p;check((thrown?'Thrown':'False')+' restore returns exact original setup with retry and no Dashboard',()=>{for(const key of Object.keys(f.original))assert.deepEqual(owner(f)[key],f.original[key]);assert.equal(owner(f).workspaceId,undefined);assert(f.visible&&f.drafts.has('setup-a'));assert.equal(f.rows.getState().activeKey,'chooser-a');assert.equal(f.destination.getState().open,null);assert(f.events.some(e=>e[0]==='toast'))})}
 f=fixture(true);p=f.open('saved');check('Existing Go to it selects target immediately and retains original setup owner',()=>{assert.equal(f.rows.getState().activeKey,'saved-row');assert.equal(owner(f).spaceDraftId,'setup-a');assert.equal(f.rows.getState().entries.length,4)});f.resolve(true);await p;check('Existing Go to it success keeps source draft and stage parked',()=>{assert(f.drafts.has('setup-a'));assert.equal(owner(f).spaceDraftId,'setup-a');assert(!f.events.some(e=>e[0]==='forget'));assert.equal(f.visible,false)});
 for(const outcome of [false,true]){f=fixture();p=f.open('saved');f.rows.setState({activeKey:'chooser-b'});f.context.draftIdRef.current='setup-b';f.destination.setState({open:'chat'});f.resolve(outcome);await p;check('Late '+outcome+' leaves newer Chat and row untouched',()=>{assert.equal(f.rows.getState().activeKey,'chooser-b');assert.equal(f.destination.getState().open,'chat');assert(f.drafts.has('setup-b'));assert.equal(f.drafts.has('setup-a'),!outcome);assert(!f.events.some(e=>['front','toast'].includes(e[0])));assert.equal(owner(f).spaceDraftId,outcome?undefined:'setup-a')})}
 f=fixture();p=f.open('saved');f.rows.setState({activeKey:'chooser-b'});f.rows.setState({activeKey:'chooser-a'});f.resolve(false);await p;check('Leave and return does not resurrect stale failure feedback',()=>assert(!f.events.some(e=>['front','toast'].includes(e[0]))));
 f=fixture();p=f.open('saved');f.project='new-project';f.valid=false;const replacement={...f.original,spaceDraftId:'new-draft',name:'New project draft'};f.rows.setState({entries:[replacement]});f.resolve(true);await p;check('Project replacement cannot consume or restore a foreign draft',()=>{assert.equal(owner(f).spaceDraftId,'new-draft');assert(f.drafts.has('setup-a'));assert(!f.events.some(e=>['front','forget','toast'].includes(e[0])))});
 f=fixture();p=f.open('saved');f.context.savedOpenRequest.current.abort();f.resolve(false);await p;check('Unmount cancellation rolls back owned row without foreground or error',()=>{assert.equal(owner(f).spaceDraftId,'setup-a');assert(f.drafts.has('setup-a'));assert(!f.events.some(e=>['front','toast'].includes(e[0])));assert.equal(f.context.savedOpenRequest.current,null)});
 f=fixture();p=f.open('saved');f.rows.setState(s=>({entries:s.entries.map(r=>r.key==='chooser-a'?{...r,workspaceId:'other'}:r)}));f.resolve(false);await p;check('Rebound row cannot be rolled back by a stale opening token',()=>assert.equal(owner(f).workspaceId,'other'));
 f=fixture();p=f.open('saved');f.rows.setState(s=>({entries:s.entries.filter(r=>r.key!=='chooser-a'),activeKey:'chooser-b'}));f.resolve(false);await p;check('Closed source is never recreated after late failure',()=>{assert.equal(owner(f),undefined);assert.equal(f.rows.getState().entries.length,2)});
 f=fixture();p=f.open('saved');const token=f.launch.beginSpaceLaunch({ownerRowKey:'chooser-a',workspaceId:'saved',projectId:'p',name:'Saved',rows:[{key:'terminal',name:'Real terminal'}]});f.resolve(true);await p;check('Preflight completion cannot dismiss actual terminal loading replacement',()=>assert.equal(f.launch.useSpaceLaunchStore.getState().launch.token,token));
 console.log(checks+' actual saved Space handoff checks passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
