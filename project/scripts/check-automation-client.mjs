import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import { connect, endpoint } from '../src-tauri/src/automation_client.mjs';
const id=crypto.randomBytes(32).toString('hex');
const env={SPALE_AUTOMATION_PIPE:`\\\\.\\pipe\\spalestudio-automation-${id}`,SPALE_AUTOMATION_TOKEN:'a'.repeat(64)};
for(const pipe of ['http://127.0.0.1:1','\\\\remote\\pipe\\spalestudio-automation-'+id,'\\\\.\\pipe\\other'])assert.throws(()=>endpoint({...env,SPALE_AUTOMATION_PIPE:pipe}));
assert.throws(()=>endpoint({...env,SPALE_AUTOMATION_TOKEN:''}));
let seen=0;
const sockets=new Set();
const server=net.createServer(socket=>{
  sockets.add(socket);socket.on('close',()=>sockets.delete(socket));let buffer='';socket.setEncoding('utf8');
  socket.on('data',chunk=>{buffer+=chunk;let n;while((n=buffer.indexOf('\n'))>=0){const frame=JSON.parse(buffer.slice(0,n));buffer=buffer.slice(n+1);assert.equal(frame.token,env.SPALE_AUTOMATION_TOKEN);seen++;if(frame.request.method==='close'){socket.destroy();continue;}let result={ok:true};if(frame.request.method==='large'){const value={text:'"\\'.repeat(200000)};result={structuredContent:value,content:[{type:'text',text:JSON.stringify(value)}]};}if(Object.hasOwn(frame.request,'id'))socket.write(JSON.stringify({jsonrpc:'2.0',id:frame.request.id,result})+'\n');}});
});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(env.SPALE_AUTOMATION_PIPE,resolve);});
const client=connect(env);
try{
  assert.equal((await client.send({jsonrpc:'2.0',id:1,method:'ping'})).result.ok,true);
  assert.equal(await client.send({jsonrpc:'2.0',method:'notifications/initialized'}),null);
  await assert.rejects(()=>client.send({jsonrpc:'2.0',id:2,method:'tools/call',params:{input:'x'.repeat(128*1024)}}),/128 KiB/);
  assert.equal((await client.send({jsonrpc:'2.0',id:3,method:'large'})).result.structuredContent.text.length,400000);
  await assert.rejects(()=>client.send({jsonrpc:'2.0',id:4,method:'close'}),/disconnected/);
  assert.equal(seen,4);
  console.log('PASS named-pipe client roundtrip, endpoint restriction, notifications, size bound and disconnect.');
}finally{client.close();for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));}
