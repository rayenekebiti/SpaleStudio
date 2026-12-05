
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
(async()=>{
const{createStore}=require('zustand/vanilla');const{Model,Actions,DockLocation}=await import('flexlayout-react');
const root=path.resolve(__dirname,'..'),cache=new Map(),make=v=>createStore(()=>v),disk=new Map();
let checks=0;const check=(name,ok)=>{assert.ok(ok,name);checks++;console.log('PASS '+name)};
const turn=()=>new Promise(r=>setImmediate(r));
const project=make({currentProject:{metadata:{id:'p'}},markDirty(){}}),terminal=make({sessions:[],removeSession(){throw Error('Unexpected terminal removal')}}),floating=make({floatingPanels:{}}),toasts=[];
const toast=make({addToast:(...args)=>toasts.push(args)}),dest=make({open:null,show:open=>dest.setState({open}),close:()=>dest.setState({open:null}),land:()=>dest.setState({open:'dashboard'})});
const enhanced=make({currentWorkspaceId:null,currentWorkspace:null,workspaceList:[],workspaceRecovery:{},openWorkspace:async()=>true});
const model=()=>Model.fromJson({global:{tabEnableRenderOnDemand:false,tabSetEnableDeleteWhenEmpty:false},layout:{type:'row',children:[{type:'tabset',id:'main',active:true,children:[{type:'tab',id:'dock_spale_swarm',component:'spale-swarm',name:'Swarm'}]}]}});
const dock=make({_version:0,model:model(),openTabs:new Map(),panelPlacements:new Map(),hasActivePanels:()=>dock.getState().model.getNodeById('dock_spale_swarm')!=null,
 bump:()=>dock.setState({_version:dock.getState()._version+1}),activateTab:id=>{dock.getState().model.doAction(Actions.selectTab(id));dock.getState().bump()},
 removeTab:id=>{const d=dock.getState();if(d.model.getNodeById(id))d.model.doAction(Actions.deleteTab(id));d.bump()},toggleSwarm:()=>{const d=dock.getState();if(!d.model.getNodeById('dock_spale_swarm')){d.model.doAction(Actions.addNode({type:'tab',id:'dock_spale_swarm',name:'Swarm',component:'spale-swarm'},'main',DockLocation.CENTER,-1));d.bump()}},
});
const swarms=make({swarms:{a:{workspaceId:'a',projectId:'p',createdAt:1,name:'Saved A',agents:[{sessionId:'a1'}]},b:{workspaceId:'b',projectId:'p',createdAt:2,name:'Saved B',agents:[{sessionId:'b1'}]}}});
const effects={stop:[],detach:[]};let stop=async()=>{};
const controller={stopAll:async(id,options)=>{effects.stop.push({id,options});await stop();},detach:id=>effects.detach.push(id)};
const events=[];const context={console,Map,Set,Date,AbortController,DOMException,Event,CustomEvent,TextEncoder,queueMicrotask,crypto:require('node:crypto').webcrypto,setTimeout,clearTimeout,localStorage:{getItem:k=>disk.get(k)||null,setItem:(k,v)=>disk.set(k,v)},window:{spalestudio:{},dispatchEvent:e=>events.push(e.type)}};
const ports={
 'project-store':{useProjectStore:project},'terminal-store':{useTerminalStore:terminal},'dock-store':{useDockStore:dock},'floating-store':{useFloatingStore:floating},'toast-store':{useToastStore:toast},'destination-store':{useDestinationStore:dest},'enhanced-workspace-store':{useEnhancedWorkspaceStore:enhanced},'swarm-store':{useSwarmStore:swarms},
 'space-stage-store':{SPACE_SETUP_REMOVED_EVENT:'removed',SPACE_SETUP_ROWS_RESTORED_EVENT:'restored',OPEN_SPACE_SETUP_EVENT:'open-setup',PARK_SPACE_SETUP_EVENT:'park'},
};
function load(rel){if(cache.has(rel))return cache.get(rel);const exports={};cache.set(rel,exports);const source=fs.readFileSync(path.join(root,rel),'utf8').replaceAll('import.meta.hot','undefined');const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;const req=id=>{
 if(id==='zustand')return{create:createStore};if(id==='flexlayout-react')return{Actions};const name=id.split('/').at(-1);if(ports[name])return ports[name];if(id.endsWith('/memory/close-guards'))return{rebindMemoryCloseGuards(){}};if(name==='space-setup-drafts')return{removeSpaceSetupDraft:()=>true,retainSpaceSetupDrafts(){}};
 if(id.includes('right-panel/right-panel-store'))return{openEmulatorPanel(){},useRightPanelStore:make({})};if(name==='controller')return{swarmController:controller};if(!id.startsWith('.'))return require(id);
 return load(path.posix.normalize(path.posix.join(path.posix.dirname(rel),id+'.ts')));
 };vm.runInNewContext(code,{...context,exports,require:req},{filename:rel});return exports;}
const mod=load('src/renderer/stores/open-workspaces-store.ts'),rows=mod.useOpenWorkspacesStore;
const row=(key,id)=>({key,kind:'swarm',name:id,contents:['swarm'],renamed:false,swarmWorkspaceId:id});
async function main(){
 rows.setState({entries:[row('row-a','a')],activeKey:'row-a'});mod.wireOpenWorkspaces();await turn();dock.getState().removeTab('dock_spale_swarm');await turn();
 if(process.argv.includes('--baseline')){check('Baseline reproduced: temporary singleton tab absence erases the scoped Swarm row',!rows.getState().entries.some(r=>r.key==='row-a')&&dest.getState().open==='dashboard');return;}
 check('Temporary shared tab loss retains selected saved Swarm owner',rows.getState().entries.some(r=>r.key==='row-a')&&rows.getState().activeKey==='row-a'&&dest.getState().open===null);
 check('Presentation retirement issues no stop or detach',effects.stop.length===0&&effects.detach.length===0);
 rows.getState().activate('row-a');check('Retained row can recreate its shared Swarm window',!!dock.getState().model.getNodeById('dock_spale_swarm'));
 const dockSource=fs.readFileSync(path.join(root,'src/renderer/components/dock/DockLayout.tsx'),'utf8');
 const ast=ts.createSourceFile('DockLayout.tsx',dockSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let frame,action,menu;
 function visit(node){
   if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='handleAction'&&ts.isCallExpression(node.initializer))action=node.initializer.arguments[0];
   if(ts.isJsxAttribute(node)&&node.name.getText(ast)==='onClose'&&node.initializer&&ts.isJsxExpression(node.initializer)&&node.initializer.expression?.getText(ast).includes('closeSwarmWorkspaceWindow'))frame=node.initializer.expression;
   if(ts.isObjectLiteralExpression(node)&&node.properties.some(p=>ts.isPropertyAssignment(p)&&p.name.getText(ast)==='label'&&ts.isStringLiteral(p.initializer)&&p.initializer.text==='Close')){const cb=node.properties.find(p=>ts.isPropertyAssignment(p)&&p.name.getText(ast)==='onClick');if(cb?.initializer.getText(ast).includes('closeSwarmWorkspaceWindow'))menu=cb.initializer;}
   ts.forEachChild(node,visit);
 }visit(ast);
 let explicitCalls=0;const forbid=()=>{throw Error('Close bypassed exact Swarm owner helper')};
 for(const [name,callback]of [['frame X',frame],['FlexLayout DELETE_TAB',action],['tab context Close',menu]]){
   assert(callback,'Actual '+name+' callback found');
   const code=ts.transpileModule('globalThis.callback=('+callback.getText(ast)+')',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
   const box={component:'spale-swarm',panelId:'dock_spale_swarm',node:dock.getState().model.getNodeById('dock_spale_swarm'),model:dock.getState().model,Actions,setTabCtxMenu(){},closeSwarmWorkspaceWindow:()=>{explicitCalls++;return Promise.resolve(false)},useDockStore:{getState:()=>({removeTab:forbid})}};
   vm.runInNewContext(code,box);assert.equal(box.callback({type:Actions.DELETE_TAB,data:{node:'dock_spale_swarm'}}),undefined);
   check(name+' routes to awaited owner shutdown without deleting its tab early',explicitCalls>0&&!!dock.getState().model.getNodeById('dock_spale_swarm'));explicitCalls=0;
 }
 const helper=load('src/renderer/lib/swarm/close-workspace-window.ts');
 rows.setState({entries:[row('row-a','a'),row('row-b','b')],activeKey:'row-a'});let release;stop=()=>new Promise(r=>release=r);const closing=helper.closeSwarmWorkspaceWindow('row-a');await turn();await turn();
 check('Explicit close waits for the exact owned process stop',effects.stop.at(-1)?.id==='a'&&rows.getState().entries.length===2&&!!dock.getState().model.getNodeById('dock_spale_swarm'));
 rows.getState().activate('row-b');release();assert.equal(await closing,true);check('Late close removes only its captured owner and preserves selected sibling window',rows.getState().entries.length===1&&rows.getState().entries[0].key==='row-b'&&rows.getState().activeKey==='row-b'&&!!dock.getState().model.getNodeById('dock_spale_swarm')&&effects.detach.at(-1)==='a');
 stop=async()=>{throw Error('Fixture stop failed')};check('Failed stop preserves accessible owner and window',await helper.closeSwarmWorkspaceWindow('row-b')===false&&rows.getState().entries.some(r=>r.key==='row-b')&&!!dock.getState().model.getNodeById('dock_spale_swarm')&&toasts.length>0);
 stop=()=>new Promise(r=>release=r);const stale=helper.closeSwarmWorkspaceWindow('row-b');await turn();await turn();rows.setState({entries:[row('row-b','replacement')],activeKey:'row-b'});release();check('A rebound row cannot be removed by an old stop acknowledgement',await stale===false&&rows.getState().entries[0].swarmWorkspaceId==='replacement');
 rows.setState({entries:[row('row-b','b')],activeKey:'row-b'});stop=async()=>{};check('Successful final explicit close removes row and lands on Dashboard',await helper.closeSwarmWorkspaceWindow('row-b')===true&&rows.getState().entries.length===0&&dest.getState().open==='dashboard');
 console.log(checks+' Swarm window lifecycle checks passed; no native/provider process');
}
await main();
})().catch(e=>{console.error(e);process.exitCode=1});
