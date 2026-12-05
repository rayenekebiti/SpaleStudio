const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-chat-provider-switch-'));
const results={checks:[],errors:[],artifact,mode:'existing-dev-webview-isolated-iframe'};
const cdpPort=Number(process.argv.find(arg=>arg.startsWith('--cdp-port='))?.split('=')[1]||9333);
const frameId='chat-provider-switch-fixture-'+Date.now();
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
 const [source,picker]=await Promise.all([fetch('/components/chat/ChatPane.tsx').then(r=>r.text()),fetch('/components/common/FolderPicker.tsx').then(r=>r.text())]);
 const reactUrl=source.match(/from\s+["']([^"']*\/react\.js[^"']*)["']/)?.[1],domUrl=picker.match(/from\s+["']([^"']*react-dom_client\.js[^"']*)["']/)?.[1];
 const [react,dom]=await Promise.all([import(reactUrl),import(domUrl)]),React=react.default;
 await Promise.all(['/styles/tokens.css','/styles/themes.css','/styles/global.css','/styles/components.css'].map(url=>import(url)));
 const cap=(provider,label,modes)=>({provider,label,installed:true,modelsSource:'catalogue',models:[{id:provider+'-model',label:label+' model',isDefault:true,efforts:[]}],modes,supportsPlan:false,supportsResume:true,checkedAt:1});
 const f=window.__fixture={calls:[],listeners:new Set(),confirm:false,confirmCalls:[],failConfigure:false,providers:[cap('codex','Codex',['ask','readOnly','fullAccess']),cap('opencode','OpenCode',['ask','readOnly','fullAccess']),cap('antigravity','Antigravity',['acceptEdits','fullAccess'])]};
 f.frames=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
 f.thread={id:'switch-fixture',provider:'codex',cwd:'D:/fixture/project',model:null,effort:null,mode:'readOnly',plan:false,title:'Keep this conversation',status:'idle',nativeSessionId:'codex-native',createdAt:1,updatedAt:1,hasContent:true,lastError:null,usage:{inputTokens:15,outputTokens:5,costUsd:null},activeTurnId:null,pendingApprovals:0};
 const attachment=(id)=>({id,name:id+'.txt',path:'fixture/'+id,mimeType:'text/plain',size:10});
 f.items=[{id:'old-user',kind:'user',text:'Remember the blue bridge.',attachments:[attachment('saved-document')]},{id:'old-answer',kind:'assistant',text:'The bridge is blue.'}].map((x,i)=>({...x,seq:i+1,createdAt:1,streaming:false}));
 f.pending=[attachment('draft-document')];f.savedDraft='Keep this unsent message';f.revision=1;
 f.emit=event=>{for(const cb of f.listeners)cb(event)};
 window.spalestudio={chatThreads:async(op,input)=>{f.calls.push({op,input});switch(op){
  case 'providers':return{ok:true,providers:f.providers};
  case 'get':return{ok:true,thread:{...f.thread,items:f.items,moreItems:false,draft:f.savedDraft,draftRevision:f.revision,draftAttachments:f.pending}};
  case 'list':return{ok:true,threads:[f.thread],more:false};
  case 'configure':{if(f.deferConfigure)await new Promise(r=>f.release=r);if(f.failConfigure)return{ok:false,error:'Fixture refused configuration'};if(f.thread.status==='running'||f.thread.status==='waiting')return{ok:false,error:'Turn still running'};if(input.provider&&input.provider!==f.thread.provider)f.thread.nativeSessionId=null;for(const key of ['provider','model','effort','mode','plan'])if(key in input)f.thread[key]=input[key];return{ok:true,thread:{...f.thread}};}
  case 'draft':f.savedDraft=input.draft;return{ok:true,draftRevision:++f.revision};
  default:throw Error('Unexpected fixture op '+op);
 }},onChatEvent:cb=>{f.listeners.add(cb);return()=>f.listeners.delete(cb)},onResourceUpdate:()=>()=>{},showConfirmDialog:async(...args)=>{f.confirmCalls.push(args);return f.confirm}};
 f.store=(await import(source.match(/from\s+["']([^"']*\/stores\/chat-store\.ts[^"']*)["']/)[1])).useChatStore;
 f.prefs=(await import(source.match(/from\s+["']([^"']*\/lib\/chat-preferences\.ts[^"']*)["']/)[1])).useChatPreferencesStore;f.prefs.getState().setScope('provider-switch-fixture');
 const {ChatPane}=await import('/components/chat/ChatPane.tsx');
 f.root=(dom.createRoot??dom.default?.createRoot)(document.getElementById('root'));
 f.mount=()=>{f.root.render(React.createElement(ChatPane,{threadId:f.thread.id}));return f.frames()};await f.mount();f.ready=true;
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


await until('window.__fixture?.ready&&document.querySelector("textarea")?.value==="Keep this unsent message"','saved chat loaded');
const choose=async(title)=>{await click('document.querySelector("[aria-label=Provider]")');await until('!!document.querySelector(".asg-menu-row")','provider menu');await client.evaluate('[...document.querySelectorAll(".asg-menu-row")].find(r=>r.querySelector(".asg-menu-row-title")?.textContent==='+JSON.stringify(title)+').click();__fixture.frames()')};
await check('saved conversation permits provider selection between turns','!document.querySelector("[aria-label=Provider]").disabled');
await client.evaluate('__fixture.beforeItems=JSON.stringify(__fixture.store.getState().items[__fixture.thread.id]);true');
await choose('OpenCode');await until('__fixture.store.getState().threads[__fixture.thread.id].provider==="opencode"','provider switch');
await check('provider switches on the same thread and retains read-only permissions','__fixture.thread.id==="switch-fixture"&&__fixture.thread.mode==="readOnly"&&__fixture.thread.nativeSessionId===null');
await check('all loaded messages, saved files and pending draft survive the switch','JSON.stringify(__fixture.store.getState().items[__fixture.thread.id])===__fixture.beforeItems&&document.querySelector("textarea").value==="Keep this unsent message"&&__fixture.store.getState().attachments[__fixture.thread.id][0].id==="draft-document"');
await choose('Antigravity');await until('__fixture.confirmCalls.length===1&&!document.querySelector("[aria-label=Provider]").disabled','permission choice');
await check('declining broader Antigravity permissions leaves provider and history unchanged','__fixture.thread.provider==="opencode"&&__fixture.thread.mode==="readOnly"&&JSON.stringify(__fixture.store.getState().items[__fixture.thread.id])===__fixture.beforeItems');
await client.evaluate('__fixture.confirm=true');await choose('Antigravity');await until('__fixture.thread.provider==="antigravity"','confirmed switch');
await check('explicit permission choice enables Antigravity without losing draft or files','__fixture.thread.mode==="acceptEdits"&&document.querySelector("textarea").value==="Keep this unsent message"&&document.body.textContent.includes("saved-document.txt")');
await click('document.querySelector("[aria-label=Permissions]")');await check('Antigravity permission wording does not promise unavailable approval cards','document.querySelector(".asg-menu").textContent.includes("Actions needing approval are declined")');await click('document.querySelector("[aria-label=Permissions]")');
await choose('Codex');await until('__fixture.thread.provider==="codex"','switch back');
await check('switching back uses a fresh native conversation and a safe supported mode','__fixture.thread.nativeSessionId===null&&__fixture.thread.mode==="readOnly"&&JSON.stringify(__fixture.store.getState().items[__fixture.thread.id])===__fixture.beforeItems');
await client.evaluate('__fixture.failConfigure=true');await choose('OpenCode');await until('!!__fixture.store.getState().errors[__fixture.thread.id]','failed switch surfaced');
await check('a refused switch retains the previous provider, text and attachments','__fixture.store.getState().threads[__fixture.thread.id].provider==="codex"&&document.querySelector("textarea").value==="Keep this unsent message"&&__fixture.store.getState().attachments[__fixture.thread.id].length===1');
await client.evaluate('__fixture.failConfigure=false;__fixture.deferConfigure=true');await choose('OpenCode');await until('typeof __fixture.release==="function"','pending native ACK');
await check('pending configuration disables duplicate switching and Send','document.querySelector("[aria-label=Provider]").disabled&&document.querySelector(".asg-send").disabled');
await client.evaluate('__fixture.deferConfigure=false;__fixture.release()');await until('__fixture.thread.provider==="opencode"&&!document.querySelector("[aria-label=Provider]").disabled','switch ACK');
await client.evaluate('__fixture.thread.status="running";__fixture.emit({type:"thread",thread:{...__fixture.thread}});__fixture.frames()');
await check('provider cannot change during a running turn','document.querySelector("[aria-label=Provider]").disabled');
await client.evaluate('__fixture.thread.status="idle";__fixture.emit({type:"thread",thread:{...__fixture.thread}});__fixture.root.render(null);__fixture.frames()');await client.evaluate('__fixture.mount()');await until('document.querySelector("textarea")?.value==="Keep this unsent message"','reopen pane');
await check('reopening the pane shows the selected provider and complete saved history','document.querySelector("[aria-label=Provider]").textContent.includes("OpenCode")&&document.body.textContent.includes("The bridge is blue.")&&document.body.textContent.includes("saved-document.txt")');
assert.deepEqual(results.errors,[]);
}
main().catch(error=>{results.failure=error.stack;process.exitCode=1;console.error(error.stack)}).finally(async()=>{
  if(client){try{results.parentBridgePreserved=await client.evaluate(`(()=>{const frame=document.getElementById(${JSON.stringify(frameId)});if(!frame)return false;const intact=window.spalestudio===frame.__parentBridge;frame.remove();return intact})()`,false);if(!results.parentBridgePreserved)throw Error('Parent bridge identity changed')}catch(error){results.cleanupError=String(error);process.exitCode=1}client.close()}
  fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({passed:results.checks.length,errors:results.errors,artifact,failure:results.failure,cleanupError:results.cleanupError,parentBridgePreserved:results.parentBridgePreserved}));
});
