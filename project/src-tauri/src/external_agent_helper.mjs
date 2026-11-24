#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
const directory=path.dirname(fileURLToPath(import.meta.url));
const argv=process.argv.slice(2), verb=argv.shift() || 'help', options={};

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value),{encoding:'utf8',mode:0o600});
const print=value=>process.stdout.write(JSON.stringify(value)+'\n');
function endpoint(raw){
  const url=new URL(raw);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.pathname!=='/'||url.search||url.hash) throw Error('Invalid local Studio connection.');
  return url;
}
function request(connection,route,body,discovery=false){
  const base=endpoint(connection.url),payload=body===undefined?undefined:JSON.stringify(body);
  return new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:base.port,path:route,method:payload?'POST':'GET',agent:false,
      headers:{'content-type':'application/json',...(discovery?{'x-spale-discovery':connection.discovery}:{'x-spale-connection':connection.id,'x-spale-key':connection.key}),
        ...(payload?{'content-length':Buffer.byteLength(payload)}:{})}},res=>{
      let raw='';res.setEncoding('utf8');
      res.on('data',chunk=>{raw+=chunk;if(raw.length>256*1024){req.destroy();reject(Error('Invalid Studio response.'));}});
      res.on('end',()=>{try{const value=JSON.parse(raw);if(res.statusCode!==200||!value.ok)throw Error(value.error||'Studio refused the request.');resolve(value);}catch(error){reject(error);}});
    });
    req.setTimeout(5000,()=>req.destroy(Error('Studio is not responding.')));
    req.on('error',()=>reject(Error('Local Studio connection ended or is unavailable.')));
    req.end(payload);
  });
}
const locator=()=>read(path.join(directory,'agent-connection.json'));
const session=()=>{if(!options.session)throw Error('Provide --session <connection-file>.');return read(options.session);};
const norm=s=>String(s).replaceAll('\\','/').replace(/\/+$/,'').toLowerCase();
const select=(rows)=>{
  let chosen=rows;
  if(options.workspace)chosen=chosen.filter(a=>[a.workspaceId,a.workspace,a.path].some(v=>norm(v)===norm(options.workspace)));
  if(options.agent)chosen=chosen.filter(a=>[a.agentId,a.agent].some(v=>norm(v)===norm(options.agent)));
  return chosen;
};
async function main(){
for(let i=0;i<argv.length;i++){
  if(!argv[i].startsWith('--')) throw Error('Use named options; run help.');
  const key=argv[i].slice(2),value=argv[i+1];
  if(!value || value.startsWith('--')) throw Error('Missing --'+key+' value.');
  options[key]=value;i++;
}
  if(verb==='help'){
    console.log('Local SpaleStudio messages (no model calls)\nlist [--workspace <name|id|folder>] [--agent <name|id>]\nconnect --workspace <name|id|folder> --agent <name|id> --name <your-label>\nstatus --session <file> [--id <message-id>]\nrequest --session <file> (ask again after a one-message allowance)\nsend --session <file> --body-file <UTF-8-file> [--id <retry-id>]\ninbox --session <file>\nwait --session <file> [--timeout <seconds>]\nConnections require Operator approval in Swarm permissions and end with the chosen agent session.');
    return;
  }
  if(verb==='list'||verb==='connect'){
    const host=locator(),result=await request(host,'/external/agents',undefined,true);
    const selected=select(result.agents);
    if(verb==='list'){print({agents:selected});return;}
    if(!options.workspace||!options.agent)throw Error('Specify both --workspace and --agent. Use list to find exact IDs.');
    if(selected.length!==1){print({error:selected.length?'Ambiguous match; use exact workspace and agent IDs.':'No active agent matches.',matches:selected});process.exitCode=1;return;}
    const target=selected[0],grant=await request(host,'/external/connect',{workspaceId:target.workspaceId,agentId:target.agentId,name:options.name||'External terminal'},true);
    const file=path.join(os.tmpdir(),'spale-'+grant.id+'.json');
    save(file,{url:host.url,id:grant.id,key:grant.key,cursor:0});
    print({status:grant.status,session:file,workspace:target.workspace,agent:target.agent,next:'Approve this connection in Studio > Settings > Swarm permissions, then use status or send.'});
    return;
  }
  const link=session();
  if(verb==='status'){const r=await request(link,'/external/status'+(options.id?'?message='+encodeURIComponent(options.id):''));print(r.message||{status:r.connection.status,canSend:r.connection.canSend,remembered:r.connection.remembered});return;}
  if(verb==='request'){print(await request(link,'/external/request',{}));return;}
  if(verb==='send'){
    if(!options['body-file'])throw Error('Provide --body-file <UTF-8-file>. Message text is never executed.');
    const text=fs.readFileSync(options['body-file'],'utf8').replace(/^\uFEFF/,'');
    print(await request(link,'/external/send',{id:options.id||crypto.randomUUID(),text}));return;
  }
  if(verb!=='inbox'&&verb!=='wait')throw Error('Unknown command; run help.');
  const seconds=Number(options.timeout||60);
  if(!Number.isFinite(seconds)||seconds<1||seconds>3600)throw Error('Timeout must be 1 to 3600 seconds.');
  const until=Date.now()+seconds*1000;
  do{
    const result=await request(link,'/external/inbox?since='+(Number(link.cursor)||0));
    if(result.messages.length||verb==='inbox'){
      await new Promise((resolve,reject)=>process.stdout.write(JSON.stringify({messages:result.messages})+'\n',error=>error?reject(error):resolve()));
      if(result.messages.length){link.cursor=Math.max(...result.messages.map(m=>m.id));save(options.session,link);}
      return;
    }
    if(Date.now()>=until){print({status:'waiting',messages:[]});return;}
    await new Promise(r=>setTimeout(r,2000));
  }while(true);
}
main().catch(error=>{print({ok:false,error:error.message});process.exitCode=1;});
