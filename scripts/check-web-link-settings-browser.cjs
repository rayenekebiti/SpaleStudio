const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-web-link-settings-'));
const wait=ms=>new Promise(r=>setTimeout(r,ms));let server,browser,ws,seq=0,checks=0;
const pending=new Map(),errors=[];
// The section as Settings shows it, with SpaleStudio's side played by a fixture that keeps every call it gets.
const html=String.raw`<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><style>html,body,#root{margin:0}#root{width:760px;padding:16px}</style></head><body><div id="root"></div><script type="module">
import React from'react';import{createRoot}from'react-dom/client';
import'/styles/tokens.css';import'/styles/themes.css';import'/styles/global.css';import'/components/workspace/ssh-settings.css';
const KEY='ab'.repeat(32),NEW='cd'.repeat(32);
const f=window.__fixture={calls:[],state:{on:false,running:false,port:null,link:null,pages:0,error:null},fail:null};
const status=()=>({...f.state});
const live=(key)=>({on:true,running:true,port:47660,link:'http://127.0.0.1:47660/#k='+key,pages:f.state.pages,error:null});
window.spalestudio={
 webLinkStatus:async()=>{f.calls.push('status');return status();},
 webLinkSet:async(on)=>{f.calls.push('set '+on);if(f.fail)throw new Error(f.fail);f.state=on?live(KEY):{...f.state,on:false,running:false,port:null,link:null,pages:0};return status();},
 webLinkNewKey:async()=>{f.calls.push('new key');f.state=live(NEW);return status();},
 clipboardWriteText:(text)=>{f.calls.push('copy '+text);},
 openExternalUrl:async(url)=>{f.calls.push('open '+url);return true;},
};
const{WebLinkSection}=await import('/components/workspace/WebLinkSection.tsx');
f.root=createRoot(document.getElementById('root'));f.again=(key)=>f.root.render(React.createElement(WebLinkSection,{key}));f.again('first');
f.text=()=>document.querySelector('.sss-sec')?.textContent??'';
f.button=(label)=>[...document.querySelectorAll('.sss-sec button')].find(b=>b.textContent.trim()===label);
f.code=()=>[...document.querySelectorAll('.sss-sec code')].map(c=>c.textContent);
f.ready=true;
</script></body></html>`;
async function call(method,params={}){const id=++seq;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function evaluate(expression){const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}
async function frames(){await wait(120);}
async function check(name,expression){assert.equal(await evaluate(expression),true,name+': '+await evaluate('__fixture.text()+" | "+JSON.stringify(__fixture.calls)'));checks++;console.log('PASS '+name);}
async function shot(name){const result=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,name+'.png'),Buffer.from(result.data,'base64'));}
async function main(){
 const{createServer}=await import(pathToFileURL(path.join(root,'node_modules/vite/dist/node/index.js')).href);
 server=await createServer({configFile:path.join(root,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error',optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','lucide-react']},plugins:[{name:'web-link-settings-page',configureServer(vite){vite.middlewares.use(async(req,res,next)=>{if(req.url!=='/__web-link-settings.html')return next();try{res.setHeader('Content-Type','text/html');res.end(await vite.transformIndexHtml(req.url,html));}catch(e){next(e);}});}}]});await server.listen();
 const chrome=process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>fs.existsSync(p));assert(chrome,'Existing Chrome/Edge required');
 const profile=path.join(artifact,'profile');browser=spawn(chrome,['--headless=new','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--window-size=900,700','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});browser.stderr.on('data',data=>fs.appendFileSync(path.join(artifact,'chrome.log'),data));
 let target;for(let i=0;i<80&&!target;i++){try{const port=Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]);target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');}catch{}if(!target)await wait(100);}assert(target,'Isolated test browser target');
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});ws.onmessage=e=>{const p=JSON.parse(e.data);if(p.id){const a=pending.get(p.id);if(a){pending.delete(p.id);clearTimeout(a.timer);p.error?a.reject(Error(p.error.message)):a.resolve(p.result);}}else if(p.method==='Runtime.exceptionThrown')errors.push(p.params.exceptionDetails.exception?.description||p.params.exceptionDetails.text);};
 await call('Runtime.enable');await call('Page.enable');await call('Page.navigate',{url:server.resolvedUrls.local[0]+'__web-link-settings.html'});for(let i=0;i<100;i++){if(await evaluate('!!window.__fixture?.ready&&!!document.querySelector(".sss-sec")'))break;await wait(80);}
 await check('The section opens off, says nothing listens and shows no link','!document.querySelector(".sss-switch").checked&&__fixture.text().includes("Open SpaleStudio in a browser")&&__fixture.text().includes("Nothing listens while this is off.")&&__fixture.code().length===0&&!__fixture.button("Copy")');
 await shot('off');
 await evaluate('document.querySelector(".sss-switch").click()');await frames();
 const link='http://127.0.0.1:47660/#k='+'ab'.repeat(32);
 await check('Turning it on asks SpaleStudio and shows the link with its key','__fixture.calls.includes("set true")&&document.querySelector(".sss-switch").checked&&__fixture.code()[0]==='+JSON.stringify(link)+'&&document.querySelector(".sss-sec code").title==='+JSON.stringify(link));
 await check('It says anyone with the link can do what the owner can, and to keep it like a password','__fixture.text().includes("Anyone with the link can do what you can do in SpaleStudio. Keep it like a password.")');
 await check('It says how to reach it from another computer, with the port it really listens on','__fixture.text().includes("The link works on this computer. On another one, forward its port with ssh first")&&__fixture.code()[1]==="ssh -N -L 47660:127.0.0.1:47660 <you>@<this computer>"');
 await check('The number of pages connected is shown','document.querySelector(".sss-meta")?.textContent==="No page is open."');
 await shot('on');
 await evaluate('__fixture.button("Copy").click()');await frames();
 await check('Copy puts the whole link on the clipboard and says so','__fixture.calls.includes("copy '+link+'")&&!!__fixture.button("Copied")');
 await evaluate('__fixture.button("Open").click()');await frames();
 await check('Open hands the link to the browser','__fixture.calls.includes("open '+link+'")');
 await evaluate('__fixture.state.pages=2');await wait(3400);
 await check('The count follows pages that come and go while the section is open','document.querySelector(".sss-meta")?.textContent==="2 pages are open."');
 await evaluate('__fixture.button("New link").click()');await frames();
 await check('New link asks for a new key and shows the new link','__fixture.calls.includes("new key")&&__fixture.code()[0]==="http://127.0.0.1:47660/#k='+'cd'.repeat(32)+'"');
 await evaluate('document.querySelector(".sss-switch").click()');await frames();
 await check('Turning it off hides the link and the count','__fixture.calls.includes("set false")&&!document.querySelector(".sss-switch").checked&&__fixture.code().length===0&&!document.querySelector(".sss-meta")');
 await evaluate('__fixture.fail="Ports 47657 to 47677 are all taken on this computer, so web access could not start.";document.querySelector(".sss-switch").click()');await frames();
 await check('A refusal from SpaleStudio is shown as its own sentence','document.querySelector(".sss-sec .sss-error")?.textContent==="Ports 47657 to 47677 are all taken on this computer, so web access could not start."&&!document.querySelector(".sss-switch").checked');
 await evaluate('__fixture.fail=null;__fixture.state={on:true,running:false,port:null,link:null,pages:0,error:"Ports 47657 to 47677 are all taken on this computer, so web access could not start."};__fixture.again("left-on")');await frames();
 await check('Left on but not listening, the switch stays on, the reason is shown and no link is offered','document.querySelector(".sss-switch").checked&&document.querySelector(".sss-sec .sss-error")?.textContent.startsWith("Ports 47657 to 47677")&&__fixture.code().length===0');
 await check('Nothing in the section is drawn in the success green','(()=>{const probe=document.createElement("i");probe.style.color="var(--success)";document.body.append(probe);const green=getComputedStyle(probe).color;probe.remove();return [...document.querySelectorAll(".sss-sec, .sss-sec *")].every(el=>{const s=getComputedStyle(el);return s.color!==green&&s.backgroundColor!==green&&s.borderTopColor!==green;});})()');
 await evaluate('delete window.spalestudio.webLinkStatus;__fixture.again("older")');await frames();
 await check('A SpaleStudio without web access shows no section','!document.querySelector(".sss-sec")');
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify({pass:true,checks,errors},null,2));console.log(checks+' web link settings checks passed; '+artifact);
}
main().catch(e=>{fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify({pass:false,checks,error:String(e),errors},null,2));console.error(e);process.exitCode=1;}).finally(async()=>{try{if(ws?.readyState===1)await call('Browser.close');}catch{}ws?.close();if(browser&&browser.exitCode===null)browser.kill();await server?.close();});
