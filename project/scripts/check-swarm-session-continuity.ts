import assert from 'node:assert/strict';
import { prepareSwarmHistory, resolveSwarmHistory, swarmHistoryOwner } from '../src/renderer/lib/swarm/session-continuity';
import { coldSwarm } from '../src/renderer/lib/swarm/history';
import type { SwarmRecord, SwarmAgent } from '../src/renderer/lib/swarm/types';
import type { TerminalContinuation } from '../src/shared/types';

let checks=0;
async function check(name: string, run: () => void | Promise<void>) { await run(); checks++; console.log('PASS '+name); }
const swarm={projectId:'p',workspaceId:'w',createdAt:10,name:'Saved',rootPath:'D:/fixture',goal:'goal',goals:[],tasks:[],messages:[],agents:[]} as unknown as SwarmRecord;
const agent={id:'a',workspaceId:'w',label:'Milo',role:'builder',agentType:'claude',historyKey:'original-key',archiveId:'first-archive',status:'idle',sessionSuspended:{status:'idle',at:20}} as SwarmAgent;
agent.historyOwner=swarmHistoryOwner(swarm,agent);
const history=(patch: Partial<TerminalContinuation>={}):TerminalContinuation=>({historyKey:'original-key',archiveIds:['first-archive','latest-archive'],latestArchiveId:'latest-archive',provider:'claude',nativeSessionId:'exact-provider-id',resumeStatus:'verified',cwd:'D:/fixture',...patch});
const input={historyKey:'original-key',archiveId:'first-archive',provider:'claude',canResume:true,knownNativeSessionId:'possibly-stale-record-id'};
async function main() {
  await check('same saved agent retains its durable key',async()=>{
    const value=await prepareSwarmHistory(swarm,agent,true,async()=>{throw new Error('no rebind expected')},()=> 'new-key');
    assert.equal(value.historyKey,'original-key');assert.equal(value.historyOwner,agent.historyOwner);
  });
  await check('copied swarm forks from newest archive without sharing its mutable head',async()=>{
    const value=await prepareSwarmHistory({...swarm,createdAt:11},agent,true,async(key,archive)=>{assert.equal(key,'original-key');assert.equal(archive,'first-archive');return history();},()=> 'fork-key');
    assert.equal(value.historyKey,'fork-key');assert.equal(value.archiveId,'latest-archive');assert.notEqual(value.historyOwner,agent.historyOwner);
  });
  await check('changed agent identity forks even in the same workspace instance',async()=>{
    const value=await prepareSwarmHistory(swarm,{...agent,id:'b'},true,async()=>history(),()=> 'other-agent-key');
    assert.equal(value.historyKey,'other-agent-key');assert.equal(value.archiveId,'latest-archive');
  });
  await check('explicit fresh run begins a separate logical session',async()=>{
    const value=await prepareSwarmHistory(swarm,agent,false,async()=>{throw new Error('fresh must not read old head')},()=> 'fresh-key');
    assert.equal(value.historyKey,'fresh-key');assert.equal(value.archiveId,undefined);
  });
  await check('legacy exact archive is retained when assigning first durable key',async()=>{
    const value=await prepareSwarmHistory(swarm,{...agent,historyKey:undefined,historyOwner:undefined},true,async()=>{throw new Error('no old key')},()=> 'legacy-key');
    assert.equal(value.historyKey,'legacy-key');assert.equal(value.archiveId,'first-archive');
  });
  await check('native verified identity wins over stale saved provider ID',async()=>{
    const value=await resolveSwarmHistory(input,async()=>history());
    assert.equal(value.nativeId,'exact-provider-id');assert.deepEqual(value.history.archiveIds,['first-archive','latest-archive']);
  });
  for(const status of ['missing','ambiguous','unsupported'] as const) await check(status+' history refuses any guessed provider resume',async()=>{
    await assert.rejects(resolveSwarmHistory(input,async()=>history({resumeStatus:status,nativeSessionId:undefined})),/could not be resumed/);
  });
  await check('unsupported local validator may use an exact native-catalog ID for a supported CLI',async()=>{
    const value=await resolveSwarmHistory({...input,provider:'kimi'},async()=>history({provider:'kimi',resumeStatus:'unsupported',nativeSessionId:'exact-hook-kimi'}));
    assert.equal(value.nativeId,'exact-hook-kimi');
  });
  await check('provider mismatch cannot substitute another conversation',async()=>{
    await assert.rejects(resolveSwarmHistory(input,async()=>history({provider:'codex'})),/different agent provider/);
  });
  await check('verified but unsupported CLI resume does not start a shell fallback',async()=>{
    await assert.rejects(resolveSwarmHistory({...input,canResume:false},async()=>history()),/could not be resumed/);
  });
  await check('proved unpersisted conversation may start fresh with all terminal archives',async()=>{
    const value=await resolveSwarmHistory(input,async()=>history({resumeStatus:'unpersisted',nativeSessionId:undefined}));
    assert.equal(value.nativeId,undefined);assert.equal(value.history.latestArchiveId,'latest-archive');assert.equal(value.history.archiveIds.length,2);
  });
  await check('brand-new empty lineage starts normally',async()=>{
    const value=await resolveSwarmHistory({...input,knownNativeSessionId:undefined},async()=>history({latestArchiveId:null,archiveIds:[],provider:undefined,nativeSessionId:undefined,resumeStatus:undefined}));
    assert.equal(value.nativeId,undefined);assert.deepEqual(value.history.archiveIds,[]);
  });
  await check('known older conversation without archive evidence is preserved and refused',async()=>{
    await assert.rejects(resolveSwarmHistory(input,async()=>history({latestArchiveId:null,archiveIds:[]})),/no verified terminal history/);
  });
  await check('each retry resolves the current head including intervening failed output',async()=>{
    let calls=0;
    const resolve=async()=>{calls++;return calls===1?history():history({archiveIds:['first-archive','latest-archive','failed-attempt'],latestArchiveId:'failed-attempt'});};
    await resolveSwarmHistory(input,resolve);const next=await resolveSwarmHistory(input,resolve);
    assert.equal(calls,2);assert.equal(next.history.latestArchiveId,'failed-attempt');assert.equal(next.history.archiveIds.length,3);
  });
  await check('cold saved swarm index retains key ownership and suspension state',()=>{
    const cold=coldSwarm({...swarm,agents:[agent]});
    assert.equal(cold.agents[0].historyKey,'original-key');assert.equal(cold.agents[0].historyOwner,agent.historyOwner);assert.deepEqual(cold.agents[0].sessionSuspended,agent.sessionSuspended);
  });
  console.log(`Saved swarm continuation: ${checks} checks passed; provider calls were mocked.`);
}
void main().catch(error=>{console.error(error);process.exitCode=1});
