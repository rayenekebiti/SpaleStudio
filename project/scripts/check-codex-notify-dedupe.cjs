const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{spawn}=require('node:child_process'),{pathToFileURL}=require('node:url');
const source=fs.readFileSync(path.resolve(__dirname,'../src-tauri/src/agenthooks.rs'),'utf8');
const shim=source.match(/const HOOK_SCRIPT: &str = r#"([\s\S]*?)"#;/)[1].replace(/\r/g,'');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'spale-codex-dedupe-'));
const shared=path.join(root,'Spale'),captured=path.join(root,'posts.jsonl'),mock=path.join(root,'http-fixture.mjs'),program=path.join(root,'shim.mjs');
fs.mkdirSync(shared);fs.writeFileSync(path.join(shared,'notify.json'),JSON.stringify({token:'isolated-not-a-real-token'}));
fs.writeFileSync(mock,`import{EventEmitter}from'node:events';import{appendFileSync}from'node:fs';
export function request(options,done){if(options.host!=='127.0.0.1'||options.headers['x-spale-token']!=='isolated-not-a-real-token')throw Error('Unexpected destination');const req=new EventEmitter();req.destroy=()=>{};req.end=body=>{appendFileSync(${JSON.stringify(captured)},body+'\\n');queueMicrotask(()=>{const res=new EventEmitter();res.statusCode=204;res.resume=()=>queueMicrotask(()=>res.emit('end'));done(res);});};return req;}`);
assert(shim.includes("import { request } from 'node:http';"));
fs.writeFileSync(program,shim.replace("import { request } from 'node:http';",`import { request } from ${JSON.stringify(pathToFileURL(mock).href)};`));
const stamp='fixture.'+'a'.repeat(64);
const payload=turn=>JSON.stringify({type:'agent-turn-complete','thread-id':'fixture-thread','turn-id':turn,'last-assistant-message':'Finished fixture task.'});
function run(body,identity=stamp){return new Promise((resolve,reject)=>{const child=spawn(process.execPath,[program,'--agent','codex','--event','Stop',body],{windowsHide:true,stdio:['ignore','ignore','pipe'],env:{...process.env,APPDATA:root,CODEX_HOME:root,SPALE_AGENT_ID:identity}});let error='';child.stderr.on('data',chunk=>{error+=chunk});const timer=setTimeout(()=>{child.kill();reject(Error('Fixture process timed out'));},8000);child.on('error',e=>{clearTimeout(timer);reject(e)});child.on('exit',code=>{clearTimeout(timer);code===0?resolve():reject(Error('Fixture exit '+code+': '+error))});});}
const posts=()=>fs.existsSync(captured)?fs.readFileSync(captured,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
(async()=>{
  await Promise.all(Array.from({length:8},()=>run(payload('turn-one'))));
  assert.equal(posts().length,1);console.log('PASS concurrent processes emit exactly one completion for the same terminal/thread/turn');
  await run(payload('turn-one'));assert.equal(posts().length,1);console.log('PASS later replay of the same completed turn remains silent');
  await run(payload('turn-two'));await run(payload('turn-one'),'other.'+'b'.repeat(64));
  assert.equal(posts().length,3);console.log('PASS a distinct turn and a new terminal generation each emit their own completion');
  await run('{}');await run(JSON.stringify({type:'agent-turn-started','thread-id':'fixture-thread','turn-id':'turn-three'}));
  assert.equal(posts().length,3);console.log('PASS malformed and non-final events cannot emit completion');
  assert.equal(posts()[0].turn_id,'turn-one');assert.equal(posts()[0].last_assistant_message,'Finished fixture task.');
  console.log('PASS real completion retains turn identity and assistant result');
  console.log('5 isolated-process dedupe checks passed; no network, real hooks or app processes used. Artifacts: '+root);
})().catch(error=>{console.error(error);process.exitCode=1;});
