import assert from 'node:assert/strict';
import { cloneWorkflowDraft, reviewedWorkflowPlan, setWorkflowRole, setWorkflowTaskOwner, suggestWorkflowRecovery, validateWorkflowDraft, workflowAdvice,
  type WorkflowSnapshot, type WorkflowEvidence, type WorkflowProposal, type WorkflowDraft } from '../src/renderer/lib/swarm/recovery-proposal';

const now = 100_000;
const fixture = (): WorkflowSnapshot => ({ workspaceId:'w', scopeId:'scope', rosterRevision:'roster-1', taskRevision:'tasks-1',coordinatorAgentId:'c',
  agents:[
    {id:'c',label:'Coordinator',role:'coordinator',available:false},
    {id:'b',label:'Builder',role:'builder',available:true},
    {id:'s',label:'Scout',role:'scout',available:true},
    {id:'r',label:'Reviewer',role:'reviewer',available:false},
    {id:'v',label:'Verifier',role:'verifier',available:true},
  ],
  tasks:[
    {id:'review',title:'Written patch',ownerAgentId:'b',status:'review',authorAgentIds:['b'],authorHistoryComplete:true,reviewerAgentId:'r'},
    {id:'coord-task',title:'Pending coordination',ownerAgentId:'c',status:'building',authorAgentIds:['c'],authorHistoryComplete:true,reviewerAgentId:null},
    {id:'reviewer-task',title:'Pending inspection',ownerAgentId:'r',status:'assigned',authorAgentIds:['r'],authorHistoryComplete:true,reviewerAgentId:null},
  ],
});
const evidence: WorkflowEvidence[] = [
  {agentId:'c',kind:'access-denied',confidence:'observed',observedAt:now-100},
  {agentId:'r',kind:'usage-limit',confidence:'observed',observedAt:now-100},
];
const proposal = (s:WorkflowSnapshot, draft=suggestWorkflowRecovery(s,evidence)):WorkflowProposal => ({ id:'request-1',workspaceId:s.workspaceId,scopeId:s.scopeId,
  rosterRevision:s.rosterRevision,taskRevision:s.taskRevision,expiresAt:now+1000,evidence,draft });
let passed=0;
function check(name:string,run:()=>void){run();passed++;console.log('PASS '+name);}

check('confirmed access and usage failures produce a deterministic suggestion with independent review',()=>{
  const s=fixture(), before=JSON.stringify(s), d=suggestWorkflowRecovery(s,evidence);
  assert.deepEqual(d.roles.map(r=>[r.agentId,r.newRole]),[['c','custom'],['b','coordinator'],['r','custom'],['v','reviewer']]);
  assert.ok(d.taskOwners.every(t=>t.newOwnerAgentId==='s'&&t.newStatus==='assigned'));
  assert.deepEqual(validateWorkflowDraft(s,proposal(s,d),d,now),[]);assert.equal(JSON.stringify(s),before);
  assert.deepEqual(suggestWorkflowRecovery(s,evidence),d);
});
check('mail, network, input, unknown and unconfirmed reports do not automatically reassign anyone',()=>{
  for(const kind of ['delivery-stalled','connection','awaiting-input','unknown'] as const)assert.deepEqual(suggestWorkflowRecovery(fixture(),[{agentId:'c',kind,confidence:'observed',observedAt:now}]),{roles:[],taskOwners:[]});
  assert.deepEqual(suggestWorkflowRecovery(fixture(),evidence.map(e=>({...e,confidence:'reported'}))),{roles:[],taskOwners:[]});
  assert.match(workflowAdvice({agentId:'v',kind:'delivery-stalled',confidence:'observed',observedAt:now,unreadCount:5}),/not evidence of exhausted tokens/);
});
check('editing a role changes only the draft; choosing the original role cancels that edit',()=>{
  const s=fixture(), p=proposal(s), before=JSON.stringify(p);const edited=setWorkflowRole(s,p.draft,'s','custom');
  assert.equal(edited.roles.find(r=>r.agentId==='s')?.newRole,'custom');assert.equal(s.agents[2].role,'scout');assert.equal(JSON.stringify(p),before);
  assert.equal(setWorkflowRole(s,edited,'s','scout').roles.some(r=>r.agentId==='s'),false);
});
check('edited ownership preserves author evidence and visibly returns work to Assigned',()=>{
  const s=fixture(), p=proposal(s);const draft=setWorkflowTaskOwner(s,p.draft,'coord-task','v');
  assert.equal(draft.taskOwners.find(t=>t.taskId==='coord-task')?.newStatus,'assigned');assert.deepEqual(s.tasks[1].authorAgentIds,['c']);
  assert.equal(setWorkflowTaskOwner(s,draft,'coord-task','c').taskOwners.some(t=>t.taskId==='coord-task'),false);
});
check('old workspace, scope, roster and task revisions cannot be approved',()=>{
  for(const field of ['workspaceId','scopeId','rosterRevision','taskRevision'] as const){const s=fixture(),p=proposal(s);const current={...s,[field]:'replacement'};assert.ok(validateWorkflowDraft(current,p,p.draft,now).some(e=>e.includes('changed')));assert.throws(()=>reviewedWorkflowPlan(current,p,p.draft,now));}
});
check('expired or invalid deadlines are rejected at the final review boundary',()=>{
  for(const expiresAt of [now,now-1,NaN,Infinity]){const s=fixture(),p={...proposal(s),expiresAt};assert.throws(()=>reviewedWorkflowPlan(s,p,p.draft,now),/expired/);}
});
check('promotion cannot silently leave two coordinators',()=>{
  const s=fixture(), d:WorkflowDraft={roles:[{agentId:'b',expectedRole:'builder',newRole:'coordinator'}],taskOwners:[]};assert.ok(validateWorkflowDraft(s,proposal(s,d),d,now).some(e=>e.includes('one coordinator')));
});
check('a reviewer cannot take over their own pending review or receive transferred implementation work',()=>{
  const s=fixture(),d:WorkflowDraft={roles:[{agentId:'b',expectedRole:'builder',newRole:'reviewer'}],taskOwners:[]};assert.ok(validateWorkflowDraft(s,proposal(s,d),d,now).some(e=>e.includes('own pending work')));
  const p=proposal(s), edited=setWorkflowTaskOwner(s,p.draft,'coord-task','v');assert.ok(validateWorkflowDraft(s,p,edited,now).some(e=>e.includes('implementation work')));
});
check('unavailable candidates cannot be assigned fresh work or a new active role',()=>{
  const s=fixture(),p=proposal(s);const d=setWorkflowRole(s,p.draft,'r','builder');assert.ok(validateWorkflowDraft(s,p,d,now).some(e=>e.includes('not confirmed available')));
  const d2=setWorkflowTaskOwner(s,p.draft,'coord-task','r');assert.ok(validateWorkflowDraft(s,p,d2,now).some(e=>e.includes('not confirmed available')));
});
check('done, cancelled, blocked and review tasks cannot be silently reopened by a recovery transfer',()=>{
  for(const status of ['done','cancelled','blocked','review'] as const){const s=fixture();s.tasks=[{...s.tasks[1],status}];const d=setWorkflowTaskOwner(s,{roles:[],taskOwners:[]},'coord-task','s');assert.ok(validateWorkflowDraft(s,proposal(s,d),d,now).some(e=>e.includes('task transfer')));}
});
check('changed owner, changed task state and missing targets require a fresh proposal',()=>{
  const s=fixture(),p=proposal(s);for(const mutation of [()=>{s.tasks[1]={...s.tasks[1],ownerAgentId:'b'};},()=>{s.tasks[1]={...s.tasks[1],status:'review'};},()=>{s.agents=s.agents.filter(a=>a.id!=='s');}]){mutation();assert.ok(validateWorkflowDraft(s,p,p.draft,now).length);}
});
check('duplicate operations and unsupported role/action fields are refused',()=>{
  const s=fixture(),p=proposal(s),d=cloneWorkflowDraft(p.draft);d.roles.push({...d.roles[0]});assert.ok(validateWorkflowDraft(s,p,d,now).length);
  const extras={...p.draft,permissions:{allow:true}} as WorkflowDraft;assert.ok(validateWorkflowDraft(s,p,extras,now).some(e=>e.includes('unsupported')));
  const altered=cloneWorkflowDraft(p.draft);(altered.roles[0] as any).newRole='administrator';assert.ok(validateWorkflowDraft(s,p,altered,now).length);
  const injected=cloneWorkflowDraft(p.draft);(injected.taskOwners[0] as any).command='read account keys';assert.throws(()=>reviewedWorkflowPlan(s,p,injected,now));
});
check('empty proposal cannot be mistaken for approval to perform arbitrary work',()=>{
  const s=fixture(),d={roles:[],taskOwners:[]};assert.throws(()=>reviewedWorkflowPlan(s,proposal(s,d),d,now),/at least one change/);
});
check('final reviewed plan contains only exact scoped edits and remains immutable after later local edits',()=>{
  const s=fixture(),p=proposal(s),d=cloneWorkflowDraft(p.draft), final=reviewedWorkflowPlan(s,p,d,now);const frozen=JSON.stringify(final);
  d.roles[0].newRole='builder';d.taskOwners.length=0;assert.equal(JSON.stringify(final),frozen);
  assert.deepEqual(Object.keys(final).sort(),['schema','workspaceId','scopeId','rosterRevision','taskRevision','roles','taskOwners','coordinator'].sort());
  assert.ok(Object.isFrozen(final)&&Object.isFrozen(final.roles)&&Object.isFrozen(final.roles[0])&&Object.isFrozen(final.taskOwners));
  assert.throws(()=>{(final.roles[0] as any).newRole='builder';});assert.equal('approved' in final,false);assert.deepEqual(final.coordinator,{expectedAgentId:'c',newAgentId:'b'});assert.equal('requestId' in final,false);
});

check('a recorded reviewer cannot receive the task even after changing their role',()=>{
  const s=fixture();s.tasks[1]={...s.tasks[1],reviewerAgentId:'s'};
  assert.ok(!suggestWorkflowRecovery(s,evidence).taskOwners.some(t=>t.taskId==='coord-task'));
  const p=proposal(s),d=setWorkflowTaskOwner(s,p.draft,'coord-task','s');
  assert.ok(validateWorkflowDraft(s,p,d,now).some(e=>e.includes('recorded reviewer')));
});
check('ambiguous and mismatched current coordinator identities are refused',()=>{
  const s=fixture();s.coordinatorAgentId='s';const p=proposal(s);assert.throws(()=>reviewedWorkflowPlan(s,p,p.draft,now),/coordinator identity/);
  s.coordinatorAgentId='c';s.agents=[...s.agents,{id:'c2',label:'Second coordinator',role:'coordinator',available:true}];
  assert.deepEqual(suggestWorkflowRecovery(s,evidence),{roles:[],taskOwners:[]});
  const d=setWorkflowRole(s,{roles:[],taskOwners:[]},'c2','custom');assert.throws(()=>reviewedWorkflowPlan(s,proposal(s,d),d,now),/coordinator identity/);
});
check('an existing independent reviewer is reused instead of promoting an extra replacement',()=>{
  const s=fixture();s.agents=s.agents.map(a=>a.id==='v'?{...a,role:'reviewer'}:a);
  const d=suggestWorkflowRecovery(s,evidence);assert.ok(d.roles.some(r=>r.agentId==='r'&&r.newRole==='custom'));assert.ok(!d.roles.some(r=>r.newRole==='reviewer'));
  assert.deepEqual(validateWorkflowDraft(s,proposal(s,d),d,now),[]);
});
check('null and no-op operation rows fail closed before final snapshot creation',()=>{
  const s=fixture(),p=proposal(s);
  for(const row of [null,{agentId:'s',expectedRole:'scout',newRole:'scout'}]){const d=cloneWorkflowDraft(p.draft);d.roles.push(row as any);assert.throws(()=>reviewedWorkflowPlan(s,p,d,now));}
  const d=cloneWorkflowDraft(p.draft);d.taskOwners[0].newOwnerAgentId=d.taskOwners[0].expectedOwnerAgentId!;assert.throws(()=>reviewedWorkflowPlan(s,p,d,now));
});
for (const complete of [false, undefined]) check(`incomplete pending-review author history (${String(complete)}) blocks suggested and edited reviewer promotion`,()=>{
  const s=fixture();
  if (complete === undefined) delete (s.tasks[0] as Partial<typeof s.tasks[number]>).authorHistoryComplete;
  else s.tasks[0].authorHistoryComplete=complete;
  const suggested=suggestWorkflowRecovery(s,evidence);
  assert.ok(!suggested.roles.some(r=>r.newRole==='reviewer'));
  assert.ok(suggested.roles.some(r=>r.newRole==='coordinator'),'unrelated recovery remains possible');
  const d:WorkflowDraft={roles:[{agentId:'s',expectedRole:'scout',newRole:'reviewer'}],taskOwners:[]};
  assert.throws(()=>reviewedWorkflowPlan(s,proposal(s,d),d,now),/Author history is incomplete/);
});
check('complete pending-review history permits an independent reviewer and still excludes a known author',()=>{
  const s=fixture(),d:WorkflowDraft={roles:[{agentId:'s',expectedRole:'scout',newRole:'reviewer'}],taskOwners:[]};
  assert.deepEqual(validateWorkflowDraft(s,proposal(s,d),d,now),[]);
  s.tasks[0].authorAgentIds=['b','s'];assert.throws(()=>reviewedWorkflowPlan(s,proposal(s,d),d,now),/own pending work/);
});
check('unknown history outside pending-review tasks does not prevent reviewer selection',()=>{
  const s=fixture();s.tasks[1].authorHistoryComplete=false;
  const d:WorkflowDraft={roles:[{agentId:'s',expectedRole:'scout',newRole:'reviewer'}],taskOwners:[]};
  assert.deepEqual(validateWorkflowDraft(s,proposal(s,d),d,now),[]);
});
console.log(`${passed} workflow planner checks passed; no native mutation, transport or model calls.`);
