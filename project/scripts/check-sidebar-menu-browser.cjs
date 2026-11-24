
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),ts=require('typescript'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-sidebar-menu-')),baseline=process.argv.includes('--baseline');
let source=fs.readFileSync(path.join(repo,'src/renderer/components/layout/Sidebar.tsx'),'utf8');
if(baseline){assert.match(source,/onClose\(true\);\s*it\.onSelect\(\);/);source=source.replace(/onClose\(true\);\s*it\.onSelect\(\);/,'it.onSelect();\n                  onClose();');}
const ast=ts.createSourceFile('Sidebar.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let component,close;
function visit(n){if(ts.isVariableDeclaration(n)&&n.name.getText(ast)==='SidebarMenu')component='const '+n.getText(ast)+';';if(ts.isVariableDeclaration(n)&&n.name.getText(ast)==='closeMenu')close='const '+n.getText(ast)+';';ts.forEachChild(n,visit)}visit(ast);assert(component&&close);
const entry=[
"import React,{useState,useRef,useEffect,useCallback}from'react';import{createPortal}from'react-dom';import{createRoot}from'react-dom/client';",
"const WORKSPACE_ACCENTS=['#fff'],ARRANGE_CHOICES=[];const Check=()=>null,KindMark=()=>null;",
component,
"const f=window.f={events:[],renders:[]};",
"function Fixture(){const[menu,setMenu]=useState(null);const[exists,setExists]=useState(true);",
close,
"const items=exists?[{id:'close',label:'Cancel setup',onSelect:()=>{f.events.push('cancel');setExists(false)}}]:[{id:'rename',label:'Rename',onSelect:()=>f.events.push('wrong')},{id:'colour',label:'Change colour',onSelect(){}},{id:'close',label:'Close',onSelect(){}}];",
"f.open=()=>{setExists(true);setMenu({x:70,y:70})};f.remove=()=>setExists(false);f.menu=menu;",
"return <><button id='opener' onClick={f.open}>Menu</button><button id='outside'>Outside</button>{menu&&<SidebarMenu {...menu} items={items} leaving={menu.leaving} onClose={closeMenu}/>}</>}",
"createRoot(document.getElementById('root')).render(<Fixture/>);f.ready=true;",
"new MutationObserver(()=>f.renders.push([...document.querySelectorAll('[role=menu]')].map(e=>e.textContent).join(' '))).observe(document.body,{childList:true,subtree:true,characterData:true});",
].join('\n');
const html="<!doctype html><html><head><style>body{background:#111;color:#ddd;font-family:Arial}.sb-menu{position:fixed;background:#181818;border:1px solid #333;border-radius:8px;padding:4px}.sb-menu-item{display:block;color:inherit;background:none;border:0;padding:7px 12px}.sb-menu-overlay{position:fixed;inset:0}.sb-menu.is-leaving{opacity:0;transition:opacity .2s}</style></head><body><div id='root'></div><script type='module' src='/__fixture.tsx'></script></body></html>";
const errors=[],checks=[],protocol=[];let chromeStderr='';let server,browser,ws,call,evaluate;const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 fs.writeFileSync(path.join(artifact,'phase.txt'),'bundle');
 const bundled=await require('esbuild').build({stdin:{contents:entry,loader:'tsx',resolveDir:repo,sourcefile:'menu-fixture.tsx'},bundle:true,platform:'browser',format:'esm',write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"development"'}});
 const fixtureJs=bundled.outputFiles[0].text;
 server=require('node:http').createServer((req,res)=>{if(req.url==='/__fixture.tsx'){res.setHeader('Content-Type','text/javascript');res.end(fixtureJs)}else if(req.url==='/__menu.html'){res.setHeader('Content-Type','text/html');res.end(html)}else{res.statusCode=404;res.end()}});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 fs.writeFileSync(path.join(artifact,'phase.txt'),'browser');
 const profile=path.join(artifact,'profile');browser=spawn(process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync),['--headless=new','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-default-apps','--disable-sync','--disable-extensions','--disable-background-networking','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});browser.stderr.on('data',chunk=>{chromeStderr=(chromeStderr+chunk).slice(-24000)});let target;
 for(let n=0;n<100;n++){try{const port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');if(target)break}catch{}await delay(80)}assert(target);
 ws=new WebSocket(target.webSocketDebuggerUrl);let seq=0;const pending=new Map();
 ws.onmessage=e=>{const m=JSON.parse(e.data);protocol.push({at:Date.now(),received:m.id??m.method});fs.writeFileSync(path.join(artifact,'protocol.json'),JSON.stringify(protocol));if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)};
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('CDP socket open timeout')),15000);ws.onopen=()=>{clearTimeout(timer);resolve()};ws.onerror=e=>{clearTimeout(timer);reject(Error('CDP socket error '+e.message))}});
 call=(method,params={},timeout=15000)=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},timeout);pending.set(id,{resolve,reject,timer});protocol.push({at:Date.now(),sent:method,id});fs.writeFileSync(path.join(artifact,'protocol.json'),JSON.stringify(protocol));ws.send(JSON.stringify({id,method,params}))});
 evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value};
 await call('Runtime.enable',{},45000);await call('Page.enable',{},45000);await call('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/__menu.html'});
 for(let i=0;i<100&&!await evaluate('!!window.f?.ready');i++)await delay(80);assert(await evaluate('!!window.f?.ready'));
 async function check(name,expr){assert.equal(await evaluate(expr),true,name);checks.push(name);}
 await evaluate('document.getElementById("opener").click()');await delay(70);await check('Real menu opens with only exact Cancel setup action','document.querySelector("[role=menu]").textContent==="Cancel setup"');
 await evaluate('f.renders=[];document.querySelector("[role=menuitem]").click()');await delay(30);
 if(baseline){await check('Baseline cancel flashes unrelated Rename menu during exit','f.renders.some(text=>text.includes("Rename")&&text.includes("Change colour"))');return;}
 await check('Cancel retires menu before row mutation can show another row','!document.querySelector("[role=menu]")&&!f.renders.some(text=>text.includes("Rename"))&&f.events.join()==="cancel"');
 await delay(230);await check('No delayed orphan menu reappears','!document.querySelector("[role=menu]")');
 await evaluate('document.getElementById("opener").click()');await delay(40);await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await delay(35);
 await check('Keyboard Enter cancels once without morphing the menu','!document.querySelector("[role=menu]")&&f.events.length===2');
 await evaluate('f.open()');await delay(40);await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await delay(230);await check('Escape closes without invoking Cancel','!document.querySelector("[role=menu]")&&f.events.length===2');
 await evaluate('f.open()');await delay(40);await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await delay(20);await evaluate('f.open()');await delay(240);await check('A previous exit timer cannot close a freshly opened menu','!!document.querySelector("[role=menu]")&&!f.menu.leaving');
 await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});await evaluate('document.querySelector("[role=menuitem]").click()');await delay(30);await check('Reduced motion also removes action menu immediately','!document.querySelector("[role=menu]")&&f.events.length===3');assert.deepEqual(errors,[]);
}
main().catch(e=>{errors.push(e.stack);console.error(e);process.exitCode=1}).finally(async()=>{if(call)try{await call('Browser.close')}catch{}ws?.close();if(browser){for(let n=0;n<30&&browser.exitCode===null;n++)await delay(100);if(browser.exitCode===null)browser.kill()}if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify({checks,errors,baseline,protocol,chromeStderr},null,2));console.log(JSON.stringify({checks:checks.length,errors,baseline,artifact}))});
