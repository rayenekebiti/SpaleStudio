// The model and effort chips of an agent's tile, driven in the real TileChat: what they show before the agent
// has answered (its own account's saved defaults, another computer's), and how a change made in the agent's own
// terminal reaches them without waiting for its next answer.
const fixtureHtml = String.raw `<!doctype html><html><head><meta charset="utf-8"><title>Tile model</title><style>html,body{margin:0;background:#0a0a0a}#root{display:grid;gap:8px;padding:8px}</style></head><body><main id="root"></main><script type="module">
import React from 'react';import {createRoot} from 'react-dom/client';
const f=window.__fixture={calls:[],unexpected:[],hooks:new Set(),sends:[],bindings:{},roots:{},conversations:{},defaults:{},there:{},typed:{}};
const levels=ids=>ids.map(id=>({id,label:id}));
const caps={
 claude:{cli:'claude',installed:true,chat:{models:[
  {id:'claude-opus-5-5',label:'Opus 5.5',efforts:levels(['low','medium','high','xhigh','max'])},
  {id:'claude-fable-5-2',label:'Fable 5.2',efforts:levels(['low','medium','high','xhigh','max'])}]}},
 codex:{cli:'codex',installed:true,chat:{models:[
  {id:'gpt-6.2-astra',label:'GPT-6.2 Astra',efforts:levels(['low','medium','high','xhigh'])},
  {id:'gpt-6.1-sol',label:'GPT-6.1 Sol',efforts:levels(['low','medium','high'])}]}},
 opencode:{cli:'opencode',installed:true,chat:{models:[
  {id:'kimi/k3',label:'Kimi K3',efforts:levels(['low','high','max'])},
  {id:'openai/gpt-6.2',label:'GPT-6.2',efforts:levels(['low','high','max'])}]}},
};
const none=cli=>({cli,cwd:'',model:null,effort:null,efforts:{}});
const base={
 terminalContinuation:async(key,archive)=>({historyKey:key,latestArchiveId:archive,archiveIds:[archive],resumeStatus:'missing'}),
 agentSessionHistory:async(op,input)=>{if(op!=='get')throw Error('Unexpected history op '+op);
  const b=f.bindings[input.id];if(!b)return{ok:false,error:'Session is not in Studio history'};
  return{ok:true,entry:{id:input.id,sessionId:b.terminal,provider:b.provider,title:'',cwd:'D:/fixture',createdAt:1,updatedAt:1,mode:'terminal',...(b.native?{nativeSessionId:b.native}:{})},draft:'',draftRevision:0};},
 providerHistoryRead:async input=>{f.calls.push({op:'read',id:input.id});await new Promise(r=>setTimeout(r,5));
  const messages=f.conversations[input.id];if(!messages)throw Error('Provider conversation not found');return{messages,more:false};},
 onClaudeHookEvent:cb=>{f.hooks.add(cb);return()=>f.hooks.delete(cb);},
 cliCapabilities:async cli=>caps[cli]??{cli,installed:false},
 onCliCapabilities:()=>()=>{},
 // What each CLI has saved, by the account scope the agent was started in ('' is the CLI's own settings).
 // A Codex profile's own saved model and effort are kept under '#' and its name, laid over the shared ones.
 cliDefaults:async(cli,cwd,scope,profile)=>{f.calls.push({op:'defaults',cli,cwd,scope:scope??'',profile:profile??''});
  return{...((profile?f.defaults[cli+'|'+(scope??'')+'#'+profile]:null)??f.defaults[cli+'|'+(scope??'')]??f.defaults[cli+'|']??none(cli)),cli,cwd};},
 sshCliDefaults:async(reach,cli,profile,terminal)=>{f.calls.push({op:'there',cli,computer:reach?.id,host:reach?.host,profile:profile??'',terminal:terminal??''});
  const saved=(profile?f.there[reach?.id+'|'+cli+'#'+profile]:null)??f.there[reach?.id+'|'+cli];if(saved==='down')throw Error('That computer did not answer.');return{...(saved??none(cli)),cli,cwd:''};},
 // A computer that is not saved is visited through the ssh of the terminal that is on it.
 terminalSshCliDefaults:async(session,cli,keyFile,profile)=>{f.calls.push({op:'typed',cli,session,profile:profile??''});
  const saved=(profile?f.typed[session+'|'+cli+'#'+profile]:null)??f.typed[session+'|'+cli];if(!saved)throw Error('This terminal is not inside an ssh.');return{...saved,cli,cwd:''};},
};
window.spalestudio=new Proxy(base,{get(target,key){if(key in target)return target[key];if(typeof key!=='string'||key==='then'||key==='toJSON')return undefined;
 return(...args)=>{f.unexpected.push(key);return key.startsWith('on')?()=>{}:Promise.resolve(null);};}});
const {useCliCapsStore}=await import('/stores/cli-caps-store.ts');
useCliCapsStore.setState({caps});
const {useSettingsStore}=await import('/stores/settings-store.ts');
useSettingsStore.setState({settings:{...useSettingsStore.getState().settings,sshComputers:[{id:'box',name:'Box',host:'box.example',user:'me'}],sshKeyFile:''}});
const {useSshLaunchStore}=await import('/lib/ssh-launch.ts');
f.remote=(session,cli)=>{useSshLaunchStore.setState(s=>({cliBySession:{...s.cliBySession,[session]:cli}}));return true;};
const {useTerminalRemoteStore,notePromptPlace}=await import('/stores/terminal-remote-store.ts');
f.sshTyped=(session,remote)=>{useTerminalRemoteStore.setState(s=>({byId:{...s.byId,[session]:{remote:{kind:'ssh',processId:'ssh-'+session,...remote},seen:{}}}}));return true;};
// A prompt read in that terminal's ssh, showing a host and a user.
f.prompt=(session,place)=>{notePromptPlace(session,'ssh-'+session,place);return true;};
// What an agent was started with: read from its process on this computer, from the command typed over ssh elsewhere.
const {useAgentLaunchStore,noteRemoteLaunch}=await import('/lib/agent-launch.ts');
f.launch=(session,launch)=>{useAgentLaunchStore.setState(s=>({here:{...s.here,[session]:launch}}));return true;};
f.typedCommand=(session,cli,command)=>{noteRemoteLaunch(session,cli,command);return true;};
// What the agent in that terminal shows on its own screen (lib/agent-screen.ts fills this from the terminal).
const {useAgentScreenStore}=await import('/lib/agent-screen.ts');
let screenAt=0;
f.screen=(session,says)=>{useAgentScreenStore.setState(s=>{const byId={...s.byId};if(says){const at=Math.max(Date.now(),screenAt+1);screenAt=at;byId[session]={...says,at,...(says.model?{modelAt:at}:{})};}else delete byId[session];return{byId};});return true;};
const {emitTerminalInput}=await import('/lib/swarm/terminal-feed.ts');
f.keys=(session,data)=>{emitTerminalInput(session,data);return true;};
const tracker=await import('/lib/tile-conversation.ts');tracker.watchTileConversations();
const {TileChat}=await import('/components/terminal/TileChat.tsx');
f.session=(id,cliId,archiveId,extra={})=>({id,type:'agent',name:'Agent '+id,cwd:'D:/fixture',shell:'pwsh.exe',createdAt:1,isActive:true,cliId,archiveId,historyKey:'key-'+id,...extra});
f.mount=(id,session,visible=true)=>{let host=document.getElementById('tile-'+id);
 if(!host){host=document.createElement('div');host.id='tile-'+id;host.style.cssText='height:300px;position:relative;display:flex';document.getElementById('root').append(host);f.roots[id]=createRoot(host);}
 f.roots[id].render(React.createElement(TileChat,{session,visible,asking:false,onSend:async text=>{f.sends.push({id,text});},onInterrupt:()=>{},onShowTerminal:()=>{}}));return true;};
f.chip=(id,label)=>document.querySelector('#tile-'+id+' button[aria-label="'+label+'"] .asg-chip-label')?.textContent??null;
f.model=id=>f.chip(id,'Model');
f.effort=id=>f.chip(id,'Reasoning effort');
f.hook=(agentId,event)=>{for(const cb of [...f.hooks])cb({agentId,event});return true;};
f.asked=(op,match)=>f.calls.filter(c=>c.op===op&&Object.entries(match).every(([k,v])=>c[k]===v)).length;
f.ready=true;
</script></body></html>`;
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const repo = path.resolve(__dirname, '..');
const artifactArg = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const artifact = artifactArg ? path.resolve(artifactArg) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-tile-model-'));
const port = 5219;
const candidates = process.platform === 'win32' ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')] : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome)) throw Error('No Chromium browser found. Set CHROME_PATH to its executable; this check never installs a browser.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(artifact, { recursive: true });
const results = { at: new Date().toISOString(), scope: 'Real TileChat and its model chips in isolated Chromium. The CLIs\' saved settings, their conversations and the terminal\'s keys are mocked; no native application, PTY, ssh or provider runs.', checks: [], failures: [], errors: [], cleanup: {} };
let server, browser, client, browserExited = false;

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = e => {
    const packet = JSON.parse(e.data);
    if (packet.id) {
      const waiter = pending.get(packet.id);
      if (waiter) { pending.delete(packet.id); clearTimeout(waiter.timer); packet.error ? waiter.reject(Error(packet.error.message)) : waiter.resolve(packet.result); }
    } else if (packet.method === 'Runtime.exceptionThrown') results.errors.push(packet.params.exceptionDetails.exception?.description || packet.params.exceptionDetails.text);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 15000); pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const response = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    return response.result?.value;
  };
  return { call, evaluate, close: () => ws.close() };
}
async function settle(expression, ms = 3000) {
  for (let waited = 0; waited < ms; waited += 50) { if (await client.evaluate(expression)) return true; await delay(50); }
  return false;
}
async function check(name, expression) {
  const value = await client.evaluate(`(()=>{const ok=(${expression});return ok===true?true:{model:Object.fromEntries(Object.keys(__fixture.roots).map(id=>[id,[__fixture.model(id),__fixture.effort(id)]]))};})()`);
  if (value === true) { results.checks.push(name); console.log('PASS ' + name); return; }
  results.failures.push({ name, value });
  console.log('FAIL ' + name + ' [' + JSON.stringify(value) + ']');
}
const js = value => JSON.stringify(value);
const chips = (tile, model, effort) => `__fixture.model(${js(tile)})===${js(model)}&&__fixture.effort(${js(tile)})===${js(effort)}`;
const say = (id, role, text, more = {}) => ({ id, role, text, ...more });
const set = (id, what) => ({ id, role: 'system', text: '', set: what });
const converse = (id, messages) => client.evaluate(`(__fixture.conversations[${js(id)}]=${js(messages)},true)`);
const bind = (archive, terminal, provider, native) => client.evaluate(`(__fixture.bindings[${js(archive)}]=${js({ terminal, provider, ...(native ? { native } : {}) })},true)`);
const mount = (id, cli, archive, extra = {}) => client.evaluate(`__fixture.mount(${js(id)},__fixture.session(${js(id)},${js(cli)},${js(archive)},${js(extra)}))`);
const saved = (key, value) => client.evaluate(`(__fixture.defaults[${js(key)}]=${js(value)},true)`);
const keys = (session, data) => client.evaluate(`__fixture.keys(${js(session)},${js(data)})`);
// Waits until a tile shows a text of its conversation, and a moment more for its chips to follow what it read.
const shown = async (tile, text) => { await settle(`document.getElementById(${js('tile-' + tile)})?.textContent.includes(${js(text)})`); await delay(300); };

async function main() {
  const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
  server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'warn', optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'lucide-react'] }, plugins: [{ name: 'tile-model-fixture', enforce: 'pre', configureServer(vite) {
    vite.middlewares.use(async (req, res, next) => {
      if (req.url?.split('?')[0] !== '/__tile-model.html') return next();
      try { res.setHeader('Content-Type', 'text/html'); res.end(await vite.transformIndexHtml(req.url, fixtureHtml)); } catch (error) { next(error); }
    });
  } }] });
  await server.listen();
  const profile = path.join(artifact, 'chrome-profile-' + Date.now());
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-default-apps', '--disable-extensions', '--disable-sync', '--window-size=1000,1600', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  browser.once('exit', () => { browserExited = true; });
  browser.stderr.on('data', data => fs.appendFileSync(path.join(artifact, 'chrome.log'), data));
  let target;
  for (let n = 0; n < 80; n++) {
    try {
      const cdpPort = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      target = (await (await fetch('http://127.0.0.1:' + cdpPort + '/json/list')).json()).find(t => t.type === 'page');
      if (target) break;
    } catch { }
    await delay(100);
  }
  assert.ok(target, 'Chromium did not open a page');
  client = await connect(target);
  await client.call('Runtime.enable');
  await client.call('Page.enable');
  await client.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__tile-model.html' });
  assert.ok(await settle('window.__fixture?.ready===true', 30000), 'Fixture did not load: ' + results.errors.join('\n'));

  // An agent on an account of its own has saved defaults of its own.
  await saved('claude|', { model: 'claude-opus-5-5', effort: 'medium', efforts: {} });
  await saved('claude|arch-own', { model: 'claude-fable-5-2', effort: 'xhigh', efforts: {} });
  await bind('arch-main', 'a1', 'claude');
  await bind('arch-own', 'a2', 'claude');
  await mount('a1', 'claude', 'arch-main');
  await mount('a2', 'claude', 'arch-own');
  await settle(`${chips('a1', 'Opus 5.5', 'Medium')}&&__fixture.model('a2')!==null&&__fixture.effort('a2')!==null`);
  await check('Before its first answer a tile names what its own account has saved, not the main account\'s',
    `${chips('a1', 'Opus 5.5', 'Medium')}&&${chips('a2', 'Fable 5.2', 'Extra High')}&&__fixture.asked('defaults',{cli:'claude',scope:'arch-own'})>0&&__fixture.asked('defaults',{cli:'claude',scope:'arch-main'})>0`);

  // An agent on another computer: its CLI's settings are read there.
  await client.evaluate(`(__fixture.there['box|codex']={model:'gpt-6.1-sol',effort:'high',efforts:{}},__fixture.remote('r1','codex'))`);
  await bind('arch-r1', 'r1', 'codex');
  await mount('r1', 'codex', 'arch-r1', { ssh: { computer: 'box' } });
  await settle(chips('r1', 'GPT-6.1 Sol', 'High'));
  await check('A tile whose agent runs on a saved computer names what its CLI has saved there',
    `${chips('r1', 'GPT-6.1 Sol', 'High')}&&__fixture.asked('there',{cli:'codex',computer:'box',host:'box.example'})>0&&__fixture.asked('defaults',{cli:'codex'})===0`);
  const visits = await client.evaluate(`__fixture.asked('there',{cli:'codex'})`);
  await keys('r1', 'look at the tests\r');
  await delay(3600);
  await check('A message written to an agent on another computer is no reason for another visit there', `__fixture.asked('there',{cli:'codex'})===${visits}`);
  await client.evaluate(`(__fixture.there['box|codex']={model:'gpt-6.2-astra',effort:'low',efforts:{}},true)`);
  await keys('r1', '/model\r');
  await settle(chips('r1', 'GPT-6.2 Astra', 'Low'), 6000);
  await check('A / command typed to it is: what its CLI saved there afterwards shows', chips('r1', 'GPT-6.2 Astra', 'Low'));

  // The ssh was typed by hand in a plain terminal, to a computer that is not saved here.
  await client.evaluate(`(__fixture.typed['u1|codex']={model:'gpt-6.1-sol',effort:'medium',efforts:{}},__fixture.sshTyped('u1',{host:'lab-pc',user:'dev',port:2200}),__fixture.remote('u1','codex'))`);
  await bind('arch-u1', 'u1', 'codex');
  await mount('u1', 'codex', 'arch-u1');
  await settle(chips('u1', 'GPT-6.1 Sol', 'Medium'));
  await check('A tile whose ssh was typed by hand, to a computer that is not saved, names what its CLI has saved there, read through that terminal\'s own ssh',
    `${chips('u1', 'GPT-6.1 Sol', 'Medium')}&&__fixture.asked('typed',{cli:'codex',session:'u1'})>0&&__fixture.asked('defaults',{cli:'codex'})===0`);
  await client.evaluate(`(__fixture.typed['u1|codex']={model:'gpt-6.2-astra',effort:'high',efforts:{}},true)`);
  await keys('u1', '/model\r');
  await settle(chips('u1', 'GPT-6.2 Astra', 'High'), 6000);
  await check('A / command typed there shows what its CLI saved afterwards, as on a saved computer', chips('u1', 'GPT-6.2 Astra', 'High'));

  // Claude Code: a /effort or /model typed in its terminal is in its conversation at once, as its reply.
  await saved('claude|arch-c1', { model: 'claude-opus-5-5', effort: 'medium', efforts: {} });
  await bind('arch-c1', 'c1', 'claude', 'conv-c1');
  await converse('conv-c1', [say('1:0', 'user', 'Plan'), say('2:0', 'assistant', 'Planned.', { model: 'claude-opus-5-5', effort: 'high' })]);
  await mount('c1', 'claude', 'arch-c1');
  await settle(chips('c1', 'Opus 5.5', 'High'));
  await check('A tile whose agent has answered names what it answered with', chips('c1', 'Opus 5.5', 'High'));
  await converse('conv-c1', [say('1:0', 'user', 'Plan'), say('2:0', 'assistant', 'Planned.', { model: 'claude-opus-5-5', effort: 'high' }), say('3:0', 'user', '/effort max'), set('4:0', { effort: 'max' })]);
  await keys('c1', '/effort max\r');
  await settle(chips('c1', 'Opus 5.5', 'Max'), 4000);
  await check('An effort typed in Claude Code\'s own terminal shows without waiting for its next answer', chips('c1', 'Opus 5.5', 'Max'));
  await converse('conv-c1', [say('1:0', 'user', 'Plan'), say('2:0', 'assistant', 'Planned.', { model: 'claude-opus-5-5', effort: 'high' }), say('3:0', 'user', '/effort max'), set('4:0', { effort: 'max' }),
    say('5:0', 'user', '/model'), set('6:0', { model: 'Fable 5.2', saved: true })]);
  await saved('claude|arch-c1', { model: 'claude-fable-5-2', effort: 'medium', efforts: { 'claude-fable-5-2': 'xhigh' } });
  await keys('c1', '/model\r');
  await settle(chips('c1', 'Fable 5.2', 'Extra High'), 6000);
  await check('A model picked there shows the same way, with the effort that model has saved', chips('c1', 'Fable 5.2', 'Extra High'));
  await converse('conv-c1', [say('1:0', 'user', 'Plan'), say('2:0', 'assistant', 'Planned.', { model: 'claude-opus-5-5', effort: 'high' }), say('3:0', 'user', '/effort max'), set('4:0', { effort: 'max' }),
    say('5:0', 'user', '/model'), set('6:0', { model: 'Fable 5.2', saved: true }), say('7:0', 'user', 'Go'), say('8:0', 'assistant', 'Done.', { model: 'claude-fable-5-2', effort: 'low' })]);
  await client.evaluate(`__fixture.hook('c1',{hook_event_name:'Stop',session_id:'conv-c1',cli:'claude',agent:'claude',spale_archive_id:'arch-c1'})`);
  await settle(chips('c1', 'Fable 5.2', 'Low'), 4000);
  await check('Its next answer tells the truth again', chips('c1', 'Fable 5.2', 'Low'));

  // Codex keeps no such reply: what it saves right after a command in that terminal is the change made there.
  await saved('codex|', { model: 'gpt-6.2-astra', effort: 'medium', efforts: {} });
  for (const id of ['x1', 'x2']) {
    await bind('arch-' + id, id, 'codex', 'conv-' + id);
    await converse('conv-' + id, [say('1:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'xhigh' }), say('2:0', 'user', 'Plan'), say('3:0', 'assistant', 'Planned.')]);
    await mount(id, 'codex', 'arch-' + id);
  }
  await settle(`${chips('x1', 'GPT-6.2 Astra', 'Extra High')}&&${chips('x2', 'GPT-6.2 Astra', 'Extra High')}`);
  await check('Two Codex tiles name what each last answered with', `${chips('x1', 'GPT-6.2 Astra', 'Extra High')}&&${chips('x2', 'GPT-6.2 Astra', 'Extra High')}`);
  await keys('x2', 'run the tests\r');
  await keys('x1', '/model\r');
  await keys('x1', '\u001b[B');
  await keys('x1', '\r');
  await saved('codex|', { model: 'gpt-6.1-sol', effort: 'low', efforts: {} });
  await settle(chips('x1', 'GPT-6.1 Sol', 'Low'), 4000);
  await check('A model and effort picked in Codex\'s own terminal show without waiting for its next answer', chips('x1', 'GPT-6.1 Sol', 'Low'));
  await delay(600);
  await check('The other Codex tile, which was only written to, still names what it last answered with', chips('x2', 'GPT-6.2 Astra', 'Extra High'));
  await converse('conv-x1', [say('1:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'xhigh' }), say('2:0', 'user', 'Plan'), say('3:0', 'assistant', 'Planned.'),
    say('4:0', 'system', '', { model: 'gpt-6.1-sol', effort: 'medium' }), say('5:0', 'user', 'Go'), say('6:0', 'assistant', 'Done.')]);
  await client.evaluate(`__fixture.hook('x1',{hook_event_name:'Stop',session_id:'conv-x1',cli:'codex',agent:'codex',spale_archive_id:'arch-x1'})`);
  await settle(chips('x1', 'GPT-6.1 Sol', 'Medium'), 4000);
  await check('Codex\'s next answer tells the truth again', chips('x1', 'GPT-6.1 Sol', 'Medium'));

  // OpenCode starts on its agent's or its config's model; a pick in its own list is the model last picked.
  await saved('opencode|', { model: 'kimi/k3', picked: 'openai/gpt-6.2', effort: null, efforts: { 'kimi/k3': 'max', 'openai/gpt-6.2': 'low' } });
  await bind('arch-o1', 'o1', 'opencode');
  await mount('o1', 'opencode', 'arch-o1');
  await settle(chips('o1', 'Kimi K3', 'Max'));
  await check('An OpenCode tile that has not answered names the model a new conversation starts on, not the one last picked', chips('o1', 'Kimi K3', 'Max'));
  await keys('o1', '/models\r');
  await keys('o1', '\r');
  await saved('opencode|', { model: 'kimi/k3', picked: 'openai/gpt-6.2', effort: null, efforts: { 'kimi/k3': 'max', 'openai/gpt-6.2': 'high' } });
  await settle(chips('o1', 'GPT-6.2', 'High'), 6000);
  await check('After a pick in OpenCode\'s own list, typed in its terminal, the tile names the model and variant picked', chips('o1', 'GPT-6.2', 'High'));
  // A second OpenCode tile: F2 steps through its recent models, with no / command before it.
  await bind('arch-o2', 'o2', 'opencode');
  await mount('o2', 'opencode', 'arch-o2');
  await settle(chips('o2', 'Kimi K3', 'Max'));
  await keys('o2', '\u001bOQ');
  await saved('opencode|', { model: 'kimi/k3', picked: 'openai/gpt-6.2', effort: null, efforts: { 'kimi/k3': 'max', 'openai/gpt-6.2': 'low' } });
  await settle(chips('o2', 'GPT-6.2', 'Low'), 6000);
  await check('A function key of OpenCode\'s own counts as keys that change its model: what it saved next shows on that tile', chips('o2', 'GPT-6.2', 'Low'));

  // Codex started on a profile named on its command line (codex -p work): that profile's own saved two.
  await saved('codex|arch-p1', { model: 'gpt-6.1-sol', effort: 'low', efforts: {} });
  await saved('codex|arch-p1#work', { model: 'gpt-6.2-astra', effort: 'high', efforts: {} });
  await client.evaluate(`__fixture.launch('p1',{profile:'work'})`);
  await bind('arch-p1', 'p1', 'codex');
  await mount('p1', 'codex', 'arch-p1');
  await settle(chips('p1', 'GPT-6.2 Astra', 'High'));
  await check('A Codex tile started on a profile names what that profile has saved, not what every Codex shares',
    `${chips('p1', 'GPT-6.2 Astra', 'High')}&&__fixture.asked('defaults',{cli:'codex',scope:'arch-p1',profile:'work'})>0&&__fixture.asked('defaults',{cli:'codex',scope:'arch-p1',profile:''})===0`);
  await saved('codex|arch-p1#work', { model: 'gpt-6.1-sol', effort: 'medium', efforts: {} });
  await keys('p1', '/model\r');
  await settle(chips('p1', 'GPT-6.1 Sol', 'Medium'), 4000);
  await check('A model picked in its terminal is read from that profile again', chips('p1', 'GPT-6.1 Sol', 'Medium'));

  // A model and effort given on the command line are what a run starts on, until the agent answers.
  await saved('codex|arch-p2', { model: 'gpt-6.2-astra', effort: 'medium', efforts: {} });
  await client.evaluate(`__fixture.launch('p2',{model:'gpt-6.1-sol',effort:'high'})`);
  await bind('arch-p2', 'p2', 'codex', 'conv-p2');
  await converse('conv-p2', []);
  await mount('p2', 'codex', 'arch-p2');
  await settle(chips('p2', 'GPT-6.1 Sol', 'High'));
  await check('A tile whose agent was given a model and effort on its command line names those before it has answered', chips('p2', 'GPT-6.1 Sol', 'High'));
  await converse('conv-p2', [say('1:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'low' }), say('2:0', 'user', 'Go'), say('3:0', 'assistant', 'Done.')]);
  await client.evaluate(`__fixture.hook('p2',{hook_event_name:'Stop',session_id:'conv-p2',cli:'codex',agent:'codex',spale_archive_id:'arch-p2'})`);
  await settle(chips('p2', 'GPT-6.2 Astra', 'Low'), 4000);
  await check('Once it has answered, its own answer is what shows', chips('p2', 'GPT-6.2 Astra', 'Low'));

  // The same over an ssh typed by hand: the profile is in the command typed there.
  await client.evaluate(`(__fixture.typed['u2|codex']={model:'gpt-6.2-astra',effort:'medium',efforts:{}},__fixture.typed['u2|codex#deep']={model:'gpt-6.1-sol',effort:'high',efforts:{}},__fixture.sshTyped('u2',{host:'lab-pc',user:'dev',port:2200}),__fixture.remote('u2','codex'),__fixture.typedCommand('u2','codex','codex --profile deep'))`);
  await bind('arch-u2', 'u2', 'codex');
  await mount('u2', 'codex', 'arch-u2');
  await settle(chips('u2', 'GPT-6.1 Sol', 'High'));
  await check('A Codex started on a profile over an ssh typed by hand is read with that profile there',
    `${chips('u2', 'GPT-6.1 Sol', 'High')}&&__fixture.asked('typed',{cli:'codex',session:'u2',profile:'deep'})>0`);
  await check('The tile beside it on the same computer, started with no profile, keeps what every Codex there shares', chips('u1', 'GPT-6.2 Astra', 'High'));

  // A saved computer whose password is typed by hand: the visit is told which terminal's ssh is on it.
  await client.evaluate(`(__fixture.there['box|claude']={model:'claude-opus-5-5',effort:'high',efforts:{}},__fixture.sshTyped('r2',{host:'box.example',user:'me'}),__fixture.remote('r2','claude'))`);
  await bind('arch-r2', 'r2', 'claude');
  await mount('r2', 'claude', 'arch-r2', { ssh: { computer: 'box' } });
  await settle(chips('r2', 'Opus 5.5', 'High'));
  await check('A visit to a saved computer names the terminal whose own ssh is on it, for a password typed there by hand',
    `${chips('r2', 'Opus 5.5', 'High')}&&__fixture.asked('there',{cli:'claude',computer:'box',terminal:'r2'})>0`);

  // A CLI started again, on the same conversation or not, runs on what its command line and its saved settings
  // say now: an answer written before its process started was another run's.
  const T = 1_793_527_200_000;
  await saved('codex|arch-s1', { model: 'gpt-6.1-sol', effort: 'low', efforts: {} });
  await client.evaluate(`__fixture.launch('s1',{started:${T}})`);
  await bind('arch-s1', 's1', 'codex', 'conv-s1');
  const before = [say('1:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'xhigh', time: T - 60_000 }), say('2:0', 'user', 'Plan', { time: T - 60_000 }), say('3:0', 'assistant', 'Planned.', { time: T - 59_000 })];
  await converse('conv-s1', before);
  await mount('s1', 'codex', 'arch-s1');
  await shown('s1', 'Planned.');
  await check('A conversation continued by a new run shows what that run starts on, not the answer an earlier run gave', chips('s1', 'GPT-6.1 Sol', 'Low'));
  await converse('conv-s1', [...before, say('4:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'medium', time: T + 5_000 }), say('5:0', 'user', 'Go', { time: T + 5_000 }), say('6:0', 'assistant', 'Done.', { time: T + 9_000 })]);
  await client.evaluate(`__fixture.hook('s1',{hook_event_name:'Stop',session_id:'conv-s1',cli:'codex',agent:'codex',spale_archive_id:'arch-s1'})`);
  await settle(chips('s1', 'GPT-6.2 Astra', 'Medium'), 4000);
  await check('The first answer of the new run is what it answers with', chips('s1', 'GPT-6.2 Astra', 'Medium'));
  // The owner's case: continued with another model named on the command line.
  await saved('codex|arch-s2', { model: 'gpt-6.2-astra', effort: 'medium', efforts: {} });
  await client.evaluate(`__fixture.launch('s2',{model:'gpt-6.1-sol',started:${T}})`);
  await bind('arch-s2', 's2', 'codex', 'conv-s2');
  await converse('conv-s2', [say('1:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'xhigh', time: T - 1_000 }), say('2:0', 'user', 'Plan', { time: T - 1_000 }), say('3:0', 'assistant', 'Planned.', { time: T - 500 })]);
  await mount('s2', 'codex', 'arch-s2');
  await shown('s2', 'Planned.');
  await check('Continued with another -m, it shows that model until it answers, not the one its last answer was given by', chips('s2', 'GPT-6.1 Sol', 'Medium'));
  // A row that says no time of its own is told by the rows around it.
  await saved('codex|arch-s3', { model: 'gpt-6.2-astra', effort: 'low', efforts: {} });
  await client.evaluate(`__fixture.launch('s3',{started:${T}})`);
  await bind('arch-s3', 's3', 'codex', 'conv-s3');
  await converse('conv-s3', [say('1:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'xhigh', time: T - 1_000 }), say('2:0', 'system', '', { model: 'gpt-6.1-sol', effort: 'high' }), say('3:0', 'assistant', 'Done.')]);
  await mount('s3', 'codex', 'arch-s3');
  await shown('s3', 'Done.');
  await check('An answer with no time after the last one written before the start cannot be told older: it counts', chips('s3', 'GPT-6.1 Sol', 'High'));
  await saved('codex|arch-s4', { model: 'gpt-6.2-astra', effort: 'low', efforts: {} });
  await client.evaluate(`__fixture.launch('s4',{started:${T}})`);
  await bind('arch-s4', 's4', 'codex', 'conv-s4');
  await converse('conv-s4', [say('1:0', 'system', '', { model: 'gpt-6.1-sol', effort: 'high' }), say('2:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'xhigh', time: T - 1_000 }), say('3:0', 'assistant', 'Done.', { time: T - 900 })]);
  await mount('s4', 'codex', 'arch-s4');
  await shown('s4', 'Done.');
  await check('One with no time before a row written before the start is older too', chips('s4', 'GPT-6.2 Astra', 'Low'));

  // An agent that is not where its terminal's ssh went: nothing saved anywhere is read for it.
  await client.evaluate(`(__fixture.typed['e1|codex']={model:'gpt-6.1-sol',effort:'medium',efforts:{}},__fixture.sshTyped('e1',{host:'build-pc',user:'dev'}),__fixture.remote('e1','codex'),__fixture.prompt('e1',{host:'build-pc',user:'dev'}))`);
  await bind('arch-e1', 'e1', 'codex');
  await mount('e1', 'codex', 'arch-e1');
  await settle(chips('e1', 'GPT-6.1 Sol', 'Medium'));
  await check('At the first prompt of its ssh, a tile names what its CLI has saved there', chips('e1', 'GPT-6.1 Sol', 'Medium'));
  await client.evaluate(`__fixture.prompt('e1',{host:'inner',user:'dev'})`);
  await settle(`__fixture.model('e1')==='Model'`);
  const visitsE1 = await client.evaluate(`__fixture.asked('typed',{session:'e1'})`);
  await keys('e1', '/model\r');
  await delay(3600);
  await check('Once a prompt there shows another host, it names no saved model or effort, and nothing is read for it',
    `__fixture.model('e1')==='Model'&&__fixture.effort('e1')===null&&__fixture.asked('typed',{session:'e1'})===${visitsE1}`);
  await client.evaluate(`__fixture.prompt('e1',{host:'build-pc',user:'dev'})`);
  await settle(chips('e1', 'GPT-6.1 Sol', 'Medium'));
  await check('Back at the first host and user, what its CLI has saved there shows again', chips('e1', 'GPT-6.1 Sol', 'Medium'));
  await client.evaluate(`(__fixture.typed['e2|codex']={model:'gpt-6.2-astra',effort:'high',efforts:{}},__fixture.sshTyped('e2',{host:'lab-pc',user:'dev',port:2200}),__fixture.remote('e2','codex'),__fixture.typedCommand('e2','codex','sudo -u bob codex -m gpt-6.1-sol'))`);
  await bind('arch-e2', 'e2', 'codex');
  await mount('e2', 'codex', 'arch-e2');
  await settle(`__fixture.model('e2')==='GPT-6.1 Sol'`);
  await delay(300);
  await check('Started as another user (sudo -u), it names what its command line named, and the ssh\'s user\'s saved settings are not read',
    `${chips('e2', 'GPT-6.1 Sol', 'Effort')}&&__fixture.asked('typed',{session:'e2'})===0`);

  // What the agent's own screen says: read with no visit to the computer it is on.
  await client.evaluate(`(__fixture.typed['g1|codex']={model:'gpt-6.2-astra',effort:'low',efforts:{}},__fixture.sshTyped('g1',{host:'build-pc',user:'dev'}),__fixture.remote('g1','codex'),__fixture.prompt('g1',{host:'build-pc',user:'dev'}),__fixture.prompt('g1',{host:'inner',user:'root'}))`);
  await bind('arch-g1', 'g1', 'codex');
  await mount('g1', 'codex', 'arch-g1');
  await settle(`__fixture.model('g1')==='Model'`);
  await delay(300);
  const visitsG1 = await client.evaluate(`__fixture.asked('typed',{session:'g1'})`);
  await check('An agent a second hop away, where nothing saved can be read, names no model before its screen says one', `__fixture.model('g1')==='Model'&&__fixture.effort('g1')===null`);
  await client.evaluate(`__fixture.screen('g1',{cli:'codex',model:'gpt-6.1-sol',effort:'high'})`);
  await settle(chips('g1', 'GPT-6.1 Sol', 'High'));
  await check('It names the model and effort its own screen shows, and nothing is read over ssh for that',
    `${chips('g1', 'GPT-6.1 Sol', 'High')}&&__fixture.asked('typed',{session:'g1'})===${visitsG1}`);
  await client.evaluate(`__fixture.screen('g1',{cli:'codex',model:'gpt-6.2-astra',effort:'xhigh'})`);
  await settle(chips('g1', 'GPT-6.2 Astra', 'Extra High'));
  await check('A model picked in that agent\'s own list shows as soon as its screen shows it', chips('g1', 'GPT-6.2 Astra', 'Extra High'));
  await client.evaluate(`__fixture.screen('g1',{cli:'claude',model:'Fable 5.2',effort:'max'})`);
  await settle(`__fixture.model('g1')==='Model'`);
  await check('What the screen of another CLI says is not this agent\'s', `__fixture.model('g1')==='Model'&&__fixture.effort('g1')===null`);
  await client.evaluate(`__fixture.screen('g1',null)`);

  await client.evaluate(`__fixture.launch('g2',{cli:'codex',model:'gpt-6.1-sol',effort:'high'})`);
  await bind('arch-g2', 'g2', 'codex', 'conv-g2');
  await converse('conv-g2', []);
  await mount('g2', 'codex', 'arch-g2');
  await settle(chips('g2', 'GPT-6.1 Sol', 'High'));
  await client.evaluate(`__fixture.screen('g2',{cli:'codex',model:'gpt-6.2-astra',effort:'low'})`);
  await settle(chips('g2', 'GPT-6.2 Astra', 'Low'));
  await check('What the agent shows on its screen counts before what its command line asked for', chips('g2', 'GPT-6.2 Astra', 'Low'));
  await converse('conv-g2', [say('1:0', 'system', '', { model: 'gpt-6.1-sol', effort: 'medium' }), say('2:0', 'user', 'Go'), say('3:0', 'assistant', 'Done.')]);
  await client.evaluate(`__fixture.hook('g2',{hook_event_name:'Stop',session_id:'conv-g2',cli:'codex',agent:'codex',spale_archive_id:'arch-g2'})`);
  await settle(chips('g2', 'GPT-6.1 Sol', 'Medium'), 4000);
  await check('Its answer counts before its screen', chips('g2', 'GPT-6.1 Sol', 'Medium'));

  await saved('claude|', { cli: 'claude', cwd: '', model: 'claude-opus-5-5', effort: 'low', efforts: {} });
  await bind('arch-g3', 'g3', 'claude', 'conv-g3');
  await converse('conv-g3', []);
  await mount('g3', 'claude', 'arch-g3');
  await settle(`__fixture.model('g3')!==null`);
  await client.evaluate(`__fixture.screen('g3',{cli:'claude',model:'Fable 5.2',effort:'max'})`);
  await settle(chips('g3', 'Fable 5.2', 'Max'));
  await check('Claude Code\'s header names the model its run started on, by the name its list gives that model', chips('g3', 'Fable 5.2', 'Max'));
  await delay(20);
  await keys('g3', '/model\r');
  await settle(`__fixture.model('g3')!=='Fable 5.2'`, 4000);
  await check('After its model list was opened in its terminal, a header drawn before that no longer names its model', `__fixture.model('g3')!=='Fable 5.2'`);

  await check('No chat face started, resumed or wrote anything',`!__fixture.unexpected.some(name=>/create|start|resume|spawn|launch|restore|continu|recover|write|send/i.test(name))&&__fixture.sends.length===0`);
  results.unexpected = await client.evaluate('__fixture.unexpected');
  assert.deepEqual(results.errors, [], 'Page errors');
  assert.deepEqual(results.failures, [], results.failures.length + ' check(s) failed');
  results.pass = true;
}
main().catch(error => { results.pass = false; results.failure = error.stack; console.error(error.message); process.exitCode = 1; }).finally(async () => {
  if (client) {
    try { await client.call('Browser.close'); results.cleanup.browserCloseRequested = true; } catch (error) { results.cleanup.browserCloseError = String(error); }
    client.close();
  }
  if (browser) {
    for (let n = 0; n < 50 && !browserExited; n++) await delay(100);
    results.cleanup.browserExited = browserExited;
    if (!browserExited) { browser.kill(); results.cleanup.forcedRootCleanup = true; }
  }
  if (server) { await server.close(); results.cleanup.viteClosed = true; }
  fs.writeFileSync(path.join(artifact, 'results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ pass: results.pass, checks: results.checks.length, failed: results.failures.length, artifact, cleanup: results.cleanup }));
});
