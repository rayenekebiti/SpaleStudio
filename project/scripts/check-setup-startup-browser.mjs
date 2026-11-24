import assert from 'node:assert/strict';

const port = Number(process.argv.find(arg => arg.startsWith('--cdp-port='))?.split('=')[1] || 9333);
assert(Number.isInteger(port) && port > 0 && port < 65536, 'Invalid CDP port');
const origin = 'http://localhost:5180';
const frameName = 'setup-startup-fixture-' + Date.now();
const group = frameName;
const allowedMethods = new Set(['Runtime.enable', 'Runtime.evaluate', 'Runtime.callFunctionOn', 'Runtime.releaseObjectGroup', 'Page.getFrameTree']);
let socket, contextId, parentIdentity;
let sequence = 0;
const contexts = new Map(), pending = new Map();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function call(method, params = {}) {
  assert(allowedMethods.has(method), 'This fixture forbids CDP mutation: ' + method);
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout: ' + method)); }, 20000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression, scoped = true) {
  assert(!scoped || contextId, 'Iframe context is required');
  const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...(scoped ? { contextId } : {}) });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result?.value;
}

async function bootFixture(fixtureOrigin){
    if (window === window.top) throw Error("Startup mocks must only run in the fixture iframe");
    const f=window.__startupFixture={status:'loading',checks:[],calls:[],errors:[],mutations:[],unknown:[],shown:false,marked:0};
    const memory=new Map();
    const store={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,String(v)),removeItem:k=>memory.delete(k),clear:()=>memory.clear(),key:n=>[...memory.keys()][n]??null,get length(){return memory.size;}};
    Object.defineProperty(window,'localStorage',{value:store,configurable:true});Object.defineProperty(window,'sessionStorage',{value:store,configurable:true});
    const nativeFetch=window.fetch.bind(window);
    window.fetch=(input,init)=>{const url=new URL(typeof input==='string'?input:input.url,document.baseURI);if(url.origin!==fixtureOrigin||(init?.method&&init.method!=='GET'))throw Error('Fixture forbids non-source network');return nativeFetch(input,init);};
    window.open=()=>{throw Error('Fixture forbids external window');};
    const account={signedIn:true,email:'fixture@example.test',displayName:'Fixture',avatarUrl:null,verified:true,verifiedDaysLeft:null};
    const bridge={
      isFloatingWindow:()=>false,accountGet:async()=>account,
      hubState:async()=>({enforced:true,ok:true,installed:true,running:true,reason:null,message:null,signedInAs:account.email,account:{email:account.email,issuedTo:null,seatsUsed:null,maxDevices:null,expiresAt:Date.now()+86400000}}),
      getSettings:async()=>({startupBehavior:'empty'}),getCwd:async()=>'',getHomePath:async()=>'C:/fixture',getPlatform:()=> 'win32',
      setupWasShown:async()=>{f.calls.push('setupWasShown');return f.shown;},setupMarkShown:async()=>{f.shown=true;f.marked++;},
      setupDetect:async()=>{f.calls.push('setupDetect');return {platform:'win32',online:true,detected:f.catalog.map(x=>({id:x.id,installed:true,status:'installed'})),locations:{androidSdk:'C:/fixture/sdk'},pathProblems:[]};},
      setupRun:async()=>{f.mutations.push('setupRun');throw Error('Fixture forbids installation');},addonsHooksInstall:async()=>{f.mutations.push('addonsHooksInstall');throw Error('Fixture forbids hook installation');},addonsHooksUninstall:async()=>{f.mutations.push('addonsHooksUninstall');throw Error('Fixture forbids removal');},
      addonsHooksStatus:async()=>null,addonsTakeOpenRequest:async()=>false,
      terminalList:async()=>[],projectGetRecent:async()=>[],trustLoadFolders:async()=>[],notesGetAll:async()=>[],notebooksGetAll:async()=>[],studySessionsGet:async()=>[],studyStatsGet:async()=>null,workspaceList:async()=>[],networkGetMode:async()=> 'normal',
      claudeHooksState:async()=>({installed:false}),agentHooksState:async()=>[],
      updateGetOffer:async()=>null,crashGetPending:async()=>null,
      legalState:async()=>({rolloutEnabled:true,status:'disabled',accountId:null,manifest:null,receipt:null}),
      legalAccept:async()=>{f.mutations.push('legalAccept');throw Error('Fixture forbids legal acceptance');},
    };
    Object.defineProperty(window,'spalestudio',{value:new Proxy(bridge,{get(target,key){if(key in target)return target[key];if(typeof key!=='string')return undefined;if(key.startsWith('on'))return ()=>()=>{};if(!f.unknown.includes(key))f.unknown.push(key);return async()=>{f.calls.push(key);return null;};}}),configurable:true});
    window.addEventListener('error',e=>f.errors.push(e.error?.stack??e.message));window.addEventListener('unhandledrejection',e=>f.errors.push(e.reason?.stack??String(e.reason)));
    try{
      const refresh=(await import('/@react-refresh')).default;refresh.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
      const [wizardSource,pickerSource]=await Promise.all([fetch('/components/modals/SetupWizard.tsx').then(r=>r.text()),fetch('/components/common/FolderPicker.tsx').then(r=>r.text())]);
      const reactUrl=wizardSource.match(/from\s+["']([^"']*\/react\.js[^"']*)["']/)?.[1];const domUrl=pickerSource.match(/from\s+["']([^"']*react-dom_client\.js[^"']*)["']/)?.[1];
      if(!reactUrl||!domUrl)throw Error('Cannot resolve React URLs');const sharedFs=wizardSource.match(/["'](\/@fs\/[^"']*?\/src\/shared\/)/)?.[1];if(!sharedFs)throw Error('Could not resolve the live Vite path of src/shared');
      const [react,dom,plan]=await Promise.all([import(reactUrl),import(domUrl),import(sharedFs+'setup-plan.ts')]);
      f.catalog=plan.setupCatalog('win32');
      await Promise.all(['/styles/tokens.css','/styles/themes.css','/styles/global.css','/styles/components.css','/styles/primitives.css'].map(url=>import(url)));
      const {DesktopBootstrap}=await import('/DesktopBootstrap.tsx');
      const React=react.default; f.root=(dom.createRoot??dom.default?.createRoot)(document.getElementById('root'));
      const delay=()=>new Promise(resolve=>setTimeout(resolve,40));
      const until=async(test,label)=>{for(let i=0;i<500;i++){if(test())return;if(f.errors.length)throw Error(f.errors.join('\n'));await delay();}throw Error('Timeout: '+label+' body='+document.body.innerText.slice(0,1000));};
      const check=(name,ok)=>{if(!ok)throw Error(name);f.checks.push(name);};
      f.status='running';
      f.root.render(React.createElement(DesktopBootstrap,{key:'fresh'}));
      await until(()=>!!document.querySelector('.setup-modal')&&f.calls.includes('setupDetect'),'automatic first-run setup');
      check('Real DesktopBootstrap imports real App and automatically mounts SetupWizard without marker',f.calls.includes('setupWasShown')&&f.calls.includes('setupDetect'));
      check('Setup mounts before any project is chosen',!!document.querySelector('.project-gate')||document.body.innerText.includes('New project')||document.body.innerText.includes('Open project'));
      const close=document.querySelector('.setup-modal .about-close');if(!close)throw Error('No setup close button');close.click();
      await until(()=>!document.querySelector('.setup-modal')&&!document.querySelector('.setup-shell'),'close setup');
      check('Closing first-run wizard records marker once',f.marked===1&&f.shown===true);
      f.root.render(null);await delay();await delay();f.calls=[];
      f.root.render(React.createElement(DesktopBootstrap,{key:'seen'}));
      await until(()=>f.calls.includes('setupWasShown'),'marked startup');await delay();await delay();
      check('Previously recorded marker suppresses automatic setup on App remount',!document.querySelector('.setup-modal')&&!document.querySelector('.setup-shell')&&!f.calls.includes('setupDetect'));
      check('Ordinary startup preserves the existing marker without rewriting it',f.shown===true&&f.marked===1);
      window.dispatchEvent(new Event('spalestudio:setup'));
      await until(()=>document.querySelector('.setup-title')?.textContent==='Tools & integrations'&&f.calls.includes('setupDetect'),'manual setup on Home');
      check('Explicit setup request opens the manual dialog on Home with an existing marker',!!document.querySelector('.setup-modal')&&document.body.innerText.includes('New project'));
      document.querySelector('.setup-modal .about-close').click();
      await until(()=>!document.querySelector('.setup-modal'),'close manual setup');
      check('Closing manual setup preserves the seen marker',f.shown===true&&f.marked===2);
      f.root.render(null);await delay();await delay();f.calls=[];
      f.root.render(React.createElement(DesktopBootstrap,{key:'after-manual-close'}));
      await until(()=>f.calls.includes('setupWasShown'),'restart after manual close');await delay();await delay();
      check('Later startup does not reopen setup or rewrite the existing marker',!document.querySelector('.setup-modal')&&!f.calls.includes('setupDetect')&&f.shown===true&&f.marked===2);
      check('No install or hook mutation was requested',f.mutations.length===0);
      f.status='passed';
    }catch(error){f.error=error?.stack??String(error);f.status='failed';}
}

try {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const matches = targets.filter(target => target.type === 'page' && new URL(target.url).origin === origin);
  assert.equal(matches.length, 1, 'Expected one existing Studio dev WebView at ' + origin);
  const endpoint = new URL(matches[0].webSocketDebuggerUrl);
  assert(['127.0.0.1', 'localhost'].includes(endpoint.hostname), 'CDP must be loopback');
  socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.executionContextCreated') contexts.set(message.params.context.id, message.params.context);
    if (message.method === 'Runtime.executionContextDestroyed') contexts.delete(message.params.executionContextId);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id); clearTimeout(request.timer);
    message.error ? request.reject(Error(message.error.message)) : request.resolve(message.result);
  });
  await call('Runtime.enable');
  const identity = await call('Runtime.evaluate', { expression: '({bridge:window.spalestudio,local:window.localStorage,session:window.sessionStorage})', objectGroup: group });
  assert(identity.result?.objectId, 'Could not capture parent identities');
  parentIdentity = identity.result.objectId;
  await evaluate(`(() => {
    const frame = document.createElement('iframe');
    frame.id = frame.name = ${JSON.stringify(frameName)};
    frame.setAttribute('aria-hidden', 'true'); frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1000px;height:760px;border:0;visibility:hidden;pointer-events:none';
    frame.srcdoc = '<!doctype html><html><head><base href="${origin}/"><style>html,body,#root{width:100%;height:100%;margin:0}</style></head><body><div id="root"></div></body></html>';
    document.body.appendChild(frame);
  })()`, false);
  for (let attempt = 0; attempt < 80 && !contextId; attempt++) {
    const tree = await call('Page.getFrameTree'), frames = [];
    const visit = node => { frames.push(node.frame); for (const child of node.childFrames || []) visit(child); }; visit(tree.frameTree);
    const frame = frames.find(frame => frame.name === frameName);
    contextId = [...contexts.values()].find(context => context.auxData?.frameId === frame?.id && context.auxData?.isDefault === true)?.id;
    if (!contextId) await delay(50);
  }
  assert(contextId, 'Hidden iframe context unavailable');
  const started = await call('Runtime.evaluate', { expression: `(${bootFixture.toString()})(${JSON.stringify(origin)})`, contextId, awaitPromise: false });
  if (started.exceptionDetails) throw Error(started.exceptionDetails.text);
  let result;
  for (let attempt = 0; attempt < 300; attempt++) {
    result = await evaluate('(() => {const f=window.__startupFixture;return f && {status:f.status,checks:f.checks,error:f.error,errors:f.errors,mutations:f.mutations,unknown:f.unknown};})()');
    if (result?.status === 'passed' || result?.status === 'failed') break;
    await delay(100);
  }
  assert.equal(result?.status, 'passed', result?.error || 'Startup fixture timed out');
  assert.deepEqual(result.errors, [], 'Unexpected iframe errors');
  assert.deepEqual(result.mutations, [], 'Startup requested an installation');
  for (const check of result.checks) console.log('PASS ' + check);
  console.log(`Passed ${result.checks.length} real-component startup checks (native calls mocked).`);
} catch (error) {
  console.error(error.stack || error); process.exitCode = 1;
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    try {
      try { if (contextId) await evaluate('window.__startupFixture?.root?.unmount()'); }
      finally { await evaluate(`document.getElementById(${JSON.stringify(frameName)})?.remove()`, false); }
      if (parentIdentity) {
        const unchanged = await call('Runtime.callFunctionOn', { objectId: parentIdentity, functionDeclaration: 'function(){return this.bridge===window.spalestudio && this.local===window.localStorage && this.session===window.sessionStorage}', returnByValue: true });
        assert.equal(unchanged.result.value, true, 'Parent bridge/storage identity changed');
      }
      await call('Runtime.releaseObjectGroup', { objectGroup: group });
      console.log('PASS parent bridge/storage unchanged; hidden iframe removed');
    } catch (error) { console.error('Fixture cleanup failed: ' + error); process.exitCode = 1; }
    socket.close();
  }
  for (const request of pending.values()) clearTimeout(request.timer);
}
