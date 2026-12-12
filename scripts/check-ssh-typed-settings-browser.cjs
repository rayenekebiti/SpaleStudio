const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-ssh-typed-settings-'));
const wait=ms=>new Promise(r=>setTimeout(r,ms));let server,browser,ws,seq=0,checks=0;
const pending=new Map(),errors=[];
// The section as Settings shows it, with SpaleStudio's side played by a fixture that keeps every call it gets.
// Only names ever come to the interface: the fixture has no password to give, as the real one gives none.
const html=String.raw`<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><style>html,body,#root{margin:0}#root{width:760px;padding:16px}</style></head><body><div id="root"></div><script type="module">
import React from'react';import{createRoot}from'react-dom/client';
import'/styles/tokens.css';import'/styles/themes.css';import'/styles/global.css';import'/components/workspace/ssh-settings.css';
const f=window.__fixture={calls:[],kept:[],saved:{}};
window.spalestudio={
 saveSettings:async(partial)=>{f.calls.push('save '+JSON.stringify(partial));Object.assign(f.saved,partial);},
 sshTypedKept:async()=>{f.calls.push('kept');return[...f.kept];},
 sshTypedForget:async()=>{f.calls.push('forget');f.kept=[];return true;},
};
const{TypedPasswordsSection}=await import('/components/workspace/TypedPasswordsSection.tsx');
const{useSettingsStore}=await import('/stores/settings-store.ts');f.settings=useSettingsStore;
f.root=createRoot(document.getElementById('root'));f.again=(key)=>f.root.render(React.createElement(TypedPasswordsSection,{key}));f.again('first');
f.text=()=>document.querySelector('.sss-sec')?.textContent??'';
f.button=(label)=>[...document.querySelectorAll('.sss-sec button')].find(b=>b.textContent.trim()===label);
f.ready=true;
</script></body></html>`;
async function call(method,params={}){const id=++seq;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function evaluate(expression){const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}
async function frames(){await wait(120);}
async function check(name,expression){assert.equal(await evaluate(expression),true,name+': '+await evaluate('__fixture.text()+" | "+JSON.stringify(__fixture.calls)'));checks++;console.log('PASS '+name);}
async function shot(name){const result=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,name+'.png'),Buffer.from(result.data,'base64'));}
async function main(){
 const{createServer}=await import(pathToFileURL(path.join(root,'node_modules/vite/dist/node/index.js')).href);
 server=await createServer({configFile:path.join(root,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error',optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','lucide-react']},plugins:[{name:'ssh-typed-settings-page',configureServer(vite){vite.middlewares.use(async(req,res,next)=>{if(req.url!=='/__ssh-typed-settings.html')return next();try{res.setHeader('Content-Type','text/html');res.end(await vite.transformIndexHtml(req.url,html));}catch(e){next(e);}});}}]});await server.listen();
 const chrome=process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>fs.existsSync(p));assert(chrome,'Existing Chrome/Edge required');
 const profile=path.join(artifact,'profile');browser=spawn(chrome,['--headless=new','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--window-size=900,700','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});browser.stderr.on('data',data=>fs.appendFileSync(path.join(artifact,'chrome.log'),data));
 let target;for(let i=0;i<80&&!target;i++){try{const port=Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]);target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');}catch{}if(!target)await wait(100);}assert(target,'Isolated test browser target');
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});ws.onmessage=e=>{const p=JSON.parse(e.data);if(p.id){const a=pending.get(p.id);if(a){pending.delete(p.id);clearTimeout(a.timer);p.error?a.reject(Error(p.error.message)):a.resolve(p.result);}}else if(p.method==='Runtime.exceptionThrown')errors.push(p.params.exceptionDetails.exception?.description||p.params.exceptionDetails.text);};
 await call('Runtime.enable');await call('Page.enable');await call('Page.navigate',{url:server.resolvedUrls.local[0]+'__ssh-typed-settings.html'});for(let i=0;i<100;i++){if(await evaluate('!!window.__fixture?.ready&&!!document.querySelector(".sss-sec")'))break;await wait(80);}
 await check('It opens off and says a typed password is forgotten when its ssh ends','!document.querySelector(".sss-switch").checked&&__fixture.text().includes("Passwords typed in a terminal")&&__fixture.text().includes("is forgotten when that ssh ends")&&!__fixture.button("Forget")');
 await check('Off, it still says the terminal goes back into its ssh and waits at the question','__fixture.text().includes("After a restart the terminal goes back into its ssh and waits at the question for you.")');
 await shot('off');
 await evaluate('document.querySelector(".sss-switch").click()');await frames();
 await check('Turning it on saves the setting and says where the password is kept','__fixture.saved.sshKeepTyped===true&&document.querySelector(".sss-switch").checked&&__fixture.text().includes("protected for your Windows account")&&__fixture.text().includes("comes back into it by itself")');
 await check('Turning it on forgets nothing','!__fixture.calls.includes("forget")');
 await check('With nothing kept yet no list is shown','!__fixture.button("Forget")&&!__fixture.text().includes("Kept for")');
 await evaluate('__fixture.kept=["me@lab-pc"]');await wait(5400);
 await check('A password kept since is named by its user and computer, never shown','__fixture.text().includes("Kept for me@lab-pc.")&&!!__fixture.button("Forget")');
 await check('It says what is never kept','__fixture.text().includes("Passphrases, a jump host’s password and one-time codes are never kept.")');
 await shot('kept-one');
 await evaluate('__fixture.kept=["me@lab-pc","root@box-2"];__fixture.again("two")');await frames();
 await check('Several are counted and listed','__fixture.text().includes("Kept for 2 computers: me@lab-pc, root@box-2.")');
 await evaluate('__fixture.button("Forget").click()');await frames();
 await check('Forget asks SpaleStudio and the list goes','__fixture.calls.includes("forget")&&!__fixture.text().includes("Kept for")&&!__fixture.button("Forget")&&document.querySelector(".sss-switch").checked');
 await evaluate('__fixture.kept=["me@lab-pc"];__fixture.calls.length=0;__fixture.again("again")');await frames();
 await evaluate('document.querySelector(".sss-switch").click()');await frames();
 await check('Turning it off saves the setting and forgets what was kept at once','__fixture.saved.sshKeepTyped===false&&__fixture.calls.includes("forget")&&!document.querySelector(".sss-switch").checked&&!__fixture.text().includes("Kept for")');
 await check('Nothing in the section is drawn in the success green','(()=>{const probe=document.createElement("i");probe.style.color="var(--success)";document.body.append(probe);const green=getComputedStyle(probe).color;probe.remove();return [...document.querySelectorAll(".sss-sec, .sss-sec *")].every(el=>{const s=getComputedStyle(el);return s.color!==green&&s.backgroundColor!==green&&s.borderTopColor!==green;});})()');
 await evaluate('delete window.spalestudio.sshTypedKept;delete window.spalestudio.sshTypedForget;__fixture.again("older")');await frames();
 await check('An older native side still shows the switch and no list','!!document.querySelector(".sss-switch")&&!__fixture.button("Forget")');
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify({pass:true,checks,errors},null,2));console.log(checks+' typed password settings checks passed; '+artifact);
}
main().catch(e=>{fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify({pass:false,checks,error:String(e),errors},null,2));console.error(e);process.exitCode=1;}).finally(async()=>{try{if(ws?.readyState===1)await call('Browser.close');}catch{}ws?.close();if(browser&&browser.exitCode===null)browser.kill();await server?.close();});
