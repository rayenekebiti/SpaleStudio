import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

async function main() {
  const source=readFileSync(new URL('../src-tauri/src/agenthooks.rs',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('fn opencode_source()'),source.indexOf('fn uninstall_opencode()'));
  const raw=body.match(/r#"([\s\S]*?)"#/);
  assert.ok(raw,'production OpenCode plugin exists');
  const script=raw[1].replaceAll('{MARKER}','spalecontest-agent.mjs').replaceAll('{shim}','fixture-hook.mjs').replaceAll('{{','{').replaceAll('}}','}');
  const plugin=await import('data:text/javascript,'+encodeURIComponent(script));
  const calls:{kind:string;payload:any}[]=[];
  const $=(_parts:TemplateStringsArray,...args:any[])=>({quiet:()=>({nothrow:async()=>{calls.push({kind:args[0],payload:JSON.parse(args[1])});}})});
  const oldStamp=process.env.SPALE_AGENT_ID;
  let checks=0;
  const check=async(name:string,fn:()=>Promise<void>)=>{await fn();checks++;console.log('PASS '+name);};
  try {
    process.env.SPALE_AGENT_ID='fixture.signed';
    const {event}=await plugin.SpaleStudioNotify({$});
    const fire=(type:string,properties:any)=>event({event:{type,properties}});
    const idle=(sessionID='root')=>fire('session.idle',{sessionID});
    const user=(id:string,sessionID='root')=>fire('message.updated',{info:{id,role:'user',sessionID}});
    const answer=(id:string,parentID:string,extra:any={})=>fire('message.updated',{info:{id,parentID,sessionID:'root',role:'assistant',finish:'stop',time:{completed:1},...extra}});
    const stops=()=>calls.filter(x=>x.kind==='Stop');
    await check('unidentified and child sessions cannot claim a root',async()=>{
      await idle('unknown');await fire('session.created',{info:{id:'child',parentID:'root'}});
      assert.equal(calls.length,0);await fire('session.created',{info:{id:'root'}});
      assert.equal(calls[0].kind,'SessionStart');
    });
    await check('startup and repeated idle are never completed turns',async()=>{
      await idle();await idle();await idle('child');await fire('session.idle',{});
      assert.equal(calls.length,1);
    });
    await check('prompt without successful final response stays silent',async()=>{
      await user('cancelled');await idle();await idle();assert.equal(stops().length,0);
      await answer('late-cancelled','cancelled');await idle();assert.equal(stops().length,0);
    });
    await check('only the current user turn final response permits completion',async()=>{
      await user('turn-1');await user('turn-1');await answer('old-answer','old-turn');
      await idle();assert.equal(stops().length,0);
      await user('turn-2');await answer('child-answer','turn-2',{sessionID:'child'});
      await answer('final-2','turn-2');
      await fire('message.part.updated',{part:{id:'p2',type:'text',messageID:'final-2',sessionID:'root',text:'Implemented CSV export and verified tests.'}});
      await idle();await idle();assert.equal(stops().length,1);
      assert.equal(stops()[0].payload.turn_id,'turn-2');
      assert.equal(stops()[0].payload.last_assistant_message,'Implemented CSV export and verified tests.');
      assert.equal(calls.filter(c=>c.kind==='UserPromptSubmit'&&c.payload.turn_id==='turn-1').length,1);
    });
    await check('tool steps, compaction, failed and unfinished responses cannot finish a task',async()=>{
      for(const [id,extra] of [['tool',{finish:'tool-calls'}],['summary',{summary:true}],['error',{error:{name:'AbortedError'}}],['unfinished',{time:{}}]] as const){
        await user('turn-'+id);await answer('answer-'+id,'turn-'+id,extra);await idle();
      }
      assert.equal(stops().length,1);
      await user('tool-stop');
      await fire('message.part.updated',{part:{id:'tool-part',type:'tool',messageID:'tool-answer',sessionID:'root',tool:'bash',state:{status:'completed'}}});
      await answer('tool-answer','tool-stop');await idle();assert.equal(stops().length,1);
    });
    await check('error discards pending final text and later idle cannot succeed',async()=>{
      await user('errored');await answer('error-final','errored');
      await fire('session.error',{sessionID:'root'});await idle();assert.equal(stops().length,1);
      assert.equal(calls.at(-1)?.kind,'StopFailure');
    });
    await check('distinct real turn after completion has distinct bounded summary',async()=>{
      await user('turn-3');await answer('final-3','turn-3');
      await fire('message.part.updated',{part:{id:'p3',type:'text',messageID:'final-3',sessionID:'root',text:'y'.repeat(12000)}});
      await idle();assert.equal(stops().length,2);assert.equal(stops()[1].payload.turn_id,'turn-3');
      assert.equal(stops()[1].payload.last_assistant_message.length,4096);
      assert.ok(calls.every(x=>x.payload.session_id==='root'));
    });
    await check('explicit permission events preserve their own classification',async()=>{
      await fire('permission.asked',{sessionID:'root',message:'Allow the edit?'});
      assert.equal(calls.at(-1)?.kind,'Notification');
      assert.equal(calls.at(-1)?.payload.notification_type,'agent_needs_input');
      assert.equal(calls.at(-1)?.payload.message,'Allow the edit?');
    });
    await check('deleted session and unstamped terminals cannot emit completion',async()=>{
      await fire('session.deleted',{info:{id:'root'}});const n=calls.length;
      await idle();assert.equal(calls.length,n);delete process.env.SPALE_AGENT_ID;
      await fire('session.created',{info:{id:'new-root'}});await user('new-turn');await idle();assert.equal(calls.length,n);
    });
  } finally {if(oldStamp===undefined)delete process.env.SPALE_AGENT_ID;else process.env.SPALE_AGENT_ID=oldStamp;}
  console.log(`${checks} OpenCode final-turn checks passed (isolated generated production plugin).`);
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
