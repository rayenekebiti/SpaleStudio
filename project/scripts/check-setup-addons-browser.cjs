const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-setup-addons-'));
const results={checks:[],errors:[],artifact,mode:'existing-dev-webview-isolated-iframe'};
const cdpPort=Number(process.argv.find(arg=>arg.startsWith('--cdp-port='))?.split('=')[1]||9333);
const frameId='setup-addons-fixture-'+Date.now();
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
async function until(expression,label){for(let i=0;i<125;i++){if(await client.evaluate('(()=>{if(window.__setupFixtureError)throw Error(window.__setupFixtureError);return ('+expression+')})()'))return;await delay(80)}throw Error('Timeout '+label+' '+results.errors.join('\n'))}
async function check(name,expression){await client.evaluate('__fixture.frames()');assert.equal(await client.evaluate(expression),true,name);results.checks.push(name);console.log('PASS '+name)}
async function click(expression){await client.evaluate('('+expression+').click();__fixture.frames()')}
async function resize(width,height){await client.evaluate(`(()=>{const frame=document.getElementById(${JSON.stringify(frameId)});frame.style.width=${JSON.stringify(width+'px')};frame.style.height=${JSON.stringify(height+'px')}})()`,false);await client.evaluate('__fixture.frames()')}
async function recordLayout(name){const layout=await client.evaluate(`({width:innerWidth,height:innerHeight,rows:[...document.querySelectorAll('.setup-addons-row')].map(row=>({name:row.querySelector('.setup-addons-name').textContent,rowWidth:row.getBoundingClientRect().width,bodyWidth:row.querySelector('.setup-addons-body').getBoundingClientRect().width}))})`);fs.writeFileSync(path.join(artifact,name+'.json'),JSON.stringify(layout,null,2))}
async function checkHookWidths(label){await check(label,`(()=>{const rows=[...document.querySelectorAll('.setup-addons-row')];return rows.length>0&&rows.every(row=>{const body=row.querySelector('.setup-addons-body'),name=row.querySelector('.setup-addons-name'),box=row.querySelector('input'),rowRect=row.getBoundingClientRect(),bodyRect=body.getBoundingClientRect(),nameRect=name.getBoundingClientRect(),style=getComputedStyle(row),available=rowRect.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-box.getBoundingClientRect().width-parseFloat(style.columnGap);const text=[...name.childNodes].find(node=>node.nodeType===Node.TEXT_NODE&&node.textContent.trim());if(!text)return false;const range=document.createRange();range.selectNodeContents(text);const lines=[...range.getClientRects()];return bodyRect.width>=available-2&&bodyRect.width>=200&&nameRect.right<=bodyRect.right+1&&body.scrollWidth<=body.clientWidth+1&&lines.length===1})})()`)}

async function bootFixture(){
  const storage=new Map();const memoryStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key),clear:()=>storage.clear(),key:index=>[...storage.keys()][index]??null,get length(){return storage.size}};
  Object.defineProperty(window,'localStorage',{value:memoryStorage,configurable:true});
  Object.defineProperty(window,'sessionStorage',{value:memoryStorage,configurable:true});
  const originalFetch=window.fetch.bind(window);
  window.fetch=(input,init)=>{const url=new URL(typeof input==='string'?input:input.url,document.baseURI);if(url.origin!==location.origin&&url.origin!==new URL(document.baseURI).origin)throw Error('Fixture forbids external requests');if(init?.method&&init.method!=='GET')throw Error('Fixture forbids writes');return originalFetch(input,init)};
  const refresh=(await import('/@react-refresh')).default;
  refresh.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
  const [wizardSource,pickerSource]=await Promise.all([fetch('/components/modals/SetupWizard.tsx').then(r=>r.text()),fetch('/components/common/FolderPicker.tsx').then(r=>r.text())]);
  const reactUrl=wizardSource.match(/from\s+["']([^"']*\/react\.js[^"']*)["']/)?.[1],domUrl=pickerSource.match(/from\s+["']([^"']*react-dom_client\.js[^"']*)["']/)?.[1];
  if(!reactUrl||!domUrl)throw Error('Could not resolve live Vite React modules');const sharedFs=wizardSource.match(/["'](\/@fs\/[^"']*?\/src\/shared\/)/)?.[1];if(!sharedFs)throw Error('Could not resolve the live Vite path of src/shared');
  const [react,dom,addons,plan]=await Promise.all([import(reactUrl),import(domUrl),import(sharedFs+'addons.ts'),import(sharedFs+'setup-plan.ts')]);
  const React=react.default,createRoot=dom.createRoot??dom.default?.createRoot,{HOOK_ADDONS,HOOK_BUNDLE_REVISION}=addons,{setupCatalog}=plan;
  await Promise.all(['/styles/tokens.css','/styles/themes.css','/styles/global.css','/styles/components.css','/styles/primitives.css'].map(url=>import(url)));
const f=window.__fixture={calls:[],events:[],seen:0,closed:0,key:0};f.catalog=setupCatalog('win32');f.frames=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
f.configure=(options={})=>{f.calls=[];f.events=[];f.invalid=!!options.invalid;f.offline=options.offline!==false;f.missing=new Set(options.missing||[]);f.fail=options.fail||null;f.unverified=options.unverified||null;f.listener=options.listener!==false;f.afterInstall=false;f.installGate=null;f.verifyGate=null;f.removeGate=null;f.states=Object.fromEntries(HOOK_ADDONS.map(r=>[r.id,'current']));Object.assign(f.states,options.states||{claude:'missing'})};f.configure();
f.status=()=>{f.events.push('status');return{schema:1,bundleRevision:HOOK_BUNDLE_REVISION,available:true,nodeAvailable:!f.missing.has('node'),listener:{listening:f.listener},providers:HOOK_ADDONS.map(row=>({...row,capabilities:[...row.capabilities],cliAvailable:!f.missing.has('cli:'+row.id),configuration:f.states[row.id],state:f.missing.has('cli:'+row.id)?'provider-missing':f.states[row.id]}))}};
const bridge={setupDetect:async()=>({platform:'win32',online:!f.offline,detected:f.catalog.map(r=>({id:r.id,installed:!f.missing.has(r.id),status:f.missing.has(r.id)?"missing":"installed"})),locations:{androidSdk:'C:/fixture/sdk'},pathProblems:[]}),setupMarkShown:async()=>{f.seen++},onSetupProgress:()=>()=>{},setupCancel:async()=>{},setupRun:async ids=>{if(ids.some(id=>id.startsWith('cli:')))throw Error('CLI must use the isolated runner adapter, not native setupRun');f.events.push('tools');f.calls.push({action:'tools',ids,route:'fixture-native'});const outcomes=[];for(const id of ids){if(f.missing.delete(id))outcomes.push({id,name:f.catalog.find(r=>r.id===id)?.name||id,ok:true})}return{outcomes}},
addonsHooksStatus:async()=>{if(f.afterInstall&&f.verifyGate)await f.verifyGate;return f.invalid?null:f.status()},addonsHooksInstall:async id=>{f.events.push('hook:'+id);f.calls.push({action:'hook',id});if(f.installGate)await f.installGate;if(f.fail===id)return{ok:false,error:'Fixture hook failed; existing settings retained.'};if(f.unverified!==id)f.states[id]='current';f.listener=true;f.afterInstall=true;return{ok:true}},addonsHooksUninstall:async id=>{f.calls.push({action:'remove',id});if(f.removeGate)await f.removeGate;f.states[id]='missing';return{ok:true}},clipboardWriteText:async()=>{},browserSetVisible:async()=>{}};
Object.defineProperty(window,'spalestudio',{value:new Proxy(bridge,{get:(target,key)=>key in target?target[key]:typeof key==='string'&&key.startsWith('on')?()=>()=>{}:undefined}),configurable:true});
const serviceUrl=wizardSource.match(/from\s+["']([^"']*\/lib\/addons\/service\.ts[^"']*)["']/)?.[1];if(!serviceUrl)throw Error('Could not resolve wizard addon service');f.service=await import(serviceUrl);
const runnerUrl=wizardSource.match(/from\s+["']([^"']*\/lib\/run-setup-tools\.ts[^"']*)["']/)?.[1];
if(!runnerUrl)throw Error('Could not resolve wizard setup runner');
const sequenceUrl=new URL(sharedFs+'setup-runner.ts',document.baseURI).href;
const runnerFixture=URL.createObjectURL(new Blob([`
  import { runSetupToolSequence } from ${JSON.stringify(sequenceUrl)};
  export const runSetupTools=(items,options)=>runSetupToolSequence(items,{
    cancelled:options.cancelled,progress:options.progress,
    installCli:async(cli,progress)=>{
      const f=window.__fixture,id='cli:'+cli.id;
      f.events.push('tools');f.calls.push({action:'tools',ids:[id],route:'fixture-cli'});
      progress(0,'Fixture install');f.missing.delete(id);progress(100,'Fixture verified');
    },
    installNative:async id=>{
      const result=await window.spalestudio.setupRun([id]);
      const outcome=result.outcomes.find(row=>row.id===id);
      return {success:outcome?.ok===true,error:outcome?.error||(!outcome?'Missing fixture outcome':undefined)};
    }
  });
`],{type:'text/javascript'}));
let runnerReplacements=0;
const isolatedWizard=wizardSource.replace(/(\b(?:from\s*|import\s*)["'])(\/[^"']+)(["'])/g,(_,prefix,url,suffix)=>{
  if(url===runnerUrl){runnerReplacements++;return prefix+runnerFixture+suffix}
  return prefix+new URL(url,document.baseURI).href+suffix;
});
if(runnerReplacements!==1){URL.revokeObjectURL(runnerFixture);throw Error('Expected exactly one setup runner import')}
const wizardFixture=URL.createObjectURL(new Blob([isolatedWizard],{type:'text/javascript'}));
let SetupWizard;
try{({SetupWizard}=await import(wizardFixture))}finally{URL.revokeObjectURL(wizardFixture);URL.revokeObjectURL(runnerFixture)}
f.root=createRoot(document.getElementById('root'));f.mount=async(options={})=>{f.configure(options);await f.service.loadHookAddons();f.root.render(React.createElement(SetupWizard,{key:++f.key,firstRun:true,onClose:()=>{f.closed++}}));await f.frames()};await f.mount();f.ready=true;

}

async function main(){
  assert(Number.isInteger(cdpPort)&&cdpPort>0&&cdpPort<65536,'Invalid CDP port');
  const targets=await(await fetch('http://127.0.0.1:'+cdpPort+'/json/list')).json();
  const matches=targets.filter(target=>{try{return target.type==='page'&&['http://localhost:5180','http://127.0.0.1:5180'].includes(new URL(target.url).origin)}catch{return false}});
  assert.equal(matches.length,1,'Expected exactly one existing Studio development WebView');
  client=await connect(matches[0]);await client.call('Runtime.enable');await client.call('Page.enable');
  await client.call('Page.setBypassCSP',{enabled:true});
  const fixtureHtml='<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><base href="'+new URL(matches[0].url).origin+'/"><style>html,body,#root{width:100%;height:100%;margin:0}#root{background:var(--bg-primary)}</style></head><body><div id="root"></div></body></html>';
  await client.evaluate(`(()=>{if(document.getElementById(${JSON.stringify(frameId)}))throw Error('Fixture exists');const frame=document.createElement('iframe');frame.id=frame.name=${JSON.stringify(frameId)};frame.setAttribute('aria-hidden','true');frame.tabIndex=-1;frame.style.cssText='position:fixed;left:-10000px;top:0;width:900px;height:700px;border:0;opacity:0;pointer-events:none';frame.__parentBridge=window.spalestudio;frame.srcdoc=${JSON.stringify(fixtureHtml)};document.body.appendChild(frame)})()`,false);
  for(let attempt=0;attempt<100&&!contextId;attempt++){
    const tree=await client.call('Page.getFrameTree'),frames=[];
    const visit=node=>{frames.push(node.frame);for(const child of node.childFrames||[])visit(child)};visit(tree.frameTree);
    const frame=frames.find(frame=>frame.name===frameId);
    contextId=[...client.contexts.values()].find(context=>context.auxData?.frameId===frame?.id&&context.auxData?.isDefault)?.id;
    if(!contextId)await delay(50);
  }
  assert(contextId,'Fixture execution context unavailable');
  await client.call('Runtime.evaluate',{expression:'('+bootFixture.toString()+')().catch(error=>{window.__setupFixtureError=error.stack||String(error)})',contextId,awaitPromise:false});
await until('window.__fixture?.ready&&!!document.querySelector(".setup-foot .btn-primary")','setup Tools');
const primary=()=>click('document.querySelector(".setup-foot .btn-primary")');
const active='.setup-content';
const hook=name=>'[...document.querySelectorAll("'+active+' .setup-addons-row")].find(n=>n.querySelector(".setup-addons-name").textContent.startsWith('+JSON.stringify(name)+'))';
async function step(name){await until('document.querySelector(".setup-tabs .setup-tab.is-current")?.textContent==='+JSON.stringify(name),'step '+name);await delay(260)}
async function addons(){await step('Tools');await until('!document.querySelector(".setup-refresh").disabled','settled detection');await primary();await step('Integrations');await until('!!document.querySelector("'+active+' .setup-addons")','addons step')}
async function review(){await primary();await step('Android');await primary();await step('Review')}
await check('first-run opens Tools without install or mark-seen side effects','__fixture.calls.length===0&&__fixture.seen===0&&document.querySelector(".setup-tabs .setup-tab.is-current").textContent==="Tools"');
await addons();await check('actual wizard reaches Integrations with ready and missing installed agents','('+hook('Codex')+').querySelector("input").disabled&&('+hook('Codex')+').textContent.includes("Installed")&&('+hook('Claude Code')+').querySelector("input").checked&&!('+hook('Claude Code')+').querySelector("input").disabled');
await click('('+hook('Claude Code')+').querySelector("input")');await check('deselecting a hook explains lost precise Focus activity without mutation','('+hook('Claude Code')+').textContent.includes("Focus cannot follow precise file activity")&&__fixture.calls.length===0&&__fixture.seen===0');
await checkHookWidths('desktop hook names stay on one line and bodies fill available row width');await recordLayout('setup-addons-dark');await client.evaluate('document.documentElement.dataset.theme="light"');await resize(640,700);await checkHookWidths('640px hook names remain readable and bodies fill available row width');await recordLayout('setup-addons-light-narrow');await check('narrow light setup fits and its footer stays reachable','document.documentElement.scrollWidth<=640&&document.querySelector(".setup-foot").getBoundingClientRect().bottom<=700&&document.querySelector(".setup-foot .btn-primary").getBoundingClientRect().right<=640');
await click('('+hook('Claude Code')+').querySelector("input")');await review();await check('offline review offers local hook installation without downloading tools','document.querySelector(".setup-foot .btn-primary").textContent.trim()==="Install selected"&&__fixture.calls.length===0');
await client.evaluate('void(__fixture.installGate=new Promise(r=>__fixture.releaseInstall=r))');await primary();await until('__fixture.calls.some(c=>c.action==="hook")','explicit hook call');await check('install remains pending and no setup download runs for offline hooks-only selection','__fixture.calls.length===1&&__fixture.calls[0].action==="hook"&&document.querySelector(".setup-tabs .setup-tab.is-current").textContent==="Install"&&__fixture.service.getHookAddonSnapshot().providers.find(r=>r.id==="claude").configuration==="missing"');await client.evaluate('__fixture.releaseInstall();__fixture.installGate=null');await step('Done');await check('offline hook success is verified before showing Installed','document.querySelector("'+active+' .setup-outcome").textContent.includes("ready")&&!document.querySelector("'+active+' .setup-outcome--bad")&&__fixture.service.getHookAddonSnapshot().providers.find(r=>r.id==="claude").configuration==="current"');
await primary();await check('Done records completion only on the explicit button','__fixture.seen===1&&__fixture.closed===1');
await client.evaluate('__fixture.mount()');await step('Tools');await click('[...document.querySelectorAll(".setup-foot button")].find(b=>b.textContent==="Skip for now")');await check('Skip marks setup seen without installing tools or hooks','__fixture.calls.length===0&&__fixture.seen===2&&__fixture.closed===2');
await client.evaluate('__fixture.mount({offline:false,missing:["cli:opencode"],states:{opencode:"missing"}})');await step('Tools');await until('!document.querySelector(".setup-refresh").disabled','settled detection');
await until('[...document.querySelectorAll("'+active+' .setup-item")].some(n=>n.querySelector(".setup-item-name").textContent.startsWith("OpenCode"))','OpenCode tool');const openCode='[...document.querySelectorAll("'+active+' .setup-item")].find(n=>n.querySelector(".setup-item-name").textContent.startsWith("OpenCode"))';await client.evaluate('if(!('+openCode+').querySelector("input").checked)('+openCode+').querySelector("input").click()');await primary();await step('Integrations');await check('selected missing CLI exposes its hook for after agent installation','('+hook('OpenCode')+').textContent.includes("After agent install")&&('+hook('OpenCode')+').querySelector("input").checked&&__fixture.calls.length===0');await review();await check('individual hook install waits for its selected CLI prerequisite','document.querySelector("[data-hook-id=opencode] .setup-hook-action").disabled&&document.querySelector("[data-hook-id=opencode]").textContent.includes("Included after OpenCode is installed.")&&document.querySelector("[data-hook-id=opencode] .setup-hook-action").title==="Install OpenCode first."&&document.querySelector("[data-hook-id=opencode] .setup-hook-select").checked&&__fixture.calls.length===0');await primary();await step('Done');await check('new CLI finishes then fresh native status is read before enabling its hook','__fixture.calls[0].action==="tools"&&__fixture.calls[0].ids.includes("cli:opencode")&&__fixture.calls[0].route==="fixture-cli"&&__fixture.calls[1].id==="opencode"&&__fixture.events.slice(__fixture.events.indexOf("tools")+1,__fixture.events.indexOf("hook:opencode")).includes("status")&&document.querySelectorAll("'+active+' .setup-outcome").length===2&&!document.querySelector("'+active+' .setup-outcome--bad")');
await client.evaluate('__fixture.mount({states:{claude:"missing",codex:"missing"},fail:"codex"})');await addons();await review();await primary();await step('Done');await check('partial hook failure preserves the successful result and shows the exact failed outcome','document.querySelectorAll("'+active+' .setup-outcome").length===2&&document.querySelectorAll("'+active+' .setup-outcome--bad").length===1&&document.querySelector("'+active+' .setup-outcome--bad").textContent.includes("Fixture hook failed")&&__fixture.service.getHookAddonSnapshot().providers.find(r=>r.id==="codex").configuration==="missing"');
await client.evaluate('__fixture.mount()');await addons();
await client.evaluate('__fixture.states.claude="current";window.dispatchEvent(new Event("focus"))');
await until('('+hook('Claude Code')+').textContent.includes("Installed")&&('+hook('Claude Code')+').querySelector("input").disabled','external hook status after focus');
await check('focus refresh reflects externally installed hooks without native mutation','__fixture.calls.length===0');
await client.evaluate('__fixture.states.codex="missing"');
await click('[...document.querySelectorAll(".setup-tabs .setup-tab")].find(button=>button.textContent.trim()==="Review")');await step('Review');
await until('[...document.querySelectorAll(".setup-plan-row--hook")].some(row=>row.textContent.includes("Codex"))','fresh hook status on Review');
await check('Review refresh adds externally missing hook to the explicit plan without installing','__fixture.calls.length===0');

const reviewRow=id=>'document.querySelector('+JSON.stringify('[data-hook-id="'+id+'"]')+')';
await client.evaluate('__fixture.mount({states:{claude:"missing",codex:"missing"}})');await addons();await review();
await check('Review shows both selected hooks','('+reviewRow('claude')+').querySelector(".setup-hook-select").checked&&('+reviewRow('codex')+').querySelector(".setup-hook-select").checked&&__fixture.calls.length===0');
await click('('+reviewRow('claude')+').querySelector(".setup-hook-select")');
await check('Review deselection preserves the other hook and performs no mutation','!('+reviewRow('claude')+').querySelector(".setup-hook-select").checked&&('+reviewRow('codex')+').querySelector(".setup-hook-select").checked&&__fixture.calls.length===0');
await click('[...document.querySelectorAll(".setup-tabs .setup-tab")].find(button=>button.textContent.trim()==="Integrations")');await step('Integrations');
await check('Review selection is synchronized into Integrations','!('+hook('Claude Code')+').querySelector("input").checked&&('+hook('Codex')+').querySelector("input").checked&&__fixture.calls.length===0');
await click('('+hook('Claude Code')+').querySelector("input")');
await click('[...document.querySelectorAll(".setup-tabs .setup-tab")].find(button=>button.textContent.trim()==="Review")');await step('Review');
await check('Integrations reselection is synchronized into Review','('+reviewRow('claude')+').querySelector(".setup-hook-select").checked&&('+reviewRow('codex')+').querySelector(".setup-hook-select").checked&&__fixture.calls.length===0');
await client.evaluate('void(__fixture.installGate=new Promise(r=>__fixture.releaseInstall=r));void(__fixture.verifyGate=new Promise(r=>__fixture.releaseVerify=r))');
await click('('+reviewRow('claude')+').querySelector(".setup-hook-action")');
await until('__fixture.calls.some(call=>call.action==="hook")','single row install');
await check('Install now mutates only its hook and displays honest 0 percent while native install is pending','__fixture.calls.length===1&&__fixture.calls[0].id==="claude"&&('+reviewRow('claude')+').textContent.includes("0%")&&('+reviewRow('claude')+').querySelector("[role=progressbar]").getAttribute("aria-valuenow")==="0"&&document.querySelector(".setup-foot .btn-primary").disabled&&document.querySelector(".setup-refresh").disabled&&('+reviewRow('codex')+').querySelector("button").disabled');
await delay(500);await check('local installation percentage does not advance on a timer','('+reviewRow('claude')+').querySelector("[role=progressbar]").getAttribute("aria-valuenow")==="0"');
await client.evaluate('__fixture.releaseInstall();__fixture.installGate=null');
await until('('+reviewRow('claude')+').textContent.includes("Verifying")','row verification phase');
await check('50 percent begins after native success and waits for fresh verification','('+reviewRow('claude')+').querySelector("[role=progressbar]").getAttribute("aria-valuenow")==="50"&&!('+reviewRow('claude')+').textContent.includes("Installed")&&!('+reviewRow('claude')+').querySelector(".setup-hook-remove")');
await client.evaluate('__fixture.releaseVerify();__fixture.verifyGate=null');
await until('!!('+reviewRow('claude')+').querySelector(".setup-hook-remove")','verified installed row');
await check('verified hook remains visible as 100 percent Installed with Remove and preserves another selection','('+reviewRow('claude')+').textContent.includes("100%")&&('+reviewRow('claude')+').textContent.includes("Installed")&&!('+reviewRow('claude')+').querySelector(".setup-hook-remove").disabled&&('+reviewRow('codex')+').textContent.includes("Install now")&&!('+reviewRow('codex')+').querySelector("button").disabled&&document.querySelector(".setup-foot .btn-primary").textContent.includes("Install selected")');
await click('('+reviewRow('claude')+').querySelector(".setup-hook-remove")');
await until('!!document.querySelector("dialog[open]")','scoped remove dialog');
await check('right trash opens the existing confirmation scoped only to that hook','document.querySelectorAll(".addon-uninstall-target").length===1&&document.querySelector(".addon-uninstall-target").textContent.includes("Claude Code")&&__fixture.calls.length===1');
await client.evaluate('void(__fixture.removeGate=new Promise(r=>__fixture.releaseRemove=r))');
await click('document.querySelector("dialog .btn-primary")');
await until('__fixture.calls.some(call=>call.action==="remove")','explicit row removal');
await check('removal stays scoped and prevents competing setup mutation','__fixture.calls.filter(call=>call.action==="remove").length===1&&__fixture.calls.at(-1).id==="claude"&&document.querySelector("dialog .btn-primary").disabled&&document.querySelector(".setup-foot .btn-primary").disabled');
await client.evaluate('__fixture.releaseRemove();__fixture.removeGate=null');await until('!document.querySelector("dialog[open]")','remove completed');
await check('removed row remains available to Install now without reselecting it for bulk install','('+reviewRow('claude')+').textContent.includes("Install now")&&!('+reviewRow('claude')+').textContent.includes("Installed")&&!('+reviewRow('claude')+').querySelector(".setup-hook-select").checked&&('+reviewRow('codex')+').querySelector(".setup-hook-select").checked');
await primary();await step('Done');
await check('bulk install after row removal preserves the other choice and does not reinstall the removed hook','__fixture.calls.filter(call=>call.action==="hook").map(call=>call.id).join(",")==="claude,codex"&&document.querySelectorAll(".setup-outcome").length===1&&document.querySelector(".setup-outcome").textContent.includes("Codex")');
await client.evaluate('__fixture.mount({states:{claude:"outdated"}})');await addons();await review();
await check('outdated hook offers Update now','('+reviewRow('claude')+').querySelector(".setup-hook-action").textContent.trim()==="Update now"&&__fixture.calls.length===0');
await click('('+reviewRow('claude')+').querySelector(".setup-hook-action")');await until('('+reviewRow('claude')+').textContent.includes("Installed")','updated hook verified');
await check('Update verifies only the requested hook','__fixture.calls.length===1&&__fixture.calls[0].id==="claude"&&('+reviewRow('claude')+').textContent.includes("100%")');
await client.evaluate('__fixture.mount({states:{claude:"missing"},missing:["node"]})');await addons();await review();
await check('missing Node requires a manual prerequisite and blocks installation','('+reviewRow('claude')+').textContent.includes("Install Node.js first")&&('+reviewRow('claude')+').querySelector(".setup-hook-action").disabled&&document.querySelector(".setup-foot .btn-primary").disabled&&document.querySelector(".setup-content").textContent.includes("Install Node.js with npm from nodejs.org, then check again.")&&__fixture.calls.length===0');
await check('missing Node leaves hook selection editable','('+reviewRow('claude')+').querySelector(".setup-hook-select").checked&&!('+reviewRow('claude')+').querySelector(".setup-hook-select").disabled');
await click('('+reviewRow('claude')+').querySelector(".setup-hook-select")');
await check('missing Node hook can be deselected without installation','!('+reviewRow('claude')+').querySelector(".setup-hook-select").checked&&!('+reviewRow('claude')+').querySelector(".setup-hook-select").disabled&&__fixture.calls.length===0');
await click('('+reviewRow('claude')+').querySelector(".setup-hook-select")');
await check('missing Node hook can be reselected while installation stays blocked','('+reviewRow('claude')+').querySelector(".setup-hook-select").checked&&document.querySelector(".setup-foot .btn-primary").disabled&&__fixture.calls.length===0');
await client.evaluate('__fixture.mount({states:{claude:"missing"},unverified:"claude"})');await addons();await review();await click('('+reviewRow('claude')+').querySelector(".setup-hook-action")');
await until('!!('+reviewRow('claude')+').querySelector("[role=alert]")','failed verification');
await check('native success without current state never claims 100 percent Installed','('+reviewRow('claude')+').textContent.includes("could not be verified")&&!('+reviewRow('claude')+').textContent.includes("100%")&&!('+reviewRow('claude')+').querySelector(".setup-hook-remove")&&__fixture.calls.length===1');
await client.evaluate('__fixture.mount({states:{claude:"current"},listener:false})');await addons();await review();
await check('configured hooks with stopped listener arrive selected with explicit Enable','('+reviewRow('claude')+').textContent.includes("Selected")&&!('+reviewRow('claude')+').textContent.includes("Installed")&&('+reviewRow('claude')+').querySelector(".setup-hook-action").textContent.trim()==="Enable now"&&__fixture.calls.length===0');
await click('('+reviewRow('claude')+').querySelector(".setup-hook-select")');
await check('deselected configured hooks with stopped listener show Configured and explicit Enable','('+reviewRow('claude')+').textContent.includes("Configured")&&!('+reviewRow('claude')+').textContent.includes("Installed")&&('+reviewRow('claude')+').querySelector(".setup-hook-action").textContent.trim()==="Enable now"&&__fixture.calls.length===0');
await click('('+reviewRow('claude')+').querySelector(".setup-hook-select")');
await resize(460,700);await check('compact Review hook actions fit the narrow dialog','document.documentElement.scrollWidth<=460&&[...document.querySelectorAll(".setup-plan-row--hook")].every(row=>row.scrollWidth<=row.clientWidth+1)');

await client.evaluate('__fixture.mount({invalid:true})');await addons();await check('old native build is shown as unavailable without fake Installed or selected hooks','document.querySelector("'+active+' .setup-addons-notice").textContent.includes("does not support")&&!document.querySelector("'+active+' .setup-addons-row")&&__fixture.calls.length===0');
assert.deepEqual(results.errors,[]);
}
main().catch(error=>{results.failure=error.stack;process.exitCode=1;console.error(error.stack)}).finally(async()=>{
  if(client){try{results.parentBridgePreserved=await client.evaluate(`(()=>{const frame=document.getElementById(${JSON.stringify(frameId)});if(!frame)return false;const intact=window.spalestudio===frame.__parentBridge;frame.remove();return intact})()`,false);if(!results.parentBridgePreserved)throw Error('Parent bridge identity changed')}catch(error){results.cleanupError=String(error);process.exitCode=1}client.close()}
  fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({passed:results.checks.length,errors:results.errors,artifact,failure:results.failure,cleanupError:results.cleanupError,parentBridgePreserved:results.parentBridgePreserved}));
});
