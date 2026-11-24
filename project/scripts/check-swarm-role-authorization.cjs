const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');
const repo = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b)=>{resolve=a;reject=b}); return {promise,resolve,reject}; };
let passed=0,failed=0;const fixtures=[];
async function check(name, fn) {
  try { await fn(); passed++; console.log('PASS '+name); }
  catch (error) { failed++; console.error('FAIL '+name, error); }
  finally { for(const h of fixtures.splice(0))h.api.dispose();await delay(1); }
}
async function compiled(file, stubs=false) {
  const build=await esbuild.build({entryPoints:[path.join(repo,file)],bundle:true,write:false,platform:'node',format:'cjs',target:'node20',
    define:{'import.meta.hot':'undefined'},plugins:stubs?[{name:'isolated-stores',setup(b){
      b.onResolve({filter:/stores\/(swarm|terminal)-store$/},args=>({path:args.path,namespace:'fixture'}));
      b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path.includes('swarm-store')
        ?'export const useSwarmStore={getState:()=>({hydrated:false,swarms:{}}),subscribe:()=>()=>{}}'
        :'export const useTerminalStore={getState:()=>({sessions:[]}),subscribe:()=>()=>{}}',loader:'js'}));
    }}]:[]});
  const module={exports:{}};vm.runInNewContext(build.outputFiles[0].text,{module,exports:module.exports,require,console,structuredClone,setTimeout,clearTimeout,window:{}});
  return module.exports;
}
function fixture(create) {
  const binding={workspaceId:'ws',scopeId:'scope',swarmCreatedAt:1};
  const rosterRevision='roster-v1:'+JSON.stringify({...binding,agents:[],coordinatorAgentId:null});
  const taskRevision='tasks-v1:'+JSON.stringify({...binding,tasks:[],removedTaskIds:[]});
  const plan={schema:1,workspaceId:'ws',scopeId:'scope',rosterRevision,taskRevision,
    roles:[{agentId:'a',expectedRole:'builder',newRole:'scout'}],taskOwners:[],coordinator:{expectedAgentId:null,newAgentId:null}};
  const context={schema:1,...binding,rosterRevision,taskRevision,coordinatorAgentId:null,
    agents:[{id:'a',workspaceId:'ws',createdAt:1,label:'Builder 1',role:'builder',sessionId:'terminal-a'}],tasks:[],removedTaskIds:[]};
  const h={plan,context,caps:{schema:1,roles:true,taskOwnerBundles:true},events:[],listeners:new Set(),receipt:null,timeoutMs:30,
    world:{hydrated:true,swarms:{ws:{workspaceId:'ws',createdAt:1,rootPath:'D:/fixture',projectId:'project'}},sessions:[{id:'terminal-a',archiveId:'archive-a'}]}};
  h.request={schema:1,requestId:'request-1',plan:structuredClone(plan),actor:{kind:'operator'},state:'pending',createdAt:900,expiresAt:5000};
  const publication=input=>({schema:1,publicationId:'publication-'+h.events.filter(e=>e[0]==='publish').length,
    workspaceId:input.context.workspaceId,scopeId:input.context.scopeId,swarmCreatedAt:input.context.swarmCreatedAt,
    rosterRevision:input.context.rosterRevision,taskRevision:input.context.taskRevision});
  h.bridge={
    swarmWorkflowCapabilities:async()=>h.caps,
    swarmWorkflowPublish:async input=>{h.events.push(['publish',structuredClone(input)]);return publication(input)},
    swarmWorkflowWithdraw:async p=>{h.events.push(['withdraw',p.publicationId]);return{schema:1,ok:true}},
    swarmWorkflowRead:async()=>structuredClone(h.request),
    swarmWorkflowList:async()=>({schema:1,requests:[structuredClone(h.request)]}),
    swarmWorkflowApprove:async p=>{h.events.push(['approve',structuredClone(p)]);h.request={...h.request,plan:structuredClone(p),state:'authorized'};return structuredClone(h.request)},
    swarmWorkflowDecide:async(id,choice)=>{h.events.push(['decide',id,choice]);h.request.state=choice==='deny'?'denied':'revoked';return structuredClone(h.request)},
    swarmWorkflowClaim:async(id,p)=>{h.events.push(['claim',id]);h.request.state='applying';return{schema:1,claimId:'claim-1',requestId:id,plan:structuredClone(p),actor:structuredClone(h.request.actor)}},
  };
  h.ports={
    workflowContext:()=>({ok:true,value:structuredClone(h.context)}),
    validateWorkflowPlan:(_s,p)=>p.workspaceId===h.context.workspaceId&&p.scopeId===h.context.scopeId&&p.rosterRevision===h.context.rosterRevision&&p.taskRevision===h.context.taskRevision
      ?{ok:true,value:p}:{ok:false,code:'stale_revision'},
    reconcileWorkflowContext:async()=>{h.events.push(['recover']);return{ok:true}},
    reconcileWorkflowRequest:async id=>{h.events.push(['reconcile',id]);return h.receipt??{ok:false,state:'applying',requestId:id,code:'commit_unconfirmed'}},
    commitAuthorizedWorkflowChange:async claim=>{h.events.push(['commit',claim]);h.request.state='applied';return h.receipt={ok:true,state:'applied',requestId:claim.requestId,commitId:'commit-1',rosterRevision:'roster-2',taskRevision:'tasks-1'}},
  };
  h.api=create({bridge:()=>h.bridge,ports:()=>h.ports,world:()=>h.world,now:()=>1000,timeoutMs:h.timeoutMs,
    subscribe:cb=>{h.listeners.add(cb);return()=>h.listeners.delete(cb)}});
  h.change=()=>h.listeners.forEach(fn=>fn());h.release=h.api.acquireWorkflowAuthority();
  h.ready=()=>h.api.publishWorkflowContext(h.context);
  h.count=kind=>h.events.filter(e=>e[0]===kind).length;
  fixtures.push(h);return h;
}
async function until(fn) {for(let n=0;n<100;n++){if(fn())return;await delay(1)}throw Error('fixture did not reach expected phase')}
function cli(source,args,patch={},child={status:0}) {
  const calls=[],output=[],stopped={};
  const process={execPath:'C:/node/node.exe',argv:['node','sp-swarm',...args],env:{SPALE_BUS_HELPER:'C:/fixture/spale-bus.mjs',SPALE_BUS_URL:'http://127.0.0.1:1',SPALE_BUS_TOKEN:'fixture-token',SPALE_AGENT_ID:'fixture-stamp',...patch},exitCode:0,exit(n){this.exitCode=n;throw stopped}};
  try {vm.runInNewContext(source,{__dirname:'D:/fixture/.spalecontest/swarms/scope/bin',process,console:{log:s=>output.push(s),error:s=>output.push(s)},require:name=>{
    if(name==='child_process')return{spawnSync:(...argv)=>{calls.push(argv);return child}};
    if(name==='fs')return new Proxy({},{get:()=>()=>{throw Error('role CLI must not read/write swarm JSON')}});
    return require(name);
  }})}catch(e){if(e!==stopped)throw e}
  return{calls,output,exit:process.exitCode};
}
(async()=>{
  const {createWorkflowAuthorityAdapter:create}=await compiled('src/renderer/lib/swarm/role-requests.ts',true);
  await check('missing dynamic native capability cannot enable persistence',async()=>{const h=fixture(create);h.bridge=new Proxy({},{get:()=>async()=>null});assert.equal((await h.api.workflowCapabilities()).roles,false);assert.equal((await h.api.approveWorkflowPlan(h.plan)).state,'unavailable');assert.equal(h.count('commit'),0)});
  await check('malformed truthy capability fields fail closed',async()=>{const h=fixture(create);h.caps.roles='true';assert.equal((await h.api.workflowCapabilities()).roles,false)});
  await check('pending request is explicit and cannot be claimed',async()=>{const h=fixture(create);await h.ready();const r=await h.api.applyAuthorizedWorkflowRequest('request-1');assert.equal(r.state,'pending');assert.equal(r.ok,false);assert.equal(h.count('claim'),0)});
  await check('unknown fields and fabricated approval bits are rejected',async()=>{const h=fixture(create);const r=await h.api.approveWorkflowPlan({...h.plan,approved:true});assert.equal(r.code,'invalid_plan');assert.equal(h.count('approve'),0)});
  await check('duplicate and out-of-order operations are rejected before approval',async()=>{const h=fixture(create);const p={...h.plan,roles:[h.plan.roles[0],h.plan.roles[0]]};assert.equal((await h.api.approveWorkflowPlan(p)).code,'invalid_plan');assert.equal(h.count('approve'),0)});
  await check('unsupported task-owner bundle never applies its role subset',async()=>{const h=fixture(create);h.caps.taskOwnerBundles=false;const r=await h.api.approveWorkflowPlan({...h.plan,taskOwners:[{taskId:'t',expectedOwnerAgentId:'a',newOwnerAgentId:'b'}]});assert.equal(r.code,'unsupported_bundle');assert.equal(h.count('claim'),0);assert.equal(h.count('approve'),0)});
  await check('final approval is detached and frozen before awaits',async()=>{const h=fixture(create);const pending=h.api.approveWorkflowPlan(h.plan);h.plan.roles[0].newRole='reviewer';const r=await pending;assert.equal(r.state,'applied');const claim=h.events.find(e=>e[0]==='commit')[1];assert.equal(claim.plan.roles[0].newRole,'scout');assert(Object.isFrozen(claim.plan.roles[0]));assert.equal(h.count('commit'),1)});
  await check('existing exact authorization is reused without another approval',async()=>{const h=fixture(create);h.request.state='authorized';assert.equal((await h.api.approveWorkflowPlan(h.plan,'request-1')).state,'applied');assert.equal(h.count('approve'),0);assert.equal(h.count('commit'),1)});
  await check('foreign request identity or workspace is rejected',async()=>{const h=fixture(create);h.request.plan.workspaceId='foreign';assert.equal((await h.api.approveWorkflowPlan(h.plan,'request-1')).code,'request_mismatch');assert.equal(h.count('commit'),0)});
  await check('mismatched approved snapshot cannot reach claim',async()=>{const h=fixture(create);h.bridge.swarmWorkflowApprove=async()=>({...h.request,state:'authorized',plan:{...h.plan,scopeId:'foreign'}});assert.equal((await h.api.approveWorkflowPlan(h.plan)).code,'authorization_unconfirmed');assert.equal(h.count('claim'),0)});
  await check('mismatched native claim snapshot cannot reach commit',async()=>{const h=fixture(create);const original=h.bridge.swarmWorkflowClaim;h.bridge.swarmWorkflowClaim=async(...args)=>({...await original(...args),plan:{...h.plan,scopeId:'foreign'}});assert.equal((await h.api.approveWorkflowPlan(h.plan)).code,'invalid_native_claim');assert.equal(h.count('commit'),0)});
  await check('native claim cannot replace authenticated actor',async()=>{const h=fixture(create);const original=h.bridge.swarmWorkflowClaim;h.bridge.swarmWorkflowClaim=async(...args)=>({...await original(...args),actor:{kind:'agent',agentId:'other',sessionId:'other',archiveId:'other',generation:'other'}});assert.equal((await h.api.approveWorkflowPlan(h.plan)).code,'invalid_native_claim');assert.equal(h.count('commit'),0)});
  await check('concurrent approvals have one shared commit',async()=>{const h=fixture(create),gate=deferred();const original=h.ports.commitAuthorizedWorkflowChange;h.ports.commitAuthorizedWorkflowChange=async c=>{await gate.promise;return original(c)};const first=h.api.approveWorkflowPlan(h.plan);await until(()=>h.count('claim')===1);assert.equal((await h.api.approveWorkflowPlan(h.plan)).code,'operation_in_progress');gate.resolve();assert.equal((await first).state,'applied');assert.equal(h.count('commit'),1)});
  await check('confirmed commit with projection failure remains applied_sync_pending',async()=>{const h=fixture(create);h.ports.commitAuthorizedWorkflowChange=async c=>({ok:true,state:'applied_sync_pending',requestId:c.requestId,commitId:'durable',rosterRevision:'r2',taskRevision:'t2',code:'mailbox_sync_pending'});const r=await h.api.approveWorkflowPlan(h.plan);assert.equal(r.ok,true);assert.equal(r.state,'applied_sync_pending')});
  await check('uncertain commit reconciles original request and never retries mutation',async()=>{const h=fixture(create);h.ports.commitAuthorizedWorkflowChange=async c=>{h.events.push(['commit',c]);throw Error('private bridge text')};const r=await h.api.approveWorkflowPlan(h.plan);assert.equal(r.state,'applying');assert.equal(r.requestId,'request-1');assert.equal(h.count('commit'),1);assert.equal(h.count('reconcile'),1);assert(!JSON.stringify(r).includes('private'))});
  await check('success without durable commit ID cannot become applied',async()=>{const h=fixture(create);h.ports.commitAuthorizedWorkflowChange=async()=>({ok:true,state:'applied',requestId:'request-1'});assert.equal((await h.api.approveWorkflowPlan(h.plan)).state,'applying')});
  await check('changed context during native claim cannot start commit',async()=>{const h=fixture(create);const original=h.bridge.swarmWorkflowClaim;h.bridge.swarmWorkflowClaim=async(...args)=>{const reply=await original(...args);h.context.taskRevision='changed';h.change();return reply};assert.equal((await h.api.approveWorkflowPlan(h.plan)).code,'context_changed_after_claim');assert.equal(h.count('commit'),0)});
  await check('reference-counted ownership withdraws only after the last release',async()=>{const h=fixture(create),release2=h.api.acquireWorkflowAuthority();await h.ready();h.release();await delay(1);assert.equal(h.listeners.size,1);assert.equal(h.count('withdraw'),0);release2();await until(()=>h.count('withdraw')===1);assert.equal(h.listeners.size,0)});
  await check('cold or removed workspace withdraws its binding',async()=>{const h=fixture(create);await h.ready();h.world.swarms.ws.historyCold=true;h.change();await until(()=>h.count('withdraw')===1);assert.equal((await h.api.approveWorkflowPlan(h.plan)).code,'context_unavailable')});
  await check('caller-supplied context cannot override native generation',async()=>{const h=fixture(create);await assert.rejects(h.api.publishWorkflowContext({...h.context,archiveId:'forged'}),/context_unavailable/)});
  await check('recovery must finish before any context publication',async()=>{const h=fixture(create);h.ports.reconcileWorkflowContext=async()=>({ok:false,code:'receipt_recovery_required'});await assert.rejects(h.ready(),/receipt_recovery_required/);assert.equal(h.count('publish'),0)});
  await check('foreign request in native list is rejected',async()=>{const h=fixture(create);h.request.plan.scopeId='foreign';await assert.rejects(h.api.listWorkflowRequests('ws','scope'),/request_context_mismatch/)});
  await check('expired authorization cannot be claimed',async()=>{const h=fixture(create);h.request.state='authorized';h.request.expiresAt=1000;assert.equal((await h.api.applyAuthorizedWorkflowRequest('request-1')).state,'expired');assert.equal(h.count('claim'),0)});
  await check('one explicit approval replaces an unused grant with only the edited final plan',async()=>{const h=fixture(create);h.request.state='authorized';h.plan.roles[0].newRole='reviewer';const r=await h.api.approveWorkflowPlan(h.plan,'request-1');assert.equal(r.state,'applied');assert.equal(h.count('approve'),1);assert.equal(h.count('claim'),1);assert.equal(h.events.find(e=>e[0]==='commit')[1].plan.roles[0].newRole,'reviewer')});
  await check('denial reports no application and calls no commit',async()=>{const h=fixture(create);const r=await h.api.denyWorkflowRequest('request-1');assert.equal(r.state,'denied');assert.equal(r.ok,false);assert.equal(h.count('commit'),0)});
  await check('late publication after dispose is withdrawn rather than restored',async()=>{const h=fixture(create),gate=deferred();const original=h.bridge.swarmWorkflowPublish;h.bridge.swarmWorkflowPublish=async input=>{const reply=await original(input);await gate.promise;return reply};await until(()=>h.count('publish')===1);h.api.dispose();gate.resolve();await until(()=>h.count('withdraw')===1);assert.equal(h.listeners.size,0);assert.equal((await h.api.workflowCapabilities()).roles,false)});
  await check('claim timeout reconciles without manufacturing a fresh approval',async()=>{const h=fixture(create);h.bridge.swarmWorkflowClaim=()=>new Promise(()=>{});const r=await h.api.approveWorkflowPlan(h.plan);assert.equal(r.state,'applying');assert.equal(r.requestId,'request-1');assert.equal(h.count('approve'),1);assert.equal(h.count('commit'),0)});
  await check('validator may not silently rewrite the approved plan',async()=>{const h=fixture(create);h.ports.validateWorkflowPlan=()=>({ok:true,value:{...h.plan,roles:[]}});assert.equal((await h.api.approveWorkflowPlan(h.plan)).code,'validator_changed_plan');assert.equal(h.count('approve'),0)});
  await check('replaying applied request only reconciles the receipt',async()=>{const h=fixture(create);await h.api.approveWorkflowPlan(h.plan);assert.equal((await h.api.applyAuthorizedWorkflowRequest('request-1')).state,'applied');assert.equal(h.count('commit'),1);assert.equal(h.count('claim'),1)});
  await check('reuse keeps the workspace locked until the existing-grant commit settles',async()=>{const h=fixture(create),gate=deferred();h.request.state='authorized';const original=h.ports.commitAuthorizedWorkflowChange;h.ports.commitAuthorizedWorkflowChange=async c=>{await gate.promise;return original(c)};const first=h.api.approveWorkflowPlan(h.plan,'request-1');await until(()=>h.count('claim')===1);assert.equal((await h.api.approveWorkflowPlan(h.plan,'request-1')).code,'operation_in_progress');gate.resolve();assert.equal((await first).state,'applied');assert.equal(h.count('commit'),1)});
  await check('edited agent request preserves its authenticated caller envelope',async()=>{const h=fixture(create);h.request.actor={kind:'agent',agentId:'a',sessionId:'terminal-a',archiveId:'archive-a',generation:'generation-a'};h.request.state='authorized';h.plan.roles[0].newRole='reviewer';const approve=h.bridge.swarmWorkflowApprove;h.bridge.swarmWorkflowApprove=async(...args)=>({...await approve(...args),actor:{kind:'operator'}});assert.equal((await h.api.approveWorkflowPlan(h.plan,'request-1')).code,'authorization_unconfirmed');assert.equal(h.count('claim'),0)});
  await check('actor field ordering is not an identity change',async()=>{const h=fixture(create);h.request.actor={kind:'agent',agentId:'a',sessionId:'terminal-a',archiveId:'archive-a',generation:'generation-a'};h.request.state='authorized';const claim=h.bridge.swarmWorkflowClaim;h.bridge.swarmWorkflowClaim=async(...args)=>({...await claim(...args),actor:{generation:'generation-a',archiveId:'archive-a',sessionId:'terminal-a',agentId:'a',kind:'agent'}});assert.equal((await h.api.approveWorkflowPlan(h.plan,'request-1')).state,'applied')});
  await check('expired pending requests are not reopened by an approval action',async()=>{const h=fixture(create);h.request.expiresAt=1000;assert.equal((await h.api.approveWorkflowPlan(h.plan,'request-1')).state,'expired');assert.equal(h.count('approve'),0)});
  for(const field of ['rootPath','projectId']) {
    await check('changing trusted '+field+' withdraws and republishes the native binding',async()=>{
      const h=fixture(create);await h.ready();h.world.swarms.ws[field]='changed';h.change();await h.ready();
      assert.equal(h.count('withdraw'),1);assert.equal(h.count('publish'),2);
      assert.equal(h.events.filter(e=>e[0]==='publish')[1][1][field],'changed');
    });
    await check('changing trusted '+field+' while publication awaits cannot retain the old binding',async()=>{
      const h=fixture(create),gate=deferred();const publish=h.bridge.swarmWorkflowPublish;
      h.bridge.swarmWorkflowPublish=async input=>{const reply=await publish(input);if(h.count('publish')===1)await gate.promise;return reply};
      await until(()=>h.count('publish')===1);h.world.swarms.ws[field]='changed';h.change();gate.resolve();await h.ready();
      assert.equal(h.count('withdraw'),1);assert.equal(h.count('publish'),2);
      assert.equal(h.events.filter(e=>e[0]==='publish')[1][1][field],'changed');
    });
    await check('changing trusted '+field+' while approval awaits prevents claiming it',async()=>{
      const h=fixture(create),gate=deferred();const approve=h.bridge.swarmWorkflowApprove;
      h.bridge.swarmWorkflowApprove=async(...args)=>{const reply=await approve(...args);await gate.promise;return reply};
      const pending=h.api.approveWorkflowPlan(h.plan);await until(()=>h.count('approve')===1);
      h.world.swarms.ws[field]='changed';h.change();gate.resolve();const reply=await pending;
      assert.equal(reply.state,'stale');assert.equal(h.count('claim'),0);assert.equal(h.count('commit'),0);
    });
  }
  await check('same-request retry after an uncertain committed response reconciles despite advanced revisions',async()=>{
    const h=fixture(create),commit=h.ports.commitAuthorizedWorkflowChange,reconcile=h.ports.reconcileWorkflowRequest;let reconciliation=0;
    h.ports.commitAuthorizedWorkflowChange=async claim=>{await commit(claim);h.context.rosterRevision='advanced';h.context.taskRevision='advanced';h.change();throw Error('response lost')};
    h.ports.reconcileWorkflowRequest=async requestId=>++reconciliation===1?{ok:false,state:'applying',requestId,code:'receipt_pending'}:reconcile(requestId);
    assert.equal((await h.api.approveWorkflowPlan(h.plan,'request-1')).state,'applying');
    const reply=await h.api.approveWorkflowPlan(h.plan,'request-1');
    assert.equal(reply.state,'applied');assert.equal(reply.commitId,'commit-1');
    assert.equal(h.count('approve'),1);assert.equal(h.count('claim'),1);assert.equal(h.count('commit'),1);
  });
  await check('receipt retry from a replaced swarm cannot report success or recreate the old workspace',async()=>{
    const h=fixture(create);await h.api.approveWorkflowPlan(h.plan);h.world.swarms.ws.createdAt=2;h.context.swarmCreatedAt=2;h.change();
    assert.equal((await h.api.approveWorkflowPlan(h.plan,'request-1')).code,'request_incarnation_changed');
    assert.equal(h.count('reconcile'),0);assert.equal(h.count('commit'),1);
  });
  await check('receipt retry cannot silently substitute another final plan',async()=>{
    const h=fixture(create);await h.api.approveWorkflowPlan(h.plan);h.plan.roles[0].newRole='reviewer';
    assert.equal((await h.api.approveWorkflowPlan(h.plan,'request-1')).code,'request_not_editable');
    assert.equal(h.count('reconcile'),0);assert.equal(h.count('approve'),1);assert.equal(h.count('commit'),1);
  });
  function receiptPublication(h, patch=()=>{}) {
    h.ports.reconcileWorkflowRequest=async requestId=>{
      h.events.push(['reconcile',requestId]);
      h.context.agents[0].role='scout';
      const binding={workspaceId:'ws',scopeId:'scope',swarmCreatedAt:1};
      h.context.rosterRevision='roster-v1:'+JSON.stringify({...binding,agents:h.context.agents,coordinatorAgentId:null});
      h.context.taskRevision='tasks-v1:'+JSON.stringify({...binding,tasks:h.context.tasks,removedTaskIds:[]});
      const receipt={ok:true,state:'applied',requestId,commitId:'recovered-commit',
        rosterRevision:h.context.rosterRevision,taskRevision:h.context.taskRevision};
      patch(receipt);h.change();return receipt;
    };
  }
  for(const state of ['applied','applied_sync_pending','applying']) {
    for(const entry of ['approval','request']) {
      await check(state+' receipt publication survives workflow changes through '+entry+' retry',async()=>{
        const h=fixture(create);await h.ready();h.request.state=state;
        receiptPublication(h,r=>{r.state=state==='applied_sync_pending'?'applied_sync_pending':'applied'});
        const reply=await (entry==='approval'?h.api.approveWorkflowPlan(h.plan,'request-1'):h.api.applyAuthorizedWorkflowRequest('request-1'));
        assert.equal(reply.ok,true);assert.equal(reply.state,state==='applied_sync_pending'?'applied_sync_pending':'applied');
        assert.equal(reply.commitId,'recovered-commit');assert.equal(reply.rosterRevision,h.context.rosterRevision);assert.equal(reply.taskRevision,h.context.taskRevision);
        assert.equal(h.count('reconcile'),1);assert.equal(h.count('approve'),0);assert.equal(h.count('claim'),0);assert.equal(h.count('commit'),0);
      });
    }
  }
  for(const [name,change] of [
    ['root',h=>{h.world.swarms.ws.rootPath='D:/replacement'}],
    ['project',h=>{h.world.swarms.ws.projectId='replacement'}],
    ['scope',h=>{h.context.scopeId='replacement'}],
    ['swarm incarnation',h=>{h.world.swarms.ws.createdAt=2;h.context.swarmCreatedAt=2}],
    ['agent incarnation',h=>{h.context.agents[0].createdAt=2}],
    ['agent identity',h=>{h.context.agents[0].id='replacement'}],
    ['session',h=>{h.context.agents[0].sessionId='replacement'}],
    ['archive',h=>{h.world.sessions[0].archiveId='replacement'}],
    ['cold history',h=>{h.world.swarms.ws.historyCold=true}],
    ['hydration',h=>{h.world.hydrated=false}],
    ['workspace removal',h=>{delete h.world.swarms.ws}],
    ['authority release',h=>{h.release()}],
    ['authority reacquire',h=>{h.release();h.release=h.api.acquireWorkflowAuthority()}],
    ['disposal',h=>{h.api.dispose()}],
  ]) {
    await check(name+' change during receipt publication still rejects success',async()=>{
      const h=fixture(create);await h.ready();h.request.state='applied';receiptPublication(h,()=>change(h));
      const reply=await h.api.applyAuthorizedWorkflowRequest('request-1');
      assert.equal(reply.ok,false);assert.equal(reply.state,'stale');assert.equal(reply.code,'context_changed');
      assert.equal(h.count('reconcile'),1);assert.equal(h.count('approve'),0);assert.equal(h.count('claim'),0);assert.equal(h.count('commit'),0);
    });
  }
  for(const [name,change] of [
    ['foreign request',r=>{r.requestId='foreign'}],
    ['missing commit',r=>{delete r.commitId}],
    ['missing revision',r=>{delete r.taskRevision}],
    ['unconfirmed result',r=>{r.ok=false;r.state='applying';r.code='receipt_pending'}],
  ]) {
    await check(name+' cannot authorize changed workflow state during reconciliation',async()=>{
      const h=fixture(create);await h.ready();h.request.state='applied';receiptPublication(h,change);
      const reply=await h.api.applyAuthorizedWorkflowRequest('request-1');
      assert.equal(reply.ok,false);assert.equal(reply.state,'stale');assert.equal(h.count('claim'),0);assert.equal(h.count('commit'),0);
    });
  }
  const source=(await compiled('src/renderer/lib/swarm/scripts.ts')).swarmScript();
  await check('role CLI uses exact argument-array helper call without filesystem authority',()=>{const r=cli(source,['role','request','--target','agent;echo injected','--role','reviewer']);assert.equal(r.exit,0);assert.equal(r.calls.length,1);assert.deepEqual(Array.from(r.calls[0][1]),['C:/fixture/spale-bus.mjs','roles','request','agent;echo injected','reviewer']);assert.equal(r.calls[0][2].shell,false)});
  for(const args of [['approve','--id','r'],['request','--target','a','--role','reviewer','--approved','true'],['request','--target','a','--role','reviewer','--target','b'],['request','--target','a','--role','admin'],['request','--target','a'],['status','--id','r','extra']])await check('role CLI rejects '+args.join(' '),()=>{const r=cli(source,['role',...args]);assert.equal(r.exit,1);assert.equal(r.calls.length,0)});
  await check('role status passes only the exact request ID',()=>{const r=cli(source,['role','status','--id','request-1']);assert.equal(r.exit,0);assert.deepEqual(Array.from(r.calls[0][1]),['C:/fixture/spale-bus.mjs','roles','status','request-1'])});
  await check('missing native identity fails closed before launching helper',()=>{const r=cli(source,['role','request','--target','a','--role','scout'],{SPALE_AGENT_ID:''});assert.equal(r.exit,1);assert.equal(r.calls.length,0)});
  await check('helper failure and timeout never claim a role changed',()=>{for(const response of [{status:1},{status:null,signal:'SIGTERM'}]){const r=cli(source,['role','status','--id','r'],{},response);assert.equal(r.exit,1);assert(!r.output.some(s=>/applied|approved/.test(s)))}});
  console.log(`Role authorization adapter/CLI: ${passed} passed, ${failed} failed. Native/store/commit ports are isolated mocks; no persistence or installed-runtime claim.`);
  if(failed)process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1});
