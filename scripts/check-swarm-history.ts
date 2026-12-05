import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { applyPlanEvents, isSupersededPlanEvent } from '../src/renderer/lib/swarm/plan-fold';
import { recentMessages, coldSwarm } from '../src/renderer/lib/swarm/history';

async function main() {
  let diskFails=false, inserted=true;
  let duringAppend: (()=>void)|undefined;
  let duringSave: (()=>void)|undefined;
  const storage=new Map<string,string>();
  (globalThis as any).localStorage={getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v)};
  let state:any;
  const create=(factory:any)=>{const store:any=()=>state;store.getState=()=>state;store.subscribe=()=>()=>{};store.setState=(patch:any)=>{state={...state,...patch};};state=factory(store.setState,store.getState);return store;};
  const record=(id='w')=>({workspaceId:id,projectId:'p',name:'saved',goal:'Mission',rootPath:'D:/scratch',agents:[],messages:[],tasks:[{id:'task',title:'Important plan'}],goals:[],planEventIds:[],supportingKnowledge:[],selectedSkills:[],status:'completed',createdAt:1});
  const events:string[]=[];
  const deps:any={create,applyPlanEvents,isSupersededPlanEvent,reportResources:()=>{},useResourceStore:{getState:()=>({snapshot:null}),subscribe:()=>()=>{}},projectDirOf:()=>'',snapshotKeyFor:(p:string)=>'snapshot:'+p,claimLegacy:()=>({claimed:{},rest:{}}),hasOpenDraft:()=>false,
    useProjectStore:{getState:()=>({currentProject:{metadata:{id:'p'}}})},
    useEnhancedWorkspaceStore:{getState:()=>({})},
    recentMessages,coldSwarm,historyProject:(p:string)=>p??'',
    ensureSwarmDurable:async()=>{events.push('migrate');if(diskFails)throw Error('disk full');},
    historyCall:async()=>{events.push('append');duringAppend?.();return{ok:true,inserted};},
    saveSwarm:async()=>{events.push('save');if(diskFails)throw Error('disk full');duringSave?.();},
    loadSwarm:async(r:any)=>({...r,...record(),historyCold:false,messages:[{id:'old',content:'Saved forever'}]}),
  };
  let source=readFileSync(new URL('../src/renderer/stores/swarm-store.ts',import.meta.url),'utf8');
  source=source.replace(/import\.meta/g,'({ env: { DEV: false } })');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports:any={};new Function('require','exports',compiled)(()=>new Proxy({}, {get:(_t,k)=>deps[String(k)]??(()=>undefined)}),exports);
  const store=exports.useSwarmStore;
  const reset=()=>store.setState({swarms:{w:record()},hydratedFor:'p',hydrated:true,view:'chooser',openedWorkspaceId:null});
  const message=(id:string,content='x')=>({id,workspaceId:'w',content,fromAgentLabel:'Builder',timestamp:1,type:'message'});
  reset();diskFails=true;
  await assert.rejects(state.addMessage(message('new')));assert.equal(state.swarms.w.messages.length,0);assert.ok(state.swarms.w.historyError);
  diskFails=false;inserted=false;assert.equal(await state.addMessage(message('duplicate')),false);assert.equal(state.swarms.w.messages.length,0);
  inserted=true;events.length=0;assert.equal(await state.addMessage(message('new')),true);assert.deepEqual(events.slice(0,2),['migrate','append']);
  await state.addMessage(message('giant','x'.repeat(3*1024*1024)));assert.equal(state.swarms.w.messages.at(-1).historyLarge,true);assert.equal(state.swarms.w.messages.at(-1).content.length,2000);
  duringAppend=()=>store.setState({swarms:{w:{...record(),projectId:'other'}},hydratedFor:'other'});
  assert.equal(await state.addMessage(message('race')),false);assert.equal(state.swarms.w.messages.length,0);duringAppend=undefined;
  reset();diskFails=true;await state.releaseInactiveHistory();assert.ok(!state.swarms.w.historyCold);assert.equal(state.swarms.w.tasks.length,1);
  diskFails=false;duringSave=()=>store.setState({swarms:{w:{...state.swarms.w,goal:'new user edit'}}});
  await state.releaseInactiveHistory();assert.ok(!state.swarms.w.historyCold);duringSave=undefined;
  await state.releaseInactiveHistory();assert.equal(state.swarms.w.historyCold,true);assert.equal(state.swarms.w.tasks.length,0);
  assert.equal(await state.ensureHistoryLoaded('w'),true);assert.equal(state.swarms.w.tasks[0].title,'Important plan');assert.equal(state.swarms.w.messages[0].content,'Saved forever');
  {
    const warm = coldSwarm({ ...record(), agents: [{
      id: 'a1', workspaceId: 'w', label: 'Builder 1', role: 'builder', agentType: 'codex',
      autoApprove: false, launchMode: 'normal', status: 'running', paneId: 'p1',
      model: 'gpt-6-astra', effort: 'high', roleBrief: 'Owns the parser',
      swarmScopeId: 'scope-abc', cwd: 'D:/examples/app', currentTaskId: 't1',
    }], messages: [{ id: 'm', content: 'x' }], tasks: [{ id: 't1', title: 'T' }] } as never) as never as { agents: Array<Record<string, unknown>>; messages: unknown[]; tasks: unknown[] };
    const a = warm.agents[0];
    assert.equal(a.model, 'gpt-6-astra', 'a cold agent keeps the model it was launched with');
    assert.equal(a.effort, 'high', 'and its effort');
    assert.equal(a.roleBrief, 'Owns the parser', 'and the brief that says what it owns');
    assert.equal(a.swarmScopeId, 'scope-abc', 'and the scope its folders were made under');
    assert.equal(a.cwd, 'D:/examples/app', 'and the folder it ran in');
    assert.equal(a.currentTaskId, 't1', 'and the task it was on');
    assert.equal(warm.messages.length, 0, 'while the transcript still goes');
    assert.equal(warm.tasks.length, 0, 'and so do the tasks');
  }
  state.swarms.w={...record(),agents:[{sessionId:'live'}]};await state.releaseInactiveHistory();assert.ok(!state.swarms.w.historyCold);
  state.swarms.w={...record(),tasks:[{id:'task',title:'Saved result',status:'done',updatedAt:1000,notes:[]}],planEventIds:[]};
  assert.equal(state.applyPlanEvents('w',[{id:'old-evicted-id',workspaceId:'w',type:'task_updated',timestamp:100,task:{id:'task',status:'assigned'}}]).length,0);
  assert.equal(state.swarms.w.tasks[0].status,'done','legacy event replay cannot regress newer durable state');
  assert.equal(state.applyPlanEvents('w',[{id:'old-note',workspaceId:'w',type:'task_note_added',timestamp:50,taskId:'task',note:{id:'note',text:'old note',timestamp:50}}]).length,0);
  assert.equal(state.swarms.w.tasks[0].updatedAt,1000,'old note replay cannot lower the version of saved task state');
  assert.equal(state.applyPlanEvents('w',[{id:'fresh-event',workspaceId:'w',type:'task_updated',timestamp:1500,task:{id:'task',status:'building'}}]).length,1);
  assert.equal(state.swarms.w.tasks[0].status,'building','fresh task changes remain actionable');
  {
    const mk=(i:number,type:string,from='Builder 1'):any=>({id:'m'+i,workspaceId:'w',fromAgentId:from,fromAgentLabel:from,toAgentLabel:'Coordinator 1',content:'x'.repeat(10),timestamp:i,type});
    const flood=[mk(0,'escalation'),mk(1,'message','@operator'),mk(2,'worker_done'),...Array.from({length:700},(_,i)=>mk(i+3,'message'))];
    const kept=recentMessages(flood,500,2*1024*1024);
    assert.ok(['m0','m1','m2'].every(id=>kept.some(m=>m.id===id)),'an old escalation, operator line and completion survive a routine flood');
    assert.equal(kept.filter(m=>m.type==='message'&&m.fromAgentLabel!=='@operator').length,500,'routine messages still obey the entry bound');
    assert.ok(kept.every((m,i)=>i===0||m.timestamp>kept[i-1].timestamp),'chronological order is kept');
    const small=[mk(0,'message'),mk(1,'escalation')];
    assert.equal(recentMessages(small,500),small,'a set that fits is returned as is');
  }
  console.log('Swarm history: durability acknowledgement, failed disk pinning, idempotence, byte preview, project races, inactive release/reload and active pinning passed.');
}
void main().catch(e=>{console.error(e);process.exitCode=1;});
