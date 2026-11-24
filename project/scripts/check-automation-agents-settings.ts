import assert from 'node:assert/strict';
import { automationRowRevision, executeAgentsSettings, replaceShortcut, requireProjectRecord, safeChatConfiguration, settingsPatchMatches } from '../src/renderer/lib/automation-agents-settings';
import additions from '../src/shared/automation-additions-agents-settings.json';
import type { AutomationContext } from '../src/renderer/lib/automation-extended';

async function main() {
  const local={id:1,projectId:'p',name:'Saved helper',lastCwd:'D:/project/src',systemPrompt:'Keep tests focused'};
  assert.equal(requireProjectRecord(local,'p','D:/project'),local);
  for(const row of [undefined,{...local,projectId:null},{...local,projectId:'other'},{...local,lastCwd:'D:/project-other'},{...local,lastCwd:'D:/project/../elsewhere'}])assert.throws(()=>requireProjectRecord(row,'p','D:/project'));
  assert.equal(await automationRowRevision({a:1,b:[2,3]}),await automationRowRevision({b:[2,3],a:1}));
  assert.notEqual(await automationRowRevision(local),await automationRowRevision({...local,systemPrompt:'Changed'}));
  const shortcuts=[{id:'save',keys:'Ctrl+S'},{id:'close',keys:'Ctrl+W'},{id:'nextTerminal',keys:'Ctrl+Tab'}];
  assert.equal(replaceShortcut(shortcuts,'save','Ctrl+Shift+S')[0].keys,'Ctrl+Shift+S');assert.equal(shortcuts[0].keys,'Ctrl+S');
  for(const [id,keys] of [['missing','Ctrl+S'],['nextTerminal','Ctrl+J'],['save','Ctrl+W'],['save','Meta+S'],['save','Ctrl+S; run']])assert.throws(()=>replaceShortcut(shortcuts,id,keys));
  const thread={mode:'ask',status:'idle'},input={provider:'codex',model:'model',effort:'ultra',plan:true},caps={installed:true,modes:['ask'],supportsPlan:true,models:[{id:'model',efforts:[{id:'ultra'}]}]};
  assert.deepEqual(safeChatConfiguration(thread,input,caps),input);
  for(const [t,i,c] of [[{...thread,status:'running'},input,caps],[thread,{...input,model:'invented'},caps],[thread,{...input,effort:'invented'},caps],[thread,input,{...caps,modes:['fullAccess']}],[thread,input,{...caps,supportsPlan:false}]])assert.throws(()=>safeChatConfiguration(t,i,c));
  const calls:Array<[string,...any[]]>=[];
  const run=(operation:string,input:Record<string,unknown>,answers:Record<string,any>,chat?:any)=>executeAgentsSettings({job:{operation,input,projectId:'p',rootPath:'D:/project',sessionId:'s',requestId:'r'},signal:new AbortController().signal,active:async()=>{},call:async(method,...args)=>{calls.push([method,...args]);if(method==='automationCheckPaths')return answers[method]??true;if(!(method in answers))throw Error(`Unexpected mutation ${method}`);return answers[method];},chat:async()=>chat,swarm:()=>{throw Error('Unexpected Swarm access');}} as AutomationContext);
  const profiles=await run('agent_profiles',{}, {getAgents:[local,{...local,id:2,projectId:null},{...local,id:3,lastCwd:'D:/elsewhere'}]}) as any[];
  assert.equal(profiles.length,1);assert.equal(profiles[0].name,local.name);assert.equal(profiles[0].revision,await automationRowRevision(local));
  await assert.rejects(run('agent_profile_update',{agentId:1,expectedRevision:'stale',profile:{name:'Changed'}},{getAgents:[local]}),/changed/);
  await assert.rejects(run('agent_profile_read',{agentId:2},{getAgents:[{...local,id:2,projectId:'other'}]}),/approved project/);
  const conv={id:8,agentId:1,projectId:'p',title:'Saved'};
  const page=await run('agent_conversations',{agentId:1,offset:0,limit:1},{getAgents:[local],getConversations:[conv,{...conv,id:9,projectId:null}]}) as any;
  assert.equal(page.total,1);assert.equal(page.items[0].id,8);
  await assert.rejects(run('agent_conversation_read',{agentId:1,conversationId:9,offset:0,limit:5},{getAgents:[local],getConversations:[{...conv,id:9,projectId:'other'}]}),/approved project/);
  await assert.rejects(run('agent_profile_delete',{agentId:1,expectedRevision:await automationRowRevision(local)},{getAgents:[local],getConversations:[{...conv,projectId:'other'}]}),/outside the approved project/);
  const listed=await run('provider_history_list',{provider:'codex',offset:0,limit:20},{providerHistoryList:{entries:[{id:'yes',cwd:'D:/project/src'},{id:'no',cwd:'D:/private'}],more:true,nextOffset:20}}) as any;
  assert.equal(listed.entries.length,1);assert.equal(listed.nextOffset,20);
  await assert.rejects(run('provider_history_read',{provider:'codex',id:'private'},{providerHistoryRead:{cwd:'D:/private',messages:[]}}),/outside this project/);
  await assert.rejects(run('provider_history_read',{provider:'codex',id:'linked'},{providerHistoryRead:{cwd:'D:/project/linked',messages:[{text:'private'}]},automationCheckPaths:false}),/canonical project root/);
  assert(settingsPatchMatches({notifications:{soundEnabled:true,enabled:true}},{notifications:{soundEnabled:true}}));
  assert(!settingsPatchMatches({notifications:{soundEnabled:false}},{notifications:{soundEnabled:true}}));
  assert(!settingsPatchMatches({}, {tray:{startOnStartup:true}}));
  await run('chat_list_page',{limit:20,before:'1700000000000:thread-id'},{chatThreads:{ok:true,threads:[],more:false}});
  assert.deepEqual(calls.at(-1),['chatThreads','list',{cwd:'D:/project',limit:20,before:'1700000000000:thread-id'}]);
  await assert.rejects(run('chat_send_attachments',{id:'t',text:'Review',attachmentIds:['a','a']},{},{status:'idle',draftAttachments:[{id:'a'}]}),/distinct/);
  await assert.rejects(run('resource_settings_update',{expectedRevision:'stale',settings:{autoStartQueued:true}},{resourceSnapshot:{settings:{autoStartQueued:false}}}),/changed/);
  assert(!calls.some(([method])=>/^(update|delete|clear|create|resourceConfigure)/.test(method)),'failed checks never dispatch mutations');
  const validate=(schema:any)=>{if(schema.type==='object'){assert.equal(schema.additionalProperties,false);for(const child of Object.values(schema.properties))validate(child);}if(schema.type==='string'&&!schema.enum)assert(Number.isInteger(schema.maxLength));if(schema.type==='integer')assert(Number.isSafeInteger(schema.maximum));if(schema.type==='array'){assert(Number.isInteger(schema.maxItems));validate(schema.items);}for(const child of schema.oneOf??[])validate(child);};
  for(const op of additions.operations){validate(op.inputSchema);assert.equal('confirmation' in op,op.effect==='mutate');}
  assert.equal(additions.operations.find(o=>o.name==='history_clear')?.confirmation,'always');
  assert.equal(additions.operations.find(o=>o.name==='resource_settings_update')?.confirmation,'always');
  assert(!additions.operations.some(o=>/network_set|permission|token|shell|approve/.test(o.name)));
  console.log(`PASS ${additions.operations.length} agent/chat/settings contracts; project and cascade scope, stale revisions, provider permission preservation, shortcut conflicts, pagination, and mutation refusal fixtures.`);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
