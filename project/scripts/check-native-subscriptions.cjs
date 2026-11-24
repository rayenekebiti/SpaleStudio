const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source=fs.readFileSync('src-tauri/src/main.rs','utf8');
const script=source.match(/const INIT: &str = r#"([\s\S]*?)"#;/)[1];
const calls=[];
class Channel { onmessage=()=>{}; }
const core={Channel,invoke:(name,args)=>{calls.push({name,args});return Promise.resolve(null);}};
const document={addEventListener(){},documentElement:{style:{setProperty(){}}},querySelector(){return null;}};
const window={__TAURI__:{core},addEventListener(){},location:{search:'',pathname:'/',href:'http://localhost/'},document};
vm.runInNewContext(script,{window,document,location:window.location,navigator:{platform:'Win32',userAgent:'Windows'},console,
  URLSearchParams,URL,TextDecoder,ArrayBuffer,Uint8Array,DataView,Set,Map,Promise,setTimeout,clearTimeout});
const api=window.spalestudio;
let data=0,exit=0;
const offData=api.onTerminalData((_id,text,meta)=>{assert.equal(text,'ok');assert.equal(meta.seq,1);data++;});
const offExit=api.onTerminalExit(()=>exit++);
const term=calls.filter(c=>c.name==='terminal_subscribe');assert.equal(term.length,1);
term[0].args.channel.onmessage({id:'t1',data:'ok',archiveId:'a',seq:1,cursor:30});
offData();term[0].args.channel.onmessage({id:'t1',data:'late'});term[0].args.channel.onmessage({id:'t1',exit:0});offExit();
assert.equal(data,1);assert.equal(exit,1);
let frameCalls=0;
const meta=Buffer.from(JSON.stringify({width:1,height:1}));const packet=Buffer.alloc(meta.length+5);packet.writeUInt32LE(meta.length);meta.copy(packet,4);packet[packet.length-1]=7;
for(let i=0;i<1000;i++) {
  const offA=api.onAndroidStreamFrame((bytes,m)=>{assert.equal(bytes[0],7);assert.equal(m.width,1);frameCalls++;});
  const offB=api.onAndroidStreamFrame(()=>frameCalls++);
  const sub=calls.filter(c=>c.name==='frames_subscribe').at(-1);
  sub.args.channel.onmessage(packet.buffer.slice(packet.byteOffset,packet.byteOffset+packet.byteLength));
  offA();offB();sub.args.channel.onmessage(packet.buffer.slice(packet.byteOffset,packet.byteOffset+packet.byteLength));
}
assert.equal(frameCalls,2000);assert.equal(calls.filter(c=>c.name==='frames_subscribe').length,1000);
assert.equal(calls.filter(c=>c.name==='frames_unsubscribe').length,1000);
console.log('Actual embedded bridge: terminal callback cleanup and 1000 frame open/close cycles pass; stale channels deliver nothing.');

api.jslog('freeze','a'.repeat(900));
assert.equal(calls.at(-1).name,'jslog');assert.equal(calls.at(-1).args.message.length,400);
const unhandled=[];process.on('unhandledRejection',reason=>unhandled.push(reason));
core.invoke=()=>Promise.reject(Error('fixture logging unavailable'));
api.jslog('freeze','failed log');
setImmediate(()=>{assert.deepEqual(unhandled,[]);console.log('Rejected native logging is contained; no false application error.');});
