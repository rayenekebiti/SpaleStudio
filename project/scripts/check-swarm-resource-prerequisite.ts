import assert from 'node:assert/strict';

async function main() {
  let hooksReady!: (value:{cooperative:boolean;reason?:string})=>void;
  let creates=0, requests=0, cancelCount=0;
  const reasons:string[]=[], capabilities:boolean[]=[], order:string[]=[];
  const abort=new AbortController();
  const resolution={file:'C:\\fixture\\codex.exe',args:[],resolvedFrom:'C:\\fixture\\codex.exe'};
  const api={
    cliResolve:async()=>resolution,
    swarmHooksEnsure:async()=>{
      order.push('hooks');
      if (creates===0) return new Promise<{cooperative:boolean;reason?:string}>(resolve=>{hooksReady=resolve;});
      return {cooperative:false,reason:'Fixture has no Stop adapter'};
    },
    resourceRequest:async(request:any)=>{
      requests++;order.push('request');
      assert.equal(request.profile.executable,resolution.resolvedFrom);
      assert.match(request.profile.variant, /"model":"fixture-model"/);
      return {status:'admitted',ticket:request.id,reason:''};
    },
    resourceCancel:async()=>{cancelCount++;},
    onResourceUpdate:()=>()=>{},
    terminalCreate:async(options:any)=>{
      creates++;order.push('create');
      assert.equal(options.resourceProfile.executable,resolution.resolvedFrom);
      if(creates<=6) throw new Error('RESOURCE_DEFERRED: Commit reserve changed after ticket admission');
      abort.abort();throw new DOMException('Fixture cancelled','AbortError');
    },
  };
  Object.assign(globalThis,{window:{spalestudio:api,addEventListener(){},removeEventListener(){}}});
  const Module=(await import('node:module')).default as unknown as {_load:(request:string,...rest:unknown[])=>unknown};
  const realLoad=Module._load;
  const inert:any=new Proxy(function(){},{get:(_t,k)=>k===Symbol.toPrimitive?()=>'inert':k==='then'?undefined:k==='__esModule'?true:inert,apply:()=>inert,construct:()=>inert});
  Module._load=function(request,...rest){return request==='flexlayout-react'?inert:realLoad.call(this,request,...rest);};
  const {spawnSwarmAgentWithRetry}=await import('../src/renderer/lib/swarm/launcher');
  const attempt=spawnSwarmAgentWithRetry({workspaceId:'fixture',rootPath:'D:\\fixture',scopeId:'1234567890abcd',index:0,prompt:'Fixture only',signal:abort.signal,
    config:{agentType:'codex',label:'Worker',role:'builder',model:'fixture-model',autoApprove:false,launchMode:'normal'},
    onQueued:reason=>reasons.push(reason),onHookCapability:async result=>{capabilities.push(result.cooperative);order.push('capability-durable');},
  });
  const rejected=assert.rejects(attempt,/Fixture cancelled/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests,0,'No reservation or PTY while prerequisite is unresolved');
  hooksReady({cooperative:false,reason:'Fixture has no Stop adapter'});
  await rejected;
  assert.equal(creates,7,'Six capacity deferrals did not consume the four-error spawn budget');
  assert.equal(reasons.length,6);
  assert.ok(reasons.every(reason=>reason==='Commit reserve changed after ticket admission'));
  assert.equal(requests,7);
  assert.equal(cancelCount,7,'Every unclaimed launch ticket is cancelled after create failure');
  assert.ok(capabilities.every(value=>value===false),'Unsupported remains explicit without failing launch');
  assert.deepEqual(order.slice(0,4),['hooks','capability-durable','request','create']);
  console.log('PASS: hook readiness precedes admission, unsupported capability persists, profiles forwarded, six create deferrals requeue, abort cancels reservations.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
