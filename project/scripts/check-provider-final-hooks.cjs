#!/usr/bin/env node
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {EventEmitter}=require('node:events');
const root=path.resolve(__dirname,'..');
const hooks=fs.readFileSync(path.join(root,'src-tauri/src/hooks.rs'),'utf8');
const script=hooks.match(/const RELAY_SCRIPT: &str = r#"([\s\S]*?)"#;/)[1].replace(/\r/g,'');
const stamp='fixture.'+'a'.repeat(64);
let checks=0;
function check(name,fn){fn();checks++;console.log('PASS '+name);}
function harness(agent,event,identity=stamp){
  const stdin=new EventEmitter();stdin.setEncoding=()=>{};
  const posts=[],timers=[];let reads=0;
  const exited=Symbol('exit');
  const run=fn=>{try{fn();}catch(e){if(e!==exited)throw e;}};
  const context={Buffer,process:{env:{SPALE_AGENT_ID:identity,APPDATA:'C:/fixture'},platform:'win32',
    argv:['node','relay.mjs',...(agent?['--agent',agent,'--event',event]:[])],stdin,cwd:()=> 'C:/workspace',exit:()=>{throw exited;}},
    readFileSync:()=>{reads++;return '{"token":"test-token"}';},join:path.win32.join,homedir:()=> 'C:/fixture',
    setTimeout:(fn,ms)=>{timers.push({fn,ms});},request:opts=>{
      assert.equal(opts.host,'127.0.0.1');assert.equal(opts.headers['x-spale-agent'],identity);
      const req=new EventEmitter();req.end=body=>posts.push(JSON.parse(body));req.destroy=()=>{};return req;
    }};
  vm.createContext(context);run(()=>new vm.Script(script.replace(/^import .*;\n/gm,'')).runInContext(context));
  return {posts,get reads(){return reads;},feed:value=>run(()=>stdin.emit('data',typeof value==='string'?value:JSON.stringify(value))),
    end:()=>run(()=>stdin.emit('end')),timers:()=>timers.forEach(({fn})=>run(fn))};
}
const send=(agent,event,value)=>{const h=harness(agent,event);h.feed(value);h.end();return h;};
check('empty, invalid, arrays, oversized UTF8 and missing session never become completion',()=>{
  for(const value of ['',{},'{','[]',JSON.stringify({session_id:'s',x:'猫'.repeat(24000)})]){
    const h=send('droid','stop',value);h.timers();h.end();assert.equal(h.posts.length,0);assert.equal(h.reads,0);
  }
});
check('timer with an open stdin never fabricates or dispatches a completion',()=>{
  const h=harness('droid','stop');h.timers();assert.equal(h.posts.length,0);assert.equal(h.reads,0);
  const partial=harness('droid','stop');partial.feed('{"session_id":"s"');partial.timers();assert.equal(partial.posts.length,0);
});
check('unknown event and raw event override cannot manufacture Stop',()=>{
  for(const event of ['heartbeat','agent-thought','toString','__proto__',undefined]){
    const h=send('cursor',event,{session_id:'s',hook_event_name:'Stop',status:'completed'});assert.equal(h.posts.length,0);
  }
});
check('Cursor response and final Stop share canonical turn identity but stay distinct events',()=>{
  const fields={conversation_id:'cursor-session',generation_id:'turn-2',agent:'spoof',cli:'spoof',text:'Implemented the export button.'};
  const response=send('cursor','agent-response',{...fields,hook_event_name:'afterAgentResponse'}).posts[0];
  assert.equal(response.hook_event_name,'AgentResponse');assert.equal(response.last_assistant_message,fields.text);
  assert.equal(response.cli,'cursor');assert.equal(response.agent,'cursor');assert.equal(response.session_id,fields.conversation_id);
  const final=send('cursor','stop',{...fields,hook_event_name:'stop',status:'completed'}).posts[0];
  assert.equal(final.hook_event_name,'Stop');assert.equal(final.turn_id,response.turn_id);assert.equal(final.turn_id,'turn-2');
  assert.equal(final.last_assistant_message,undefined,'response text is not guessed from arbitrary stop fields');
});
check('Cursor aborted, failed and ambiguous exits do not report success',()=>{
  for(const [status,kind] of [['aborted','Interrupt'],['error','StopFailure'],['unknown',null],[undefined,null]]){
    const h=send('cursor','stop',{conversation_id:'s',generation_id:'t',status});
    assert.equal(h.posts[0]?.hook_event_name,kind??undefined);
  }
});
check('Claude final summary, parent, stop flags and file tool payload survive with canonical provider',()=>{
  const raw={hook_event_name:'Stop',session_id:'c',last_assistant_message:'Fixed the build.',parent_session_id:'parent',
    stop_hook_active:true,status:'aborted',is_interrupt:true,cli:'spoof',agent:'spoof'};
  const p=send(null,null,raw).posts[0];assert.equal(p.cli,'claude');assert.equal(p.last_assistant_message,raw.last_assistant_message);
  assert.equal(p.parent_session_id,'parent');assert.equal(p.stop_hook_active,true);assert.equal(p.is_interrupt,true);assert.equal(p.status,'aborted');
  const tool={...raw,hook_event_name:'PostToolUse',tool_name:'Read',tool_input:{file_path:'C:/workspace/a.ts'}};
  assert.deepEqual(send(null,null,tool).posts[0].tool_input,tool.tool_input);
});
check('Copilot camel-case session and prompt hook identify the real witnessed turn',()=>{
  const p=send('copilot','user-prompt-submit',{sessionId:'copilot-session',prompt:'Fix tests.'}).posts[0];
  assert.equal(p.hook_event_name,'UserPromptSubmit');assert.equal(p.session_id,'copilot-session');assert.equal(p.prompt,'Fix tests.');
  const stop=send('copilot','stop',{sessionId:'copilot-session',stopReason:'end_turn'}).posts[0];
  assert.equal(stop.hook_event_name,'Stop');assert.equal(stop.session_id,p.session_id);assert.equal(stop.cli,'copilot');assert.equal(stop.stop_reason,'end_turn');
  for(const stopReason of ['aborted','error','cancelled','unknown'])assert.equal(send('copilot','stop',{sessionId:'copilot-session',stopReason}).posts.length,0);
});
check('valid Stop posts once even if EOF is repeated and deadline follows',()=>{
  const h=send('droid','stop',{session_id:'real',last_assistant_message:'Added validation.'});
  h.end();h.timers();h.end();assert.equal(h.posts.length,1);
});
check('summary is bounded and keeps actual text, never generic fake completion',()=>{
  const h=send('droid','stop',{session_id:'real',last_assistant_message:'x'.repeat(10000)});
  assert.equal(h.posts[0].last_assistant_message.length,8192);
});
check('ordinary terminal has no hook I/O',()=>{
  const h=harness('droid','stop','');h.feed({session_id:'s'});h.end();h.timers();assert.equal(h.posts.length,0);assert.equal(h.reads,0);
});
console.log(`\n${checks} provider final-hook checks passed (isolated production JavaScript).`);
