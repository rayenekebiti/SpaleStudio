import assert from 'node:assert/strict';
import { dashboardModel, terminalAgentState, type DashboardInput, type DashSession } from '../src/renderer/components/dashboard/dashboard-model';
const now=1700000000000;let checks=0;
const check=(name:string,fn:()=>void)=>{fn();checks++;console.log('PASS '+name)};
const input=(launchState:DashSession['launchState']):DashboardInput=>({now,currentWorkspaceId:'saved',workspaces:[],sessions:[{id:'pending',name:'Nell',type:'agent',cliId:'claude',launchState}],sessionStatus:{pending:'streaming'},spaceLive:{pending:{text:'Old successful work',at:now}},asks:{pending:'Old permission request'},activeSessionId:'pending',swarms:[]});
for(const [launchState,word] of [['queued','Queued'],['starting','Starting'],['failed','Could not open']] as const){
 check(launchState+' outranks old activity, agent status and permission state',()=>{assert.equal(terminalAgentState('streaming',{lastOutputAt:now,now,asking:true,launchState}),launchState);assert.equal(terminalAgentState('error',{launchState}),launchState)});
 check('Dashboard renders '+word+' for the same exact terminal without stale activity',()=>{const model=dashboardModel(input(launchState));const row=model.sections.flatMap(s=>s.space)[0];assert(row);assert.equal(row.sessionId,'pending');assert.equal(row.label,'Nell');assert.equal(row.state,launchState);assert.equal(row.stateWord,word);assert.equal(row.line,undefined);assert.equal(row.lineKind,'none');assert.equal(row.since,undefined);assert.notEqual(row.state,'running')});
}
check('verified native start clears transient status and restores actual activity inference',()=>{const data=input(undefined);data.asks={};const row=dashboardModel(data).sections.flatMap(s=>s.space)[0];assert.equal(row.state,'running');assert.equal(row.stateWord,'Running');assert.equal(row.line,'Old successful work')});
check('ordinary live permission waiting retains its existing meaning',()=>{const row=dashboardModel(input(undefined)).sections.flatMap(s=>s.space)[0];assert.equal(row.state,'waiting');assert.equal(row.stateWord,'Waiting');assert.equal(row.lineKind,'ask')});
check('a removed session cannot leave a queued or failed dashboard tile behind',()=>{const data=input('failed');data.sessions=[];assert.equal(dashboardModel(data).sections.flatMap(s=>s.space).length,0)});
console.log(checks+' Dashboard native-start state checks passed.');
