import assert from 'node:assert/strict';
import { runLayoutLifecycle, type LifecyclePorts, type LifecycleSnapshot } from '../src/renderer/lib/automation-layout-lifecycle';
import { guardAutomationDockBack, validateAutomationDockBack } from '../src/renderer/lib/automation-floating-transfer';
import additions from '../src/shared/automation-additions-layout-lifecycle.json';

function fixture(){
  let state:LifecycleSnapshot={revision:'r1',panels:[{id:'terminal-a',component:'terminal',name:'A',sessionId:'a',floating:false,retained:false,pinned:false,paths:['D:/project'],closeBlocker:null,floatBlocker:null}],
    rows:[{key:'row',name:'Work',workspaceId:'w',sessionIds:['a','b'],panelIds:['terminal-a'],paths:['D:/project'],closeBlocker:null,resizeBlocker:null}],
    sessions:[{id:'a',name:'A',cwd:'D:/project',workspaceId:'w'},{id:'b',name:'B',cwd:'D:/project',workspaceId:'w'},{id:'other',name:'Other',cwd:'D:/project',workspaceId:'elsewhere'}]};
  const calls:string[]=[];
  const bump=()=>{state={...state,revision:'r'+(Number(state.revision.slice(1))+1)};};
  const p:LifecyclePorts={
    snapshot:()=>structuredClone(state),active:async()=>{},checkPaths:async paths=>{if(paths.some(path=>!path.startsWith('D:/project')))throw Error('outside project');},
    openPanel:c=>{calls.push('open:'+c);bump();},
    closePanel:async panel=>{calls.push('close:'+panel.id);state.panels=state.panels.filter(item=>item.id!==panel.id);bump();},
    floatPanel:async panel=>{calls.push('float:'+panel.id);state.panels[0].floating=true;bump();},
    dockPanel:async panel=>{calls.push('dock:'+panel.id);state.panels[0].floating=false;bump();},
    pinPanel:async(panel,pinned)=>{calls.push('pin:'+panel.id);state.panels[0].pinned=pinned;bump();},
    closeRow:async row=>{calls.push('row:'+row.key);state.rows=state.rows.filter(item=>item.key!==row.key);bump();},
    closeSessions:async ids=>{calls.push('stop:'+ids.join(','));state.sessions=state.sessions.filter(session=>!ids.includes(session.id));state.rows[0].sessionIds=state.rows[0].sessionIds.filter(id=>!ids.includes(id));bump();},
    prepare:async()=>({revision:'caps',spawn:async slot=>{const id='new-'+slot.name;calls.push('spawn:'+slot.name);state.rows[0].sessionIds.push(id);state.sessions.push({id,name:slot.name,cwd:'D:/project',workspaceId:'w'});bump();return id;}}),
    settleSpace:()=>{calls.push('settle');},
  };
  return {p,calls,get state(){return state;},bump};
}
async function main(){
  let checks=0;
  const test=async(name:string,body:()=>void|Promise<void>)=>{await body();checks++;console.log('PASS '+name);};
  const panel={expectedRevision:'r1',id:'terminal-a',expectedSessionId:'a',expectedFilePaths:['D:/project']};
  const row={expectedRevision:'r1',rowKey:'row',expectedSessionIds:['a','b'],expectedPanelIds:['terminal-a'],expectedFilePaths:['D:/project']};
  const allocation={expectedRevision:'r1',expectedCapabilitiesRevision:'caps',rowKey:'row',path:'D:/project',removeSessionIds:['a'],additions:[{kind:'shell',name:'C'}]};
  await test('read contains exact owners without side effects',async()=>{const f=fixture();assert.deepEqual(await runLayoutLifecycle(f.p,'lifecycle_read',{}),f.state);assert.deepEqual(f.calls,[]);});
  await test('stale revision performs no action',async()=>{const f=fixture();f.bump();await assert.rejects(runLayoutLifecycle(f.p,'panel_close',panel),/Lifecycle changed/);assert.deepEqual(f.calls,[]);});
  await test('unknown component and config cannot be opened',async()=>{const f=fixture();await assert.rejects(runLayoutLifecycle(f.p,'panel_open',{expectedRevision:'r1',component:'extension-shell'}),/Unsupported/);assert.deepEqual(f.calls,[]);});
  await test('dirty and retained owner refuses close',async()=>{for(const reason of ['unsaved editor','retained Memory']){const f=fixture();f.state.panels[0].closeBlocker=reason;await assert.rejects(runLayoutLifecycle(f.p,'panel_close',panel),new RegExp(reason));assert.deepEqual(f.calls,[]);}});
  await test('exact task and file lists are necessary',async()=>{for(const change of [{expectedSessionId:'b'},{expectedFilePaths:[]},{expectedFilePaths:['D:/project','D:/project']}]){const f=fixture();await assert.rejects(runLayoutLifecycle(f.p,'panel_close',{...panel,...change}),/not reviewed/);assert.deepEqual(f.calls,[]);}});
  await test('path failure precedes close',async()=>{const f=fixture();f.p.checkPaths=async()=>{throw Error('junction outside project');};await assert.rejects(runLayoutLifecycle(f.p,'panel_close',panel),/outside project/);assert.deepEqual(f.calls,[]);});
  await test('owner changes during native validation refuse action',async()=>{const f=fixture();f.p.checkPaths=async()=>f.bump();await assert.rejects(runLayoutLifecycle(f.p,'panel_close',panel),/Lifecycle changed/);assert.deepEqual(f.calls,[]);});
  await test('revoked grant refuses action',async()=>{const f=fixture();f.p.active=async()=>{throw Error('revoked');};await assert.rejects(runLayoutLifecycle(f.p,'panel_close',panel),/revoked/);assert.deepEqual(f.calls,[]);});
  await test('failed native close preserves reachable source',async()=>{const f=fixture();f.p.closePanel=async()=>{throw Error('native close failed');};await assert.rejects(runLayoutLifecycle(f.p,'panel_close',panel),/native close failed/);assert.equal(f.state.panels.length,1);});
  await test('float waits for native acceptance and preserves failed source',async()=>{const f=fixture();let finish!:()=>void;f.p.floatPanel=()=>new Promise<void>(resolve=>{finish=resolve;});let settled=false;const pending=runLayoutLifecycle(f.p,'panel_float',panel).then(()=>{settled=true;});await new Promise(resolve=>setImmediate(resolve));assert(!settled);assert.equal(f.state.panels.length,1);finish();await pending;});
  await test('pin and dock require a real detached owner',async()=>{const f=fixture();await assert.rejects(runLayoutLifecycle(f.p,'panel_pin',{...panel,pinned:true}),/detached/);await assert.rejects(runLayoutLifecycle(f.p,'panel_dock',panel),/detached/);assert.deepEqual(f.calls,[]);});
  await test('native dock rejection does not claim success',async()=>{const f=fixture();f.state.panels[0].floating=true;f.p.dockPanel=async()=>{throw Error('draft adoption refused');};await assert.rejects(runLayoutLifecycle(f.p,'panel_dock',panel),/adoption refused/);assert(f.state.panels[0].floating);});
  await test('detached Note and Memory dock require reviewed draft before relay',async()=>{for(const component of ['note-editor','spalecontest-memory']){const f=fixture();f.state.panels[0].component=component;f.state.panels[0].floating=true;await assert.rejects(runLayoutLifecycle(f.p,'panel_dock',panel),/expectedDraftRevision/);assert.deepEqual(f.calls,[]);assert(f.state.panels[0].floating);}});
  await test('workspace exact manifest rejects omitted and unrelated work',async()=>{for(const change of [{expectedSessionIds:['a']},{expectedSessionIds:['a','b','other']},{expectedPanelIds:[]},{expectedFilePaths:[]}]){const f=fixture();await assert.rejects(runLayoutLifecycle(f.p,'workspace_row_close',{...row,...change}),/exact workspace/);assert.deepEqual(f.calls,[]);}});
  await test('workspace close preserves unrelated runtime and saved records',async()=>{const f=fixture();const result:any=await runLayoutLifecycle(f.p,'workspace_row_close',row);assert.equal(result.savedWorkspaceDeleted,false);assert(f.state.sessions.some(t=>t.id==='other'));assert.deepEqual(f.calls,['row:row']);});
  await test('resize plan performs no stop or launch',async()=>{const f=fixture();const plan:any=await runLayoutLifecycle(f.p,'space_resize_plan',allocation);assert.equal(plan.resultingCount,2);assert.equal(plan.capabilitiesRevision,'caps');assert.deepEqual(f.calls,[]);});
  await test('resize keeps retained and unrelated sessions',async()=>{const f=fixture();await runLayoutLifecycle(f.p,'space_resize',allocation);assert.deepEqual(f.state.rows[0].sessionIds,['b','new-C']);assert(f.state.sessions.some(t=>t.id==='other'));assert.deepEqual(f.calls,['stop:a','spawn:C','settle']);});
  await test('resize rejects duplicate, foreign and out-of-bound removals',async()=>{for(const ids of [['a','a'],['other'],['a','b']]){const f=fixture();await assert.rejects(runLayoutLifecycle(f.p,'space_resize',{...allocation,removeSessionIds:ids,additions:[]}),/distinct|1 to 12/);assert.deepEqual(f.calls,[]);}});
  await test('arbitrary shell/env plan rejected before stop',async()=>{const f=fixture();await assert.rejects(runLayoutLifecycle(f.p,'space_resize',{...allocation,additions:[{kind:'shell',name:'C',command:'whoami'}]}),/commands/);assert.deepEqual(f.calls,[]);});
  await test('changed capabilities reject before native stop',async()=>{const f=fixture();await assert.rejects(runLayoutLifecycle(f.p,'space_resize',{...allocation,expectedCapabilitiesRevision:'old'}),/capabilities changed/);assert.deepEqual(f.calls,[]);});
  await test('stop failure launches nothing and preserves original owner',async()=>{const f=fixture();f.p.closeSessions=async()=>{throw Error('native stop failure');};await assert.rejects(runLayoutLifecycle(f.p,'space_resize',allocation),/native stop failure/);assert.deepEqual(f.state.rows[0].sessionIds,['a','b']);assert.deepEqual(f.calls,['settle']);});
  await test('concurrent new task after ACK prevents launch',async()=>{const f=fixture(),close=f.p.closeSessions;f.p.closeSessions=async ids=>{await close(ids);f.state.rows[0].sessionIds.push('unreviewed');};await assert.rejects(runLayoutLifecycle(f.p,'space_resize',allocation),/ownership changed during shutdown/);assert(!f.calls.some(call=>call.startsWith('spawn:')));});
  await test('partial launch failure names accepted terminal without replay',async()=>{const f=fixture(),prep=f.p.prepare;f.p.prepare=async(slots,path)=>{const result=await prep(slots,path);return{...result,spawn:async slot=>{if(slot.name==='D')throw Error('launch refused');return result.spawn(slot);}};};await assert.rejects(runLayoutLifecycle(f.p,'space_resize',{...allocation,additions:[{kind:'shell',name:'C'},{kind:'shell',name:'D'}]}),/1 accepted additions \(new-C\)/);assert.deepEqual(f.state.rows[0].sessionIds,['b','new-C']);});
  await test('late dock-back checks actual transferred paths before adoption',async()=>{let checked=0;const release=guardAutomationDockBack('editor',async(component,config)=>{assert.equal(component,'editor');if(config.path!=='D:/project/a')throw Error('outside approved root');checked++;});assert.throws(()=>guardAutomationDockBack('editor',async()=>{}),/pending/);await assert.rejects(validateAutomationDockBack('editor','editor',{path:'D:/elsewhere/a'}),/outside/);await validateAutomationDockBack('editor','editor',{path:'D:/project/a'});assert.equal(checked,1);release();});
  await test('closed bounded schemas and exact native review',()=>{
    const validate=(schema:any)=>{if(schema.type==='object'){assert.equal(schema.additionalProperties,false);const optional=Object.keys(schema.properties).filter(key=>!schema.required.includes(key));assert.deepEqual(optional,schema.properties.expectedDraftRevision?['expectedDraftRevision']:[]);Object.values(schema.properties).forEach(validate);}if(schema.type==='array'){assert(Number.isSafeInteger(schema.maxItems));validate(schema.items);}if(schema.type==='string'&&!schema.enum)assert(Number.isSafeInteger(schema.maxLength));(schema.oneOf??[]).forEach(validate);};
    for(const operation of additions.operations){validate(operation.inputSchema);if(operation.effect==='mutate')assert.equal(operation.confirmation,'always');}
  });
  console.log('PASS '+checks+' lifecycle fixtures; all stores/native APIs are isolated test ports.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
