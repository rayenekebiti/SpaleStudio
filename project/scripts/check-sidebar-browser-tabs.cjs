const assert = require('node:assert/strict');
const endpoint = process.env.SPALE_CDP_URL || 'http://127.0.0.1:9333';
const origin = process.env.SPALE_DEV_ORIGIN || 'http://localhost:5180';
const fixtureId = 'sidebar-browser-tabs-isolated-check';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let socket;
const contexts = [];
async function fixture() {
  const results = window.__browserTabsCheck = { status: 'running', checks: [], error: null };
  const check = (label, ok) => { if (!ok) throw Error(label); results.checks.push(label); };
  try {
    const storage = new Map();
    const store = {getItem:key=>storage.get(key) ?? null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key)};
    Object.defineProperty(window, 'localStorage', {value:store,configurable:true});
    Object.defineProperty(window, 'sessionStorage', {value:store,configurable:true});
    window.spalestudio = new Proxy({}, {get:()=>()=>{throw Error('Native action forbidden in fixture');}});
    const refresh = (await import('/@react-refresh')).default;
    refresh.injectIntoGlobalHook(window);
    window.$RefreshReg$ = () => {};
    window.$RefreshSig$ = () => type => type;
    window.__vite_plugin_react_preamble_installed__ = true;
    const [source, picker] = await Promise.all([
      fetch('/components/layout/SidebarBrowserTabs.tsx').then(r=>r.text()),
      fetch('/components/common/FolderPicker.tsx').then(r=>r.text()),
    ]);
    const reactPath = source.match(/from\s+["']([^"']*\/react\.js[^"']*)["']/)?.[1];
    const domPath = picker.match(/from\s+["']([^"']*react-dom_client\.js[^"']*)["']/)?.[1];
    if (!reactPath || !domPath) throw Error('Vite React imports unavailable');
    const React = (await import(reactPath)).default;
    const dom = await import(domPath);
    const {createRoot} = dom.default ?? dom;
    await Promise.all(['/styles/tokens.css','/styles/themes.css','/styles/global.css','/styles/components.css'].map(path=>import(path)));
    const {SidebarBrowserTabs} = await import('/components/layout/SidebarBrowserTabs.tsx');
    const {useBrowserStore:bs,useNativeOverlaySuppress:overlay} = await import('/components/browser/browser-store.ts');
    bs.getState().hydrate('row:fixture');
    const first = bs.getState().newTab('https://one.invalid/'); bs.getState().applyState({title:'First page'});
    const second = bs.getState().newTab('https://two.invalid/'); bs.getState().applyState({title:'Second page'});
    let selections = 0;
    let shown = null;
    const root = createRoot(document.getElementById('root'));
    window.__browserTabsRoot = root;
    function App() {
      const tabs=bs(s=>s.tabs), activeTabId=bs(s=>s.activeTabId);
      return React.createElement('div',{className:'sb-sub-row sb-sub-browser',style:{width:200}},
        React.createElement('button',{className:'sb-sub-item',onClick:()=>{shown=bs.getState().activeTabId;}},bs.getState().activeTab()?.title || 'Browser'),
        React.createElement(SidebarBrowserTabs,{browser:{tabs,activeTabId,pick:id=>{selections++;bs.getState().activateTab(id);shown=id;}}}));
    }
    root.render(React.createElement(App));
    const tick=()=>new Promise(resolve=>setTimeout(resolve,45));
    const count=()=>document.querySelector('.sb-browser-count');
    const menu=()=>document.querySelector('[role="menu"]');
    await tick();
    check('two real tabs produce count 2',count().textContent==='2');
    count().click();await tick();
    check('count opens both tabs without changing the selected page',menu().querySelectorAll('[role="menuitemradio"]').length===2 && bs.getState().activeTabId===second.id && selections===0);
    check('picker marks the last selected tab',menu().querySelector('[aria-checked="true"]').textContent.includes('Second page'));
    check('picker suppresses the native overlay while open',overlay.getState().count===1);
    menu().querySelectorAll('[role="menuitemradio"]')[0].click();await tick();
    check('choosing a tab immediately selects and reveals exactly that tab',bs.getState().activeTabId===first.id && shown===first.id && selections===1);
    check('selection dismisses picker and restores native overlay',!menu() && overlay.getState().count===0);
    document.querySelector('.sb-sub-item').click();await tick();
    check('row body retains selected page',shown===first.id && bs.getState().activeTabId===first.id && selections===1);
    bs.getState().closeTab(second.id);await tick();count().click();await tick();
    check('closed tabs disappear from count and list together',count().textContent==='1' && menu().querySelectorAll('[role="menuitemradio"]').length===1);
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await tick();
    check('Escape closes without changing tab',!menu() && selections===1 && overlay.getState().count===0);
    count().click();await tick();
    document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));await tick();
    check('outside click dismisses picker without selecting another tab',!menu() && selections===1);
    bs.getState().closeTab(first.id);await tick();count().click();await tick();
    check('empty Browser honestly shows zero tabs',count().textContent==='0' && !!menu().querySelector('.sb-browser-menu-empty') && !menu().querySelector('[role="menuitemradio"]'));
    check('compact picker fits its fixture viewport',(()=>{const box=menu().getBoundingClientRect();return box.left>=0 && box.right<=innerWidth && box.bottom<=innerHeight;})());
    root.unmount();await tick();
    check('unmount releases native suppression',overlay.getState().count===0);
    results.status='passed';
  } catch(error) { results.status='failed';results.error=String(error?.stack ?? error); }
}
(async()=>{
  const targets=await(await fetch(endpoint+'/json/list')).json();
  const matches=targets.filter(target=>target.type==='page' && new URL(target.url).origin===origin);
  assert.equal(matches.length,1,'exactly one existing Studio dev WebView required');
  socket=new WebSocket(matches[0].webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  let sequence=0;const pending=new Map();
  socket.onmessage=event=>{const message=JSON.parse(event.data);if(message.method==='Runtime.executionContextCreated')contexts.push(message.params.context);if(message.id){const request=pending.get(message.id);if(!request)return;pending.delete(message.id);clearTimeout(request.timer);message.error?request.reject(Error(JSON.stringify(message.error))):request.resolve(message.result);}};
  const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},30000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
  const evaluate=async(expression,contextId)=>{const result=await call('Runtime.evaluate',{expression,contextId,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));return result.result?.value;};
  await call('Runtime.enable');
  let created=false;
  try {
    await evaluate(`(()=>{if(document.getElementById('${fixtureId}'))throw Error('Fixture already exists');const frame=document.createElement('iframe');frame.id=frame.name='${fixtureId}';frame.tabIndex=-1;frame.setAttribute('aria-hidden','true');frame.style.cssText='position:fixed;left:-10000px;top:0;width:420px;height:380px;border:0;visibility:hidden;pointer-events:none';frame.srcdoc='<!doctype html><html data-theme="graphite"><head><base href="${origin}/"></head><body><div id="root"></div></body></html>';window.__browserTabsParentBridge=window.spalestudio;document.body.appendChild(frame);return true;})()`);
    created=true;let context;
    for(let n=0;n<40&&!context;n++){
      const tree=await call('Page.getFrameTree');const frames=[];const visit=node=>{frames.push(node.frame);for(const child of node.childFrames||[])visit(child);};visit(tree.frameTree);
      const frame=frames.find(frame=>frame.name===fixtureId);
      context=contexts.find(context=>context.auxData?.frameId===frame?.id && context.auxData?.isDefault);
      if(!context)await delay(50);
    }
    assert(context,'isolated iframe execution context exists');
    await call('Runtime.evaluate',{expression:'('+fixture.toString()+')()',contextId:context.id,awaitPromise:false});
    let result;
    for(let n=0;n<160;n++){result=await evaluate('window.__browserTabsCheck',context.id);if(result && result.status!=='running')break;await delay(100);}
    assert.equal(result?.status,'passed',result?.error || 'fixture timed out');
    for(const check of result.checks)console.log('PASS '+check);
    console.log(result.checks.length+' Browser tab picker checks passed in existing Studio WebView (isolated fixture, no native navigation).');
  } finally {
    if(created)assert.equal(await evaluate(`(()=>{const frame=document.getElementById('${fixtureId}');frame?.contentWindow.__browserTabsRoot?.unmount();frame?.remove();const same=window.spalestudio===window.__browserTabsParentBridge;delete window.__browserTabsParentBridge;return same;})()`),true,'parent native bridge preserved');
  }
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>socket?.close());
