const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const root=path.resolve(__dirname,'..'),source=fs.readFileSync(path.join(root,'src/renderer/stores/enhanced-workspace-store.ts'),'utf8');
const ast=ts.createSourceFile('enhanced-workspace-store.ts',source,ts.ScriptTarget.Latest,true);const declarations=[];
(function visit(n){if(ts.isFunctionDeclaration(n)&&['identifyOutgoingWorkspace','deriveWorkspaceName'].includes(n.name?.text))declarations.push(n.getText(ast));ts.forEachChild(n,visit)})(ast);
assert.equal(declarations.length,2);const js=ts.transpileModule(declarations.join('\n')+'\nthis.identify=identifyOutgoingWorkspace;', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(){const original=[{id:'t1',workspaceId:'saved-a',pid:41,historyKey:'history-a',archiveId:'archive-a',nativeSessionId:'native-a',background:true,workspaceParked:true}];
 const f={sessions:structuredClone(original),rowCalls:[],next:0,rows:[{key:'saved-row',workspaceId:'saved-a',workspaceName:'Saved name',name:'Saved name',contents:['terminals']},{key:'chooser',spaceDraftId:'new-setup',contents:['terminals']}],active:'chooser',gathered:{name:'pf',terminalSessionIds:['t1'],terminalConfigs:[{historyKey:'history-a',archiveId:'archive-a'}]},state:{currentWorkspaceId:null,currentWorkspace:null,workspaceRecovery:{'saved-a':{id:'saved-a',name:'Original saved name',projectId:'project-a'}},workspaceList:[]}};
 const terminal={getState:()=>({sessions:f.sessions}),setState:fn=>{f.sessions=fn({sessions:f.sessions}).sessions}};
 const rows={getState:()=>({entries:f.rows,activeKey:f.active,ensureWorkspaceRow:(id,name,activate=true)=>{f.rowCalls.push({id,name,activate});let row=f.rows.find(r=>r.workspaceId===id);if(!row){row={key:'row-'+id,workspaceId:id,contents:['terminals']};f.rows.push(row)}if(activate)f.active=row.key}})};
 const state={getState:()=>({...f.state,liveStateProvider:()=>f.gathered}),setState:patch=>Object.assign(f.state,patch)};
 const context={useEnhancedWorkspaceStore:state,useTerminalStore:terminal,useOpenWorkspacesStore:rows,useProjectStore:{getState:()=>({currentProject:{metadata:{name:'pf'}}})},activeProjectId:()=> 'project-a',isEmptyGrid:g=>!(g.terminalSessionIds?.length||g.terminalConfigs?.length),crypto:{randomUUID:()=>String(++f.next)}};
 vm.runInNewContext(js,context);f.identify=context.identify;return f;
}
let checks=0;function check(name,fn){fn();checks++;console.log('PASS '+name)}
let f=fixture(),before=JSON.stringify(f.sessions);f.identify();
check('parked terminal reuses saved owner/name without changing history, runtime or sidebar selection',()=>{assert.equal(f.state.currentWorkspaceId,'saved-a');assert.equal(f.state.currentWorkspace.name,'Original saved name');assert.equal(JSON.stringify(f.sessions),before);assert.equal(f.rows.length,2);assert.equal(f.active,'chooser');assert.equal(f.next,0);assert.equal(f.rowCalls[0].activate,false)});
f=fixture();f.state.workspaceRecovery={};f.identify();check('exact existing row supplies owner name when recovery metadata is absent',()=>{assert.equal(f.state.currentWorkspaceId,'saved-a');assert.equal(f.state.currentWorkspace.name,'Saved name');assert.equal(f.next,0)});
f=fixture();f.rows=f.rows.filter(r=>r.key!=='saved-row');f.state.workspaceRecovery={};f.state.workspaceList=[{id:'saved-a',name:'Saved catalogue name',projectId:'project-a'}];f.identify();check('current-project catalogue restores absent owner row without inventing identity',()=>{assert.equal(f.state.currentWorkspaceId,'saved-a');assert.equal(f.state.currentWorkspace.name,'Saved catalogue name');assert.equal(f.active,'chooser');assert.equal(f.next,0)});
for(const [name,change] of [
 ['mixed saved owners',f=>{f.sessions.push({...f.sessions[0],id:'t2',workspaceId:'saved-b'});f.gathered.terminalSessionIds.push('t2')}],
 ['owned plus unowned terminals',f=>{f.sessions.push({...f.sessions[0],id:'t2',workspaceId:undefined});f.gathered.terminalSessionIds.push('t2')}],
 ['missing runtime ID',f=>f.gathered.terminalSessionIds.push('absent')],
 ['Chat-owned session',f=>f.sessions[0].chatOwned=true],
 ['foreign-project metadata only',f=>{f.rows=f.rows.filter(r=>r.key!=='saved-row');f.state.workspaceRecovery['saved-a'].projectId='foreign'}],
 ['unknown existing owner',f=>{f.rows=f.rows.filter(r=>r.key!=='saved-row');f.state.workspaceRecovery={}}],
 ['unowned background terminal',f=>{f.sessions[0].workspaceId=undefined}],
 ]){f=fixture();change(f);before=JSON.stringify(f.sessions);f.identify();check(name+' cannot be renamed into a fabricated live Space',()=>{assert.equal(f.state.currentWorkspaceId,null);assert.equal(f.next,0);assert.equal(JSON.stringify(f.sessions),before);assert.equal(f.rowCalls.length,0)});}
f=fixture();f.sessions[0]={...f.sessions[0],workspaceId:undefined,background:false,workspaceParked:false};before={...f.sessions[0]};f.identify();check('genuinely unowned foreground grid receives one identity and preserves all history fields',()=>{assert.equal(f.state.currentWorkspaceId,'live-1');assert.equal(f.sessions[0].workspaceId,'live-1');for(const key of ['pid','historyKey','archiveId','nativeSessionId'])assert.equal(f.sessions[0][key],before[key]);assert.equal(f.active,'chooser')});
console.log(checks+' actual outgoing Space identity checks passed.');
