const assert=require('node:assert/strict'),vm=require('node:vm'),path=require('node:path'),esbuild=require('esbuild');
(async()=>{
 const root=path.resolve(__dirname,'..');
 const built=await esbuild.build({stdin:{contents:"export * from './src/renderer/lib/swarm/permission-policy';export * from './src/renderer/lib/swarm/guardrails';",loader:'ts',resolveDir:root},bundle:true,write:false,platform:'node',format:'cjs'});
 const output={exports:{}},values=new Map();const context={module:output,exports:output.exports,window:{spalestudio:{}},console,setTimeout,clearTimeout,localStorage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)}};
 vm.runInNewContext(built.outputFiles[0].text,context);const p=output.exports;let n=0;const check=(name,fn)=>{fn();console.log('PASS '+name);n++};
 const snapshot=(values,requests=[])=>({revision:1,values,requests});

 check('automatic delivery is off before native permissions load',()=>{assert.equal(p.automaticSwarmDeliveryAllowed('mail'),false);assert.equal(p.automaticSwarmProgressAllowed(),false)});
 for (const mode of ['messages-and-tasks','tasks-only','manual','unknown',undefined]) {
   p.acceptPermissionSnapshot(snapshot({'swarm.delivery':mode}));
   check('delivery policy '+String(mode),()=>{
     assert.equal(p.automaticSwarmDeliveryAllowed('mail'),mode==='messages-and-tasks');
     for(const kind of ['task','review'])assert.equal(p.automaticSwarmDeliveryAllowed(kind),mode==='messages-and-tasks'||mode==='tasks-only');
     assert.equal(p.automaticSwarmProgressAllowed(),false);
   });
 }
 p.acceptPermissionSnapshot(snapshot({'swarm.progressNudges':'true'}));
 check('only explicit native approval enables progress reminders',()=>assert.equal(p.automaticSwarmProgressAllowed(),true));
 p.acceptPermissionSnapshot(snapshot({'swarm.progressNudges':'false'}));
 check('revocation takes effect immediately',()=>assert.equal(p.automaticSwarmProgressAllowed(),false));

 p.acceptPermissionSnapshot(snapshot({'cli.mode':'ask','swarm.budget':'120','swarm.stuckStop':'false','swarm.recovery':'true'}));
 check('global Ask revokes automatic mode for every provider',()=>{for(const agentType of ['claude','codex','gemini','opencode','custom']){const a=p.effectiveSwarmMode({agentType,autoApprove:true,launchMode:'normal'});assert.equal(a.autoApprove,false);assert.equal(a.launchMode,'normal')}});
 check('approved budget changes reach the actual guardrail reader',()=>assert.equal(p.getBudgetMinutes(),120));
 check('approved recovery and stop settings reach the actual guardrail readers',()=>{assert.equal(p.isStuckAutoStopEnabled(),false);assert.equal(p.isRespawnOnMailEnabled(),true)});
 check('policy and folder-trust prompts always require an Operator decision',()=>{for(const q of ['Do you trust the files in this folder?','Enable bypass permissions mode?','Allow full access?','Change sandbox settings?'])assert.equal(p.isPermissionPolicyPrompt(q),true);assert.equal(p.isPermissionPolicyPrompt('Allow this command?'),false)});
 p.acceptPermissionSnapshot(snapshot({'cli.mode':'skip'},[{id:'r',from:'a',status:'pending'}]));
 check('Skip leaves policy-change requests pending',()=>assert.equal(p.hasOperatorPermissionPending('a'),true));
 check('another agent is not held by this pending request',()=>assert.equal(p.hasOperatorPermissionPending('b'),false));
 check('tool summaries never echo code or unknown tool text',()=>assert.ok(!JSON.stringify(p.toolPermissionSummary('SECRET_CODE()')).includes('SECRET_CODE')));
 p.acceptPermissionSnapshot({revision:2,values:{'cli.mode':'plan'},requests:[]});
 p.acceptPermissionSnapshot({revision:1,values:{'cli.mode':'skip'},requests:[]});
 check('a stale snapshot cannot re-enable Skip',()=>assert.equal(p.effectiveSwarmMode({autoApprove:true}).launchMode,'plan'));
 p.acceptPermissionSnapshot({revision:3,values:{},requests:[{id:'external-one',kind:'external',from:'a',status:'pending',createdAt:1}]});
 check('outside connection requests do not pause the recipient agent',()=>assert.equal(p.hasOperatorPermissionPending('a'),false));
 p.showPermissionRequests(false);
 p.acceptPermissionSnapshot({revision:3,values:{},requests:[{id:'external-one',kind:'external',from:'a',status:'approved',createdAt:1}]});
 p.acceptPermissionSnapshot({revision:3,values:{},requests:[{id:'external-one',kind:'external',from:'a',status:'pending',createdAt:2}]});
 check('a new one-message request reopens the popup after review-later',()=>assert.equal(p.permissionView().show,true));

 p.acceptPermissionSnapshot({revision:4,values:{'swarm.delivery':'messages-and-tasks','swarm.progressNudges':'true'},requests:[]});
 context.window.spalestudio.swarmPermissionsGet=async()=>{throw Error('unavailable')};
 await assert.rejects(p.loadSwarmPermissions());
 check('permission load errors block both automatic delivery and reminders',()=>{assert.equal(p.automaticSwarmDeliveryAllowed('mail'),false);assert.equal(p.automaticSwarmDeliveryAllowed('task'),false);assert.equal(p.automaticSwarmProgressAllowed(),false)});
 context.window.spalestudio.swarmPermissionsGet=async()=>({revision:5,values:{'swarm.delivery':'tasks-only','swarm.progressNudges':'false'},requests:[]});
 await p.loadSwarmPermissions({background:true});
 check('background refresh preserves errors and cannot reopen automatic delivery',()=>{assert.notEqual(p.permissionView().error,'');assert.equal(p.automaticSwarmDeliveryAllowed('task'),false)});
 await p.loadSwarmPermissions();
 check('a successful permission refresh applies the latest policy',()=>{assert.equal(p.automaticSwarmDeliveryAllowed('mail'),false);assert.equal(p.automaticSwarmDeliveryAllowed('task'),true);assert.equal(p.automaticSwarmProgressAllowed(),false)});
 console.log(n+' permission policy checks passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
