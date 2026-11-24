const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-chat-images-'));
const results={checks:[],errors:[],artifact,mode:'existing-dev-webview-isolated-iframe'};
const cdpPort=Number(process.argv.find(arg=>arg.startsWith('--cdp-port='))?.split('=')[1]||9333);
const frameId='chat-images-fixture-'+Date.now();
let client,contextId;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function connect(target){
  const ws=new WebSocket(target.webSocketDebuggerUrl),contexts=new Map();
  await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
  let seq=0;const pending=new Map();
  ws.onmessage=event=>{
    const message=JSON.parse(event.data);
    if(message.method==='Runtime.executionContextCreated')contexts.set(message.params.context.id,message.params.context);
    if(message.method==='Runtime.executionContextDestroyed')contexts.delete(message.params.executionContextId);
    if(message.method==='Runtime.exceptionThrown'&&message.params.exceptionDetails.executionContextId===contextId)
      results.errors.push(message.params.exceptionDetails.exception?.description||message.params.exceptionDetails.text);
    if(message.id){const p=pending.get(message.id);if(!p)return;pending.delete(message.id);clearTimeout(p.timer);message.error?p.reject(Error(message.error.message)):p.resolve(message.result)}
  };
  const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))});
  const evaluate=async(expression,scoped=true)=>{const response=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,...(scoped&&contextId?{contextId}:{})});if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description||response.exceptionDetails.text);return response.result?.value};
  return{call,contexts,evaluate,close:()=>ws.close()};
}
async function until(expression,label){for(let i=0;i<125;i++){if(await client.evaluate('(()=>{if(window.__setupFixtureError)throw Error(window.__setupFixtureError);return ('+expression+')})()'))return;await delay(80)}throw Error('Timeout '+label+' '+results.errors.join('\n')+' '+JSON.stringify(await client.evaluate('({ready:window.__fixture?.ready,calls:window.__fixture?.calls,images:document.querySelectorAll(".chat-file-image img").length,html:document.querySelector("#root")?.innerText.slice(0,1200),size:[innerWidth,innerHeight]})')))}
async function check(name,expression){await client.evaluate('__fixture.frames()');assert.equal(await client.evaluate(expression),true,name);results.checks.push(name);console.log('PASS '+name)}
async function click(expression){await client.evaluate('('+expression+').click();__fixture.frames()')}
async function resize(width,height){await client.evaluate(`(()=>{const frame=document.getElementById(${JSON.stringify(frameId)});frame.style.width=${JSON.stringify(width+'px')};frame.style.height=${JSON.stringify(height+'px')}})()`,false);await client.evaluate('__fixture.frames()')}
async function bootFixture(){
  const storage=new Map(),memory={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k),clear:()=>storage.clear(),key:i=>[...storage.keys()][i]??null,get length(){return storage.size}};
  Object.defineProperty(window,'localStorage',{value:memory});Object.defineProperty(window,'sessionStorage',{value:memory});
  const refresh=(await import('/@react-refresh')).default;refresh.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  const [source,picker]=await Promise.all([fetch('/components/chat/ChatTranscript.tsx').then(r=>r.text()),fetch('/components/common/FolderPicker.tsx').then(r=>r.text())]);
  const reactUrl=source.match(/from\s+["']([^"']*\/react\.js[^"']*)["']/)?.[1],domUrl=picker.match(/from\s+["']([^"']*react-dom_client\.js[^"']*)["']/)?.[1];
  if(!reactUrl||!domUrl)throw Error('React modules unavailable');
  const [react,dom]=await Promise.all([import(reactUrl),import(domUrl)]),React=react.default;
  await Promise.all(['/styles/tokens.css','/styles/themes.css','/styles/global.css','/styles/components.css','/components/chat/chat-pane.css'].map(url=>import(url)));
  const canvas=document.createElement('canvas');canvas.width=960;canvas.height=600;const ctx=canvas.getContext('2d');ctx.fillStyle='#20262c';ctx.fillRect(0,0,960,600);ctx.fillStyle='#a7b2bc';ctx.font='48px sans-serif';ctx.fillText('Image preview',80,285);ctx.fillStyle='#7b8c9a';ctx.font='22px sans-serif';ctx.fillText('Stored in the conversation',84,334);
  const f=window.__fixture={calls:[],saves:0,src:canvas.toDataURL(),inFlight:0,maxInFlight:0,holdReads:false,releases:[]};f.frames=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  window.spalestudio={chatThreads:async(op,input)=>{f.calls.push({op,input});if(op==='attachment'){f.inFlight++;f.maxInFlight=Math.max(f.maxInFlight,f.inFlight);if(f.holdReads)await new Promise(r=>f.releases.push(r));else await new Promise(r=>setTimeout(r,15));f.inFlight--;return{ok:true,dataUrl:f.src};}if(op==='saveAttachment'){f.saves++;return{ok:true}}throw Error('Unexpected fixture operation '+op)},systemSaveFile:async()=>null,onChatEvent:()=>()=>{},onResourceUpdate:()=>()=>{}};
  const {ChatTranscript,groupChatItems}=await import('/components/chat/ChatTranscript.tsx');f.group=groupChatItems;
  const attachment=(id,name)=>({id,name,mimeType:'image/png',size:6*1024*1024,path:'fixture/'+id});
  f.items=[{id:'user',kind:'user',text:'Here is the reference.',attachments:[attachment('sent','Reference.png')]},{id:'answer',kind:'assistant',text:'',attachments:[attachment('received','Generated.png')]},{id:'tool',kind:'tool',title:'Generated image',text:'',attachments:[attachment('tool-image','Detail.png')]}].map((item,index)=>({...item,streaming:false,createdAt:Date.now(),seq:index+1}));
  f.root=(dom.createRoot??dom.default?.createRoot)(document.getElementById('root'));f.mount=async(items=f.items)=>{f.root.render(React.createElement('div',{className:'chat-surface',style:{height:'100%',width:'100%'}},React.createElement(ChatTranscript,{threadId:'image-fixture',items,status:'idle',onApprove:()=>{}})));await f.frames()};await f.mount();f.ready=true;
}
async function main(){
  assert(Number.isInteger(cdpPort)&&cdpPort>0&&cdpPort<65536,'Invalid CDP port');
  const targets=await(await fetch('http://127.0.0.1:'+cdpPort+'/json/list')).json();
  const matches=targets.filter(target=>{try{return target.type==='page'&&['http://localhost:5180','http://127.0.0.1:5180'].includes(new URL(target.url).origin)}catch{return false}});
  assert.equal(matches.length,1,'Expected exactly one existing Studio development WebView');
  client=await connect(matches[0]);await client.call('Runtime.enable');await client.call('Page.enable');
  const fixtureHtml='<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><base href="'+new URL(matches[0].url).origin+'/"><style>html,body,#root{width:100%;height:100%;margin:0}#root{background:var(--bg-primary)}</style></head><body><div id="root"></div></body></html>';
  await client.evaluate(`(()=>{if(document.getElementById(${JSON.stringify(frameId)}))throw Error('Fixture exists');const frame=document.createElement('iframe');frame.id=frame.name=${JSON.stringify(frameId)};frame.setAttribute('aria-hidden','true');frame.tabIndex=-1;frame.style.cssText='position:fixed;left:0;top:0;width:900px;height:1320px;border:0;opacity:1;z-index:2147483647;pointer-events:none';frame.__parentBridge=window.spalestudio;frame.srcdoc=${JSON.stringify(fixtureHtml)};document.body.appendChild(frame)})()`,false);
  for(let attempt=0;attempt<100&&!contextId;attempt++){
    const tree=await client.call('Page.getFrameTree'),frames=[];
    const visit=node=>{frames.push(node.frame);for(const child of node.childFrames||[])visit(child)};visit(tree.frameTree);
    const frame=frames.find(frame=>frame.name===frameId);
    contextId=[...client.contexts.values()].find(context=>context.auxData?.frameId===frame?.id&&context.auxData?.isDefault)?.id;
    if(!contextId)await delay(50);
  }
  assert(contextId,'Fixture execution context unavailable');
  await client.call('Runtime.evaluate',{expression:'('+bootFixture.toString()+')().catch(error=>{window.__setupFixtureError=error.stack||String(error)})',contextId,awaitPromise:false});

await until('window.__fixture?.ready&&document.querySelectorAll(".chat-file-image img").length===3','three history images');
await until('[...document.querySelectorAll(".chat-file-image img")].every(i=>i.naturalWidth>0)','loaded thumbnails');
await check('sent, image-only assistant and tool images all appear in history','document.querySelectorAll(".chat-user-row .chat-file-image img").length===1&&document.querySelectorAll(".chat-assistant-row .chat-file-image img").length===1&&document.querySelectorAll(".chat-work-entry .chat-file-image img").length===1');
await check('images above5MiB load lazily with at most two concurrent attachment reads','__fixture.calls.filter(c=>c.op==="attachment").length===3&&__fixture.maxInFlight<=2');
await check('assistant with attachments is retained while empty assistant is omitted','__fixture.group([{id:"kept",kind:"assistant",text:"",attachments:[{}]},{id:"empty",kind:"assistant",text:""}]).length===1');
await client.evaluate('document.querySelector(".chat-user-row .chat-file-image").focus()');await click('document.querySelector(".chat-user-row .chat-file-image")');
await until('!!document.querySelector("dialog[open] img")','image modal');
await check('click opens a contained image modal with smooth animation and filename','document.querySelector("dialog").matches(":modal")&&document.querySelector(".chat-preview-header").textContent.includes("Reference.png")&&getComputedStyle(document.querySelector("dialog")).animationName==="chat-image-open"');
await check('image viewer is centered with room around its edges','(()=>{const r=document.querySelector("dialog").getBoundingClientRect();return r.left>=12&&r.top>=12&&Math.abs(r.left-(innerWidth-r.right))<2})()');
await check('modal image fits viewport without distortion','(()=>{const i=document.querySelector("dialog img"),r=i.getBoundingClientRect();return r.width<=innerWidth&&r.height<=innerHeight&&getComputedStyle(i).objectFit==="contain"})()');
await client.evaluate('document.querySelector(".chat-preview-header button:last-child").click()');
await check('closing animation finishes before the modal unmounts','document.querySelector("dialog")?.classList.contains("is-closing")===true');
await until('!document.querySelector("dialog")','close');
await check('closing restores focus to the clicked image','document.activeElement===document.querySelector(".chat-user-row .chat-file-image")');
await click('document.querySelector(".chat-assistant-row .chat-file-image")');await until('!!document.querySelector("dialog[open]")','assistant image modal');
await client.evaluate('document.querySelector("dialog").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');await until('!document.querySelector("dialog")','Escape close');
await check('Escape closes received image without deleting history','document.querySelectorAll(".chat-file-image img").length===3');
await client.evaluate('__fixture.root.render(null);__fixture.frames()');await client.evaluate('__fixture.mount(JSON.parse(JSON.stringify(__fixture.items)))');
await until('document.querySelectorAll(".chat-file-image img").length===3','reload image history');
await check('history remount reloads stored attachment metadata with no new model call','__fixture.calls.every(c=>c.op==="attachment")&&document.querySelectorAll(".chat-file-image img").length===3');
await client.evaluate('__fixture.root.render(null);__fixture.frames()');
await until('__fixture.inFlight===0','settled prior reads');
await client.evaluate(`(()=>{const f=__fixture;f.holdReads=true;f.deferredStart=f.calls.length;f.deferredItem={...f.items[0],id:'deferred-user',attachments:[{...f.items[0].attachments[0],id:'deferred-image'}]};return f.mount([f.deferredItem])})()`);
await until('__fixture.releases.length===1','deferred thumbnail read');
await client.evaluate('const image=document.querySelector(".chat-file-image");image.click();image.click();__fixture.frames()');
await check('double click joins the lazy read instead of queuing duplicate image requests','__fixture.calls.slice(__fixture.deferredStart).filter(c=>c.op==="attachment").length===1&&__fixture.inFlight===1');
await client.evaluate('__fixture.releases.shift()()');await until('!!document.querySelector("dialog[open]")','deferred preview opens');
await check('opening a loaded preview does not reread the image','__fixture.calls.slice(__fixture.deferredStart).filter(c=>c.op==="attachment").length===1');
await click('document.querySelector(".chat-preview-header button:last-child")');await until('!document.querySelector("dialog")','deferred preview closes');
await check('duplicate clicks cannot reopen the modal after it closes','__fixture.releases.length===0&&__fixture.inFlight===0&&!document.querySelector("dialog")');
await client.evaluate(`(()=>{const f=__fixture;f.root.render(null);return f.frames().then(()=>f.mount([0,1].map(i=>({...f.items[i],id:'occupied-'+i,attachments:[{...f.items[i].attachments[0],id:'occupied-image-'+i}]}))))})()`);
await until('__fixture.releases.length===2','two occupied read slots');
await client.evaluate(`(()=>{const f=__fixture;return f.mount([{...f.deferredItem,id:'queued-user',attachments:[{...f.deferredItem.attachments[0],id:'cancelled-queued-image'}]}])})()`);
await until('!!document.querySelector(".chat-file-image")','queued preview card');
await client.evaluate('const button=document.querySelector(".chat-file-image");button.click();button.click();__fixture.frames()');
await client.evaluate('__fixture.root.render(null);__fixture.frames()');
await client.evaluate('while(__fixture.releases.length)__fixture.releases.shift()();__fixture.frames()');
await until('__fixture.inFlight===0','cancelled requests drained');
await check('unmounted queued preview never starts native IO or reopens a dialog','!__fixture.calls.some(c=>c.input.attachmentId==="cancelled-queued-image")&&!document.querySelector("dialog")&&__fixture.releases.length===0');
await client.evaluate('__fixture.holdReads=false;__fixture.mount(__fixture.items)');await until('document.querySelectorAll(".chat-file-image img").length===3','history after cancellation');
await resize(420,1320);await check('image cards fit a narrow chat','document.documentElement.scrollWidth<=420&&[...document.querySelectorAll(".chat-file-image")].every(n=>n.getBoundingClientRect().width<=420)');
await client.evaluate('__fixture.mount([{id:"remote",kind:"assistant",text:"![Studio image]("+new URL("/icon-192.png",document.baseURI).href+")",streaming:false,seq:1,createdAt:1}])');
await until('document.querySelector(".chat-markdown img")?.naturalWidth>0','markdown image');
await check('Markdown images are keyboard-accessible previews','document.querySelector(".chat-markdown img").tabIndex===0&&document.querySelector(".chat-markdown img").getAttribute("role")==="button"');
await client.evaluate('document.querySelector(".chat-markdown img").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))');await until('!!document.querySelector("dialog[open]")','keyboard image');
await check('keyboard opens Markdown image inside Studio','document.querySelector("dialog img").getAttribute("src").endsWith("/icon-192.png")');
await click('document.querySelector("dialog")');await until('!document.querySelector("dialog")','backdrop close');
await client.evaluate('const original=window.matchMedia.bind(window);window.matchMedia=q=>q.includes("prefers-reduced-motion")?{matches:true}:original(q)');
await click('document.querySelector(".chat-markdown img")');await until('!!document.querySelector("dialog[open]")','reduced motion open');
await click('document.querySelector(".chat-preview-header button:last-child")');await until('!document.querySelector("dialog")','reduced motion close');
await check('reduced motion closes immediately without changing chat','document.querySelector(".chat-markdown img")!==null');
await resize(900,900);await client.evaluate('__fixture.mount(__fixture.items.slice(0,2))');await until('document.querySelectorAll(".chat-file-image img").length===2','final thumbnails');
await client.evaluate(`(()=>{const f=document.getElementById(${JSON.stringify(frameId)});f.style.left='0';f.style.opacity='1';f.style.zIndex='2147483647'})()`,false);
await delay(250);fs.writeFileSync(path.join(artifact,'chat-history.png'),Buffer.from((await client.call('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:900,height:900,scale:1}})).data,'base64'));
await click('document.querySelector(".chat-assistant-row .chat-file-image")');await delay(250);fs.writeFileSync(path.join(artifact,'chat-image-viewer.png'),Buffer.from((await client.call('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:900,height:900,scale:1}})).data,'base64'));
assert.deepEqual(results.errors,[]);
}
main().catch(error=>{results.failure=error.stack;process.exitCode=1;console.error(error.stack)}).finally(async()=>{
  if(client){try{results.parentBridgePreserved=await client.evaluate(`(()=>{const frame=document.getElementById(${JSON.stringify(frameId)});if(!frame)return false;const intact=window.spalestudio===frame.__parentBridge;frame.remove();return intact})()`,false);if(!results.parentBridgePreserved)throw Error('Parent bridge identity changed')}catch(error){results.cleanupError=String(error);process.exitCode=1}client.close()}
  fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({passed:results.checks.length,errors:results.errors,artifact,failure:results.failure,cleanupError:results.cleanupError,parentBridgePreserved:results.parentBridgePreserved}));
});
