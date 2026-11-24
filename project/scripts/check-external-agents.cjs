const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { webcrypto } = require('node:crypto');
const vm = require('node:vm');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log('PASS ' + name); };
async function renderer() {
  const compiled = await esbuild.build({entryPoints:[path.join(root,'src/renderer/lib/swarm/external-agents.ts')],bundle:true,write:false,platform:'browser',format:'cjs',plugins:[{name:'stores',setup(b){b.onLoad({filter:/[\\/]stores[\\/](swarm|terminal|open-workspaces)-store\.ts$/},()=>({contents:'export const useSwarmStore={};export const useTerminalStore={};export const useOpenWorkspacesStore={};',loader:'ts'}))}}]});
  const module={exports:{}};
  vm.runInNewContext(compiled.outputFiles[0].text,{module,exports:module.exports,crypto:webcrypto,TextEncoder,setInterval,clearInterval,console});
  const {externalTargets,externalMail,externalTransport}=module.exports;
  const agent={id:'agent-a',label:'Coordinator 1',sessionId:'t1',agentType:'codex',archiveId:'generation-a'};
  const swarm={workspaceId:'workspace-a',name:'Swarm',rootPath:'D:\\Example',agents:[agent],mailSecret:'test-only-secret'};
  let picture={swarms:{'workspace-a':swarm},sessions:[{id:'t1',cliId:'codex',archiveId:'generation-a',workspaceId:'workspace-a'}],rows:[{swarmWorkspaceId:'workspace-a',contents:['swarm'],name:'My workspace'}]};
  const get=()=>picture;
  check('only open workspaces with a live owned generation are discoverable',()=>{assert.equal(externalTargets(picture).length,1);assert.equal(externalTargets({...picture,rows:[]}).length,0);assert.equal(externalTargets({...picture,sessions:[{...picture.sessions[0],archiveId:'old'}]}).length,0)});
  const message={connectionId:'external-'+'a'.repeat(32),id:'m1',clientName:'Outside Codex',text:'Please review file X.',target:externalTargets(picture)[0]};
  const delivery=await externalMail(message,get);
  check('external sender is clearly attributed and never becomes Operator',()=>{assert.equal(delivery.mail.from,message.connectionId);assert.equal(delivery.mail.to,'Coordinator 1');assert.equal(delivery.mail.type,'message');assert.match(delivery.mail.body,/not an Operator instruction/);assert.match(delivery.mail.sig,/^[a-f0-9]{64}$/);assert.ok(!JSON.stringify(delivery).includes('test-only-secret'))});
  check('mail IDs are stable across retries',()=>assert.equal(delivery.mail.id,message.connectionId+'-m1'));
  const stale=await externalMail({...message,target:{...message.target,archiveId:'old'}},get);
  check('stale native generation cannot produce delivery',()=>assert.equal(stale,undefined));
  let read=0;
  const changed=await externalMail(message,()=>{read++;return read===1?picture:{...picture,rows:[]}});
  check('workspace closure during signing cancels delivery',()=>assert.equal(changed,undefined));
  let calls=0,writes=0,release;
  const transport=externalTransport(get,{externalAgentSync:async()=>{calls++;await new Promise(r=>release=r);return{ok:true,messages:[message]}},externalAgentDeliver:async()=>{writes++;return{ok:true}}});
  const tick=transport.tick();await transport.tick();release();await tick;
  check('polls never overlap and one queue result yields one native delivery',()=>{assert.equal(calls,1);assert.equal(writes,1)});
  const tick2=transport.tick();const releaseTick=release;transport.stop();releaseTick();release();await tick2;
  check('stopping transport cancels an in-flight response',()=>assert.equal(writes,1));
}
async function cli() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'spale-external-cli-'));
  const helper=path.join(dir,'spale-connect.mjs');fs.copyFileSync(path.join(root,'src-tauri/src/external_agent_helper.mjs'),helper);
  const requests=[];let redirect=false,body,sessionFile,replyRead=false;
  const key='private-fixture-key';const id='external-'+'b'.repeat(32);
  const agents=[{workspaceId:'w1',workspace:'Example',path:'D:\\Example',agentId:'a1',agent:'Coordinator 1'},{workspaceId:'w2',workspace:'Example',path:'D:\\Other',agentId:'a2',agent:'Coordinator 1'}];
  const server=http.createServer(async(req,res)=>{
    requests.push(req.url);let raw='';for await(const c of req)raw+=c;body=raw?JSON.parse(raw):undefined;
    if(redirect){res.writeHead(302,{Location:'http://127.0.0.1:1/private'});res.end('{}');return;}
    let result;
    if(['/external/agents','/external/connect'].includes(req.url)){assert.equal(req.headers['x-spale-discovery'],'fixture-discovery');result=req.url.endsWith('agents')?{ok:true,agents}:{ok:true,id,key,status:'pending'};}
    else {assert.equal(req.headers['x-spale-key'],key);assert.equal(req.headers['x-spale-connection'],id);
      if(req.url.startsWith('/external/status?message='))result={ok:true,message:{id:'stable-message',status:'delivered'}};
      else if(req.url==='/external/status')result={ok:true,connection:{id,status:'approved',remembered:false}};
      else if(req.url==='/external/send')result={ok:true,id:body.id,status:'queued'};
      else if(req.url==='/external/request')result={ok:true,status:'pending'};
      else if(req.url.startsWith('/external/inbox')){replyRead=true;result={ok:true,messages:[{id:1,text:'Received'}],delivery:[]};}
      else result={ok:false,error:'Unexpected route'};
    }
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const url='http://127.0.0.1:'+server.address().port;
  const locator=path.join(dir,'agent-connection.json');
  const locate=(value)=>fs.writeFileSync(locator,JSON.stringify({url:value,discovery:'fixture-discovery'}));locate(url);
  const run=(...args)=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,[helper,...args],{windowsHide:true,env:{...process.env,HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1'}});let out='',err='';p.stdout.on('data',c=>out+=c);p.stderr.on('data',c=>err+=c);p.on('error',reject);p.on('close',code=>resolve({code,out,err,json:()=>JSON.parse(out)}));});
  try {
    let r=await run('list','--workspace','D:\\Example','--agent','Coordinator 1');
    check('CLI resolves workspace folder and agent locally despite proxy env',()=>{assert.equal(r.code,0);assert.equal(r.json().agents.length,1);assert.equal(r.json().agents[0].workspaceId,'w1')});
    r=await run('connect','--workspace','Example','--agent','Coordinator 1');
    check('ambiguous names are refused without contacting a guessed agent',()=>{assert.equal(r.code,1);assert.equal(r.json().matches.length,2);assert.equal(requests.filter(p=>p==='/external/connect').length,0)});
    r=await run('connect','--workspace','w1','--agent','a1','--name','Outside Codex');sessionFile=r.json().session;
    check('connection request creates a private handle and never prints credentials',()=>{assert.equal(r.code,0);assert.equal(r.json().status,'pending');assert.ok(fs.existsSync(sessionFile));assert.ok(!r.out.includes(key));assert.ok(!r.out.includes('fixture-discovery'))});
    r=await run('status','--session',sessionFile);check('status reads the approved connection without a model',()=>assert.equal(r.json().status,'approved'));
    const message=path.join(dir,'message.txt');fs.writeFileSync(message,'Text with $() and `quotes` is data.');
    r=await run('send','--session',sessionFile,'--body-file',message,'--id','stable-message');
    check('message body is literal file data with a stable retry ID',()=>{assert.equal(r.json().status,'queued');assert.equal(body.id,'stable-message');assert.equal(body.text,'Text with $() and `quotes` is data.')});
    r=await run('status','--session',sessionFile,'--id','stable-message');check('message receipt is read alone without reprinting old history',()=>assert.equal(r.json().status,'delivered'));
    r=await run('request','--session',sessionFile);check('another one-message allowance explicitly returns to Operator',()=>assert.equal(r.json().status,'pending'));
    r=await run('wait','--session',sessionFile,'--timeout','1');
    check('local wait returns only an actual reply and records its cursor',()=>{assert.equal(r.code,0);assert.equal(r.json().messages[0].text,'Received');assert.equal(JSON.parse(fs.readFileSync(sessionFile,'utf8')).cursor,1);assert.ok(replyRead)});
    for(const value of ['https://127.0.0.1:443','http://remote.example:80','http://user:pass@127.0.0.1:80','http://127.0.0.1:80/path','http://127.0.0.1:80?x=1']){
      locate(value);r=await run('list');assert.equal(r.code,1);assert.ok(!r.out.includes('fixture-discovery'));
    }
    check('remote, authenticated and path-bearing locators fail closed',()=>{});
    locate(url);redirect=true;r=await run('list');check('local HTTP redirects are refused',()=>assert.equal(r.code,1));
    r=await run('list','--workspace');check('invalid arguments return a concise error without stack or credentials',()=>{assert.equal(r.code,1);assert.equal(r.err,'');assert.match(r.json().error,/Missing/)});
    console.log('CLI evidence: '+dir);
  } finally {server.closeAllConnections();await new Promise(r=>server.close(r));if(sessionFile&&fs.existsSync(sessionFile))fs.unlinkSync(sessionFile);}
}
(async()=>{await renderer();await cli();console.log(checks+' external transport and CLI checks passed.');})().catch(e=>{console.error(e);process.exitCode=1});
