const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-android-'));
const chrome=process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
if(!chrome)throw Error('Chromium not installed');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const touchOnly=process.argv.includes('--touch');
const touchTakeoverOnly=process.argv.includes('--touch-takeover');
const coordinatesOnly=process.argv.includes('--coordinates');
const baseline=process.argv.includes('--baseline');
const originals={};if(baseline)for(const file of ['src/renderer/components/android/LiveDeviceMirror.tsx','src/renderer/lib/android/mirror-runtime.ts'])originals[path.join(repo,file).replaceAll('\\','/')]=execFileSync('git',['show','HEAD:'+file],{cwd:repo,encoding:'utf8'});
let server,browser,client;const results={checks:[],errors:[],artifact};
const html=`<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}#root{display:flex;width:100%;height:100%;background:#111}</style></head><body><div id="root"></div><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';import '/styles/build-modal.css';
const f=window.__fixture={frames:new Set(),states:new Set(),calls:[],reports:[],faults:[],opened:0,closed:0,delay:20};
const bitmap=window.createImageBitmap;window.createImageBitmap=async(...args)=>{if(f.bitmapDelay)await new Promise(r=>setTimeout(r,f.bitmapDelay));const b=await bitmap(...args);f.opened++;const close=b.close.bind(b);b.close=()=>{f.closed++;close();};return b;};
const interval=window.setInterval;window.setInterval=(fn,ms,...rest)=>interval(fn,ms===1000?20:ms,...rest);
window.spalestudio={
 onAndroidStreamFrame:cb=>{f.frames.add(cb);return()=>f.frames.delete(cb);},onAndroidStreamState:cb=>{f.states.add(cb);return()=>f.states.delete(cb);},
 androidGetDeviceScreenSize:async()=>f.deviceSize||({width:1080,height:2160}),
 androidStartStreamMirror:async(id,config)=>{f.calls.push({op:'start',id,config,listeners:f.frames.size});f.session=config.sessionId;await f.png(320,640);return{success:true,provider:f.provider||'emulator'};},
 androidStopStreamMirror:async(sessionId)=>{f.calls.push({op:'stop',sessionId});return{success:true};},
 androidDeviceTouch:async(id,phase,x,y)=>{f.calls.push({op:'touch',id,phase,x,y});await new Promise(r=>setTimeout(r,f.delay));return{success:true};},
 androidDeviceKeyEvent:async(id,code)=>{f.calls.push({op:'key',code});},androidDeviceInputText:async()=>{},
 androidPreviewReport:async(p)=>{f.reports.push(p);return{success:true};},androidPreviewFault:async(code)=>{f.faults.push(code);return{success:true};},
 androidDebug:async(o)=>({enabled:o.enabled??false,events:[]})};
f.png=async(w,h,session=f.session)=>{const c=document.createElement('canvas');c.width=w;c.height=h;const ctx=c.getContext('2d');ctx.fillStyle='#24a86b';ctx.fillRect(0,0,w,h);const b=await new Promise(r=>c.toBlob(r));const data=new Uint8Array(await b.arrayBuffer());const meta={provider:f.provider||'emulator',pipeline:'png',sessionId:session,keyframe:true,frameNum:1,timestamp:Date.now(),captureLatencyMs:4,byteSize:data.length};for(const cb of f.frames)cb(data,meta);};
const{LiveDeviceMirror}=await import('/components/android/LiveDeviceMirror.tsx');const{useSettingsStore}=await import('/stores/settings-store.ts');f.settings=useSettingsStore;
f.root=createRoot(document.getElementById('root'));f.mount=()=>f.root.render(React.createElement(LiveDeviceMirror,{key:f.mountKey||0,deviceId:'emulator-5554',zoom:1,setZoom:()=>{},darkMode:true}));f.mount();
f.pointer=(type,x=.5,y=.5)=>{const c=document.querySelector('canvas');const r=c.getBoundingClientRect();c.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:7,button:0,clientX:r.left+r.width*x,clientY:r.top+r.height*y}));};
</script></body></html>`;
const androidStub=`import{create}from'zustand';export const useAndroidStore=create(()=>({devices:[{id:'emulator-5554',name:'Fixture',status:'online'}]}));`;
const settingsStub=`import{create}from'zustand';export const useSettingsStore=create(()=>({settings:{privacy:{analytics:false}}}));`;
async function connect(target){const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});let seq=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}else if(m.method==='Runtime.exceptionThrown')results.errors.push(m.params.exceptionDetails.text+':'+m.params.exceptionDetails.exception?.description);};
const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
return{call,close:()=>ws.close(),evaluate:async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}};}
async function until(exp,label){for(let n=0;n<100;n++){if(await client.evaluate(exp))return;await delay(80);}throw Error('Timeout '+label);}
async function check(name,exp){assert.equal(await client.evaluate(exp),true,name);results.checks.push(name);console.log('PASS '+name);}
async function touchTakeoverChecks(){
 await client.evaluate(`__fixture.calls=[];__fixture.delay=0;
 const canvas=document.querySelector('canvas'),rect=canvas.getBoundingClientRect();
 canvas.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2,deltaY:30}));
 __fixture.pointer('pointerdown',.25,.25);true`);
 await delay(100);
 const held=await client.evaluate('__fixture.calls.filter(c=>c.op==="touch")');
 await client.evaluate('__fixture.pointer("pointermove",.75,.75);true');await delay(30);
 await client.evaluate('__fixture.pointer("pointerup",.8,.8);true');await delay(50);
 const released=await client.evaluate('__fixture.calls.filter(c=>c.op==="touch")');
 await client.evaluate('__fixture.root.unmount();true');await delay(70);
 results.touchTakeover={held,released};
 assert.equal(held.map(c=>c.phase).join(','),'start,end,start','cancelled wheel must leave the replacement pointer held');
 assert.equal(held[2].x,270);assert.equal(held[2].y,540);
 assert.equal(released.map(c=>c.phase).join(','),'start,end,start,move,end','replacement pointer must keep dragging and release exactly once');
 assert.equal(released[3].x,810);assert.equal(released[3].y,1620);
 assert.equal(released[4].x,864);assert.equal(released[4].y,1728);
 assert.equal(await client.evaluate('__fixture.frames.size===0&&__fixture.states.size===0&&__fixture.opened===__fixture.closed'),true);
 assert.deepEqual(results.errors,[]);
 results.checks.push('wheel cancellation cannot release or disable the pointer that took over');
 console.log('PASS '+results.checks.at(-1));results.pass=true;
}
async function touchChecks(){
 const mouse=async(type,x,y)=>client.call('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
 await client.call('Emulation.setDeviceMetricsOverride',{width:1000,height:900,deviceScaleFactor:2,mobile:false});await delay(50);
 let r=await client.evaluate('(()=>{const r=document.querySelector("canvas").getBoundingClientRect();return{x:r.left,y:r.top,w:r.width,h:r.height};})()');
 await client.evaluate('__fixture.calls=[];__fixture.delay=5');
 await mouse('mousePressed',r.x+r.w*.25,r.y+r.h*.75);await delay(25);
 await mouse('mouseMoved',r.x+r.w+30,r.y+r.h+30);await mouse('mouseReleased',r.x+r.w+30,r.y+r.h+30);await delay(80);
 await check('trusted drag maps CSS coordinates at DPR2 and clamps captured release to device edge','(()=>{const t=__fixture.calls.filter(c=>c.op==="touch");return t[0].phase==="start"&&t[0].x===270&&t[0].y===1620&&t.at(-1).phase==="end"&&t.at(-1).x===1079&&t.at(-1).y===2159;})()');
 await client.evaluate('__fixture.calls=[]');
 const corner=await client.evaluate('(()=>{const r=document.querySelector(".ldm-viewport").getBoundingClientRect();return{x:r.left+2,y:r.top+2};})()');
 await mouse('mousePressed',corner.x,corner.y);await mouse('mouseReleased',corner.x,corner.y);await delay(30);
 await check('letterbox margins do not send a phantom screen tap','!__fixture.calls.some(c=>c.op==="touch")');
 await mouse('mousePressed',r.x+r.w*.5,r.y+r.h*.5);await delay(30);await client.evaluate('window.dispatchEvent(new Event("blur"));true');await mouse('mouseReleased',r.x+r.w*.5,r.y+r.h*.5);await delay(50);
 await check('blur releases one held contact and later pointerup cannot duplicate it','(()=>{const t=__fixture.calls.filter(c=>c.op==="touch");return t.length===2&&t[0].phase==="start"&&t[1].phase==="end";})()');
 await client.evaluate('__fixture.calls=[]');await mouse('mousePressed',r.x+r.w*.5,r.y+r.h*.5);await delay(20);await client.evaluate('__fixture.png(640,320)');await delay(70);await mouse('mouseReleased',r.x+r.w*.5,r.y+r.h*.5);await delay(30);
 await check('rotation ends the old contact instead of dragging across coordinate systems','(()=>{const t=__fixture.calls.filter(c=>c.op==="touch");return t.length===2&&t[1].phase==="end"&&t[1].x===540&&t[1].y===1080;})()');
 await client.evaluate('__fixture.png(320,640)');await delay(60);await client.evaluate('__fixture.calls=[];__fixture.delay=0;__fixture.wheel=(delta,mode=0)=>{const c=document.querySelector("canvas"),r=c.getBoundingClientRect();c.dispatchEvent(new WheelEvent("wheel",{bubbles:true,cancelable:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2,deltaY:delta,deltaMode:mode}));};__fixture.wheel(1)');await delay(150);
 await check('one-pixel touchpad movement is not amplified into an eighty-pixel swipe','(()=>{const t=__fixture.calls.filter(c=>c.op==="touch"),distance=t[0].y-t.at(-1).y;return t[0].phase==="start"&&t.at(-1).phase==="end"&&distance>=1&&distance<20;})()');
 await client.evaluate('__fixture.calls=[];__fixture.wheel(30)');await delay(25);await client.evaluate('for(let n=0;n<5;n++)__fixture.wheel(30);true');await delay(270);
 await check('wheel bursts accumulate while a gesture is active and preserve every release','(()=>{const t=__fixture.calls.filter(c=>c.op==="touch");return t.filter(c=>c.phase==="start").length>=2&&t.filter(c=>c.phase==="start").length===t.filter(c=>c.phase==="end").length&&t.at(-1).phase==="end"&&t.length<25;})()');
 await client.evaluate('(async()=>{const {TouchQueue}=await import("/lib/android/mirror-runtime.ts");const f=__fixture;f.qEvents=[];f.qFailures=0;f.qRelease=new Promise(r=>f.qResolve=r);f.q=new TouchQueue(async(phase,p)=>{f.qEvents.push(phase);if(phase==="start"&&f.qEvents.length===1)return{success:false};if(phase==="end"&&f.qEvents.length===2)await f.qRelease;return{success:true};},()=>f.qFailures++);f.q.start({x:1,y:2});})()');
 await until('__fixture.qEvents.length===2','failed input recovery release');
 await check('failed touch release blocks new DOWN until cleanup completes','__fixture.qFailures===1&&__fixture.q.start({x:3,y:4})===false');
 await client.evaluate('__fixture.qResolve();true');await delay(30);await client.evaluate('__fixture.qAccepted=__fixture.q.start({x:3,y:4});__fixture.q.end();true');await delay(30);
 await check('next gesture drains normally after failed-contact cleanup','__fixture.qAccepted&&__fixture.qEvents.join(",")==="start,end,start,end"');
 await client.evaluate('__fixture.beforeSettings=__fixture.calls.filter(c=>c.op==="start").length;__fixture.oldSession=__fixture.session;document.querySelector("[aria-label=\\"Quality settings\\"]").click();true');await delay(25);
 await client.evaluate('[...document.querySelectorAll(".ldm-quality-btn")].find(b=>b.textContent.startsWith("Low")).click();true');
 await until('__fixture.calls.filter(c=>c.op==="start").length===__fixture.beforeSettings+1&&!document.querySelector(".ldm-connecting")','live quality restart');
 await check('quality change restarts only this preview with the chosen native size','__fixture.calls.filter(c=>c.op==="start").at(-1).config.maxSize===480&&__fixture.calls.some(c=>c.op==="stop"&&c.sessionId===__fixture.oldSession)&&__fixture.frames.size===1');
 await client.evaluate('[...document.querySelectorAll(".ldm-fps-opt")].find(b=>b.textContent==="60 fps").click();true');
 await until('__fixture.calls.filter(c=>c.op==="start").length===__fixture.beforeSettings+2&&!document.querySelector(".ldm-connecting")','live fps restart');
 await check('frame-rate change applies without stopping unrelated devices or leaking listeners','__fixture.calls.filter(c=>c.op==="start").at(-1).config.maxFps===60&&__fixture.frames.size===1&&__fixture.states.size===1');
 await client.evaluate('__fixture.png(100,100,__fixture.oldSession)');await delay(50);
 await check('old session frame cannot overwrite the restarted preview','document.querySelector("canvas").width===320');
 await client.evaluate('__fixture.root.unmount();true');await delay(100);
 await check('touch preview teardown releases all subscriptions and frame objects','__fixture.frames.size===0&&__fixture.states.size===0&&__fixture.opened===__fixture.closed');
 assert.deepEqual(results.errors,[]);results.pass=true;
}
async function coordinateChecks(){
 const restart=async(provider,size)=>{
  await client.evaluate(`__fixture.calls=[];__fixture.provider=${JSON.stringify(provider)};__fixture.deviceSize=${JSON.stringify(size)};__fixture.mountKey=(__fixture.mountKey||0)+1;__fixture.mount();true`);
  await until('__fixture.calls.some(c=>c.op==="start")&&!document.querySelector(".ldm-connecting")','coordinate preview');
 };
 const tap=async(x=.25,y=.75)=>{await client.evaluate(`__fixture.calls=[];__fixture.pointer("pointerdown",${x},${y});__fixture.pointer("pointerup",${x},${y});true`);await delay(70);};
 const size={width:720,height:1280,physicalWidth:1440,physicalHeight:2560};
 await restart('emulator',size);await tap();
 await check('emulator gRPC maps downscaled preview into physical rather than override pixels','(()=>{const t=__fixture.calls.filter(c=>c.op==="touch");return t.length===2&&t[0].x===360&&t[0].y===1920&&t[1].phase==="end";})()');
 await client.evaluate('__fixture.png(640,320)');await until('document.querySelector("canvas").width===640','rotated physical frame');await tap();
 await check('emulator physical dimensions rotate with the actual frame','(()=>{const t=__fixture.calls.find(c=>c.op==="touch");return t.x===640&&t.y===1080;})()');
 await restart('screenshot',size);await tap();
 await check('ADB screenshot fallback keeps logical override coordinates','(()=>{const t=__fixture.calls.find(c=>c.op==="touch");return t.x===180&&t.y===960;})()');
 await restart('emulator',{width:720,height:1280});await tap();
 await check('legacy native response without physical size keeps compatible input mapping','(()=>{const t=__fixture.calls.find(c=>c.op==="touch");return t.x===180&&t.y===960;})()');
 await restart('emulator',{width:720,height:1280,physicalWidth:0,physicalHeight:2560});await tap();
 await check('invalid physical dimension pair cannot break a valid logical size','(()=>{const t=__fixture.calls.find(c=>c.op==="touch");return t.x===180&&t.y===960;})()');
 await client.evaluate('__fixture.root.unmount();true');await delay(100);
 await check('coordinate changes retain exactly one preview and close every frame at teardown','__fixture.frames.size===0&&__fixture.states.size===0&&__fixture.opened===__fixture.closed');
 assert.deepEqual(results.errors,[]);results.pass=true;
}
async function main(){
const{createServer}=await import('vite');server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'warn',optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','lucide-react','zustand']},plugins:[{name:'android-fixture',enforce:'pre',transform(code,id){const p=id.split('?')[0].replaceAll('\\','/');if(originals[p])return originals[p];if(p.endsWith('/stores/android-store.ts'))return androidStub;if(p.endsWith('/stores/settings-store.ts'))return settingsStub;},configureServer(s){s.middlewares.use(async(req,res,next)=>{if(req.url!='/__android.html')return next();res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml(req.url,html));});}}]});await server.listen();const port=server.httpServer.address().port;
const profile=path.join(artifact,'profile');browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--window-size=1000,900','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
const portFile=path.join(profile,'DevToolsActivePort');for(let n=0;n<100&&!fs.existsSync(portFile);n++)await delay(100);const cdp=fs.readFileSync(portFile,'utf8').split('\n')[0];const targets=await(await fetch('http://127.0.0.1:'+cdp+'/json/list')).json();client=await connect(targets.find(t=>t.type==='page'));await client.call('Runtime.enable');await client.call('Page.enable');await client.call('Page.navigate',{url:'http://127.0.0.1:'+port+'/__android.html'});
await until('document.querySelector("canvas")?.width===320&&!document.querySelector(".ldm-connecting")','first frame');
if(touchTakeoverOnly){await touchTakeoverChecks();return;}
if(coordinatesOnly){await coordinateChecks();return;}
if(touchOnly){await touchChecks();return;}
await check('first frame subscribed before startup; PNG dimensions are painted','__fixture.calls.find(c=>c.op==="start").listeners===1&&document.querySelector("canvas").height===640&&document.querySelector("canvas").getContext("2d").getImageData(10,10,1,1).data[1]===168');
await client.evaluate('__fixture.pointer("pointerdown");true');await delay(100);
await check('long press emits DOWN immediately, before release','__fixture.calls.filter(c=>c.op==="touch").length===1&&__fixture.calls.find(c=>c.op==="touch").phase==="start"');
await client.evaluate('__fixture.pointer("pointerup");true');await delay(60);
await check('scaled center lands on the Android center','(()=>{const t=__fixture.calls.filter(c=>c.op==="touch");return t[0].x===540&&t[0].y===1080&&t[1].phase==="end"})()');
await client.evaluate('__fixture.calls=[];__fixture.pointer("pointerdown",.1,.1);for(let n=0;n<1000;n++)__fixture.pointer("pointermove",.8,.8);__fixture.pointer("pointerup",.9,.9);true');await delay(160);
await check('a thousand pointer moves remain bounded and UP is last','(()=>{const t=__fixture.calls.filter(c=>c.op==="touch");return t.length<=4&&t[0].phase==="start"&&t.at(-1).phase==="end"})()');
await client.evaluate('__fixture.png(640,320)');await until('document.querySelector("canvas").width===640','rotation');await client.evaluate('__fixture.calls=[];__fixture.pointer("pointerdown");__fixture.pointer("pointerup");true');await delay(80);
await check('rotation swaps touch dimensions with the frame','(()=>{const t=__fixture.calls.find(c=>c.op==="touch");return t.x===1080&&t.y===540})()');
await client.evaluate('__fixture.png(100,100,"stale-session")');await delay(70);
await check('late frames from a replaced session are ignored','document.querySelector("canvas").width===640');
await check('analytics off sends no reports','__fixture.reports.length===0');
await client.evaluate('__fixture.settings.setState({settings:{privacy:{analytics:true}}});true');await delay(50);await client.evaluate('__fixture.png(640,320)');await delay(750);
await check('analytics on reports only bounded performance numbers','__fixture.reports.length>0&&Object.values(__fixture.reports[0]).every(v=>typeof v==="number")&&!JSON.stringify(__fixture.reports).includes("emulator-5554")');
await client.evaluate('document.querySelector("[aria-label=\\"Quality settings\\"]").click();true');await delay(60);
await check('developer control is present in a development renderer','!!document.querySelector("[aria-label=\\"Developer diagnostics\\"]")');
const shot=await client.call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'android-preview.png'),Buffer.from(shot.data,'base64'));
await client.evaluate('(async()=>{__fixture.pointer("pointerdown");__fixture.bitmapDelay=50;await __fixture.png(640,320);__fixture.root.unmount();return true})()');await delay(180);
await check('unmount releases touch, unsubscribes and closes every decoded bitmap','__fixture.frames.size===0&&__fixture.opened===__fixture.closed&&__fixture.calls.filter(c=>c.op==="touch").at(-1).phase==="end"&&__fixture.calls.at(-1).op==="stop"');
const esbuild=require('esbuild');const source=fs.readFileSync(path.join(repo,'src/renderer/components/android/LiveDeviceMirror.tsx'),'utf8');const production=await esbuild.transform(source,{loader:'tsx',define:{'import.meta.env.DEV':'false'},minify:true});assert(!production.code.includes('androidDebug')&&!production.code.includes('Developer diagnostics'));results.checks.push('production renderer contains no debug command or control');
assert.deepEqual(results.errors,[]);results.pass=true;
}
main().catch(e=>{results.pass=false;results.error=e.stack;console.error(e);process.exitCode=1;}).finally(async()=>{if(client){try{await client.call('Browser.close');}catch{}client.close();}if(browser)browser.kill();if(server)await server.close();fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results));});
