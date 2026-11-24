const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const disk = new Map(); let refuseStorage = false;
global.localStorage = { getItem: key => disk.get(key) ?? null, setItem: (key, value) => { if (refuseStorage) throw Error('blocked'); disk.set(key, value); } };
global.window = { clearTimeout, setTimeout, spalestudio: {} };
const caps = [
  { provider:'claude', installed:true, modes:['ask','acceptEdits','fullAccess','readOnly'], supportsPlan:true,
    models:[{id:'sonnet',isDefault:true,efforts:[{id:'low'},{id:'high'}]},{id:'opus',efforts:[{id:'high'},{id:'max'}]}] },
  { provider:'codex', installed:true, modes:['ask','readOnly'], supportsPlan:false,
    models:[{id:'gpt',isDefault:true,efforts:[{id:'low'},{id:'high'}]}] },
  { provider:'missing', installed:false, modes:[], supportsPlan:false, models:[] },
];
function load(file, ports={}) {
  const code = esbuild.transformSync(fs.readFileSync(path.join(root,file),'utf8'), {loader:'ts', format:'cjs', target:'es2022'}).code;
  const module = {exports:{}};
  new Function('require','module','exports',code)(id => id in ports ? ports[id] : require(id),module,module.exports);
  return module.exports;
}
const prefs = load('src/renderer/lib/chat-preferences.ts');
const pstore = prefs.useChatPreferencesStore;
let checks = 0;
function check(name, condition) { assert.ok(condition,name); checks++; console.log('PASS '+name); }
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
const defaults = () => prefs.preferredChatConfig(caps,'D:/fallback','codex');
const select = (provider, patch, change) => prefs.rememberChatPreferences(provider,patch,caps,change);
const draftPort = { pendingDrafts:new Map(), chatDraftKey:id=>'chat:'+id, MAX_AGENT_DRAFT_BYTES:16384,
  observeAgentDraftRevision(){}, draftByteLength:value=>Buffer.byteLength(value), saveDraft:async()=>{},
  trackPendingAgentSend:task=>task, replaceAgentDraftRevision(){}, waitForAgentDraftSave:async()=>{} };
const projectPort = { useProjectStore: require('zustand').create(() => ({ currentProject: null })) };
const chat = load('src/renderer/stores/chat-store.ts', {
  '../lib/chat-preferences':prefs, '../components/terminal/agent-session-gui-drafts':draftPort, './project-store':projectPort,
});
const store = chat.useChatStore;
const mk = (id, patch={}) => ({id,title:id,provider:'claude',cwd:'D:/owned',model:'sonnet',effort:null,mode:'ask',plan:false,status:'idle',hasContent:false,createdAt:1,updatedAt:1,...patch});
let nativeMode = 'ack'; const calls=[], waiting=[];
window.spalestudio.chatThreads = async (op,input) => {
  calls.push({op,input}); assert.equal(op,'configure');
  if(nativeMode==='wait')await new Promise(resolve=>waiting.push(resolve));
  if(nativeMode==='fail')return {ok:false,error:'Fixture refused configuration'};
  if(nativeMode==='missing')return {ok:true};
  const {id,...patch}=input;
  return {...(nativeMode==='missing-ok'?{}:{ok:true}),thread:mk(id,{...store.getState().threads[id],...patch})};
};
async function main() {
  store.setState({providers:caps});
  select('claude',{provider:'claude',model:'opus',effort:'max',mode:'fullAccess',plan:true,cwd:'D:/chosen'});
  check('all six explicit controls become new-chat defaults',same(defaults(),{provider:'claude',cwd:'D:/chosen',model:'opus',effort:'max',mode:'fullAccess',plan:true}));
  const reloaded=load('src/renderer/lib/chat-preferences.ts');
  check('a fresh module reload restores persisted choices',same(reloaded.preferredChatConfig(caps,''),defaults()));
  const before=JSON.stringify(pstore.getState().preferences);
  store.setState({threads:{old:mk('old',{provider:'codex',model:'gpt'})},items:{old:[]}});store.getState().select('old');
  check('selecting an old thread never replaces remembered choices',JSON.stringify(pstore.getState().preferences)===before);
  select('codex',{provider:'codex',model:'gpt',effort:'high',mode:'readOnly',plan:false});
  const claude=prefs.chatConfigForProvider(caps,'claude','');
  check('switching providers can restore each provider independently',claude.model==='opus'&&claude.effort==='max'&&claude.plan&&defaults().provider==='codex'&&defaults().mode==='readOnly');
  select('claude',{provider:'claude',model:null,effort:null});
  check('explicit Automatic and default effort stay null',defaults().provider==='claude'&&defaults().model===null&&defaults().effort===null);
  const stale = {version:1,provider:'missing',folder:'D:/safe',providers:{codex:{model:'deleted-model',effort:'max',mode:'fullAccess',plan:true}}};
  const fallback=prefs.resolveChatPreferences(stale,caps,'','codex');
  check('unavailable provider and unsupported model/effort/mode/plan fall back safely',same(fallback,{provider:'codex',cwd:'D:/safe',model:null,effort:null,mode:'ask',plan:false}));
  const parsed=prefs.parseChatPreferences({version:1,provider:'bad name',folder:'D:/x\nsecret',providers:{claude:{model:'bad\nflag',effort:{secret:'no'},mode:'unsafe',plan:'yes',text:'private'}},threadId:'private'});
  check('malformed storage cannot inject config or conversation fields',same(parsed,{version:1,providers:{claude:{}}}));
  const older=prefs.beginChatPreferenceChange(), newer=prefs.beginChatPreferenceChange();
  select('claude',{model:'opus',effort:'max'},newer); select('claude',{model:'sonnet',effort:'low'},older);
  check('a late older acknowledgement cannot replace newer choices',defaults().model==='opus'&&defaults().effort==='max');
  store.setState({providers:caps,threads:{draft:mk('draft')},items:{draft:[]},busy:{}});
  nativeMode='wait';const held=store.getState().configure('draft',{model:'sonnet',effort:'high'});
  check('pending configuration retains prior preferences',defaults().model==='opus'&&store.getState().busy.draft==='configuration');
  const beforeCalls=calls.length;await store.getState().configure('draft',{mode:'readOnly'});
  check('a busy configuration does not issue a second write',calls.length===beforeCalls&&defaults().mode==='fullAccess');
  waiting.shift()();await held;
  check('only acknowledged configuration changes update defaults',defaults().model==='sonnet'&&defaults().effort==='high');
  nativeMode='fail';const retained=JSON.stringify(pstore.getState().preferences);await store.getState().configure('draft',{model:'opus'});
  check('failed native configuration keeps previous defaults and surfaces error',JSON.stringify(pstore.getState().preferences)===retained&&store.getState().errors.draft.includes('refused'));
  nativeMode='missing';await store.getState().configure('draft',{mode:'readOnly'});
  check('an incomplete native acknowledgement never manufactures saved settings',JSON.stringify(pstore.getState().preferences)===retained&&store.getState().threads.draft.mode==='ask');
  nativeMode='missing-ok';await store.getState().configure('draft',{mode:'readOnly'});
  check('a matching record without explicit success is not a save acknowledgement',JSON.stringify(pstore.getState().preferences)===retained);
  nativeMode='ack';await store.getState().configure('draft',{cwd:'D:/confirmed-folder'});
  check('acknowledged explicit folder becomes the next-chat folder',defaults().cwd==='D:/confirmed-folder');
  refuseStorage=true;select('claude',{mode:'readOnly'});
  check('storage failure remains usable but reports that persistence failed',defaults().mode==='readOnly'&&pstore.getState().error.includes('could not be remembered'));
  refuseStorage=false;select('claude',{mode:'ask'});
  check('a later successful save clears the persistence error',pstore.getState().error==='');
  const nativeBefore=calls.length;defaults();prefs.chatConfigForProvider(caps,'codex','');
  check('reading or resolving preferences never starts a native operation',calls.length===nativeBefore);
  console.log(checks+' Chat preference checks passed; isolated ports only.');
}
main().catch(error=>{console.error(error);process.exitCode=1});