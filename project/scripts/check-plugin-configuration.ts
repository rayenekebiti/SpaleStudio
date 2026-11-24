import { isExistingUnrealBridge, entryMatches, matchesCatalogue } from '../src/renderer/components/plugins/plugin-install';
import assert from 'node:assert/strict';
import { CATALOGUE, readCatalogue } from '../src/renderer/components/plugins/catalogue';
import { configuredPlugin, initialInputs, validInput } from '../src/renderer/components/plugins/plugin-configuration';
let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed++; console.log('PASS ' + name); };
const plugin = (id: string) => structuredClone(CATALOGUE.find(p => p.id === id)!);
const rejects = (value: unknown) => assert.equal(readCatalogue({plugins:[value]}).plugins.length, 0);
for (const url of ['http://localhost:8000/mcp', 'http://127.0.0.1.evil.test:8000/mcp', 'http://127.0.0.1:8000/mcp?token=x', 'http://127.0.0.1:65536/mcp', 'http://user@127.0.0.1:8000/mcp']) {
 check('rejects lookalike/local URL ' + url, () => { const p=plugin('unreal'); p.transport={kind:'http',url,loopback:true}; rejects(p); });
}
check('local endpoint cannot receive OAuth credentials',()=>{const p=plugin('unreal');p.connect='oauth';rejects(p);});
for (const id of ['blender','quickbooks']) {
 check(id+' source must drive the actual executable',()=>{const p=plugin(id);if(p.transport.kind==='stdio')p.transport.args=['-y','unreviewed@latest',p.transport.source!];rejects(p);});
 check(id+' rejects appended executable flags',()=>{const p=plugin(id);if(p.transport.kind==='stdio')p.transport.args.push('--execute=unreviewed');rejects(p);});
 check(id+' rejects moving branch in source',()=>{const p=plugin(id);if(p.transport.kind==='stdio')p.transport.source=p.transport.source!.replace(/[a-f0-9]{40}/,'main');rejects(p);});
}
check('setup environment cannot move between vendors',()=>{const p=plugin('youtube');p.inputs=plugin('googleads').inputs;rejects(p);});
check('identifier cannot be reclassified as file',()=>{const p=plugin('googleads');p.inputs![0].kind='file';rejects(p);});
const credentials=plugin('googleads').inputs!.find(i=>i.id==='credentials')!;
for(const path of ['relative.json','\\\\server\\share\\keys.json','C:/safe/../keys.json','C:/safe/&calc.json','C:/safe/keys.json\u0000']) {
 check('unsafe local input '+JSON.stringify(path),()=>assert.equal(validInput(credentials,path),false));
}
check('paths with spaces and both drive slash styles work',()=>{assert(validInput(credentials,'C:/User Data/keys.json'));assert(validInput(credentials,'C:\\User Data\\keys.json'));});
check('wrong executable cannot replace Unity relay',()=>assert.equal(validInput(plugin('unity').inputs![0],'C:/Windows/System32/cmd.exe'),false));
check('missing values cannot create configuration',()=>assert.equal(configuredPlugin(plugin('googleads'),{project:'cloud-project'}),null));
check('configuration binds declared values only and preserves original',()=>{const original=plugin('googleads');const configured=configuredPlugin(original,{project:'cloud-project',credentials:'C:/User Data/keys.json',PATH:'malicious'})!;assert(configured);assert.equal(configured.transport.kind,'stdio');if(configured.transport.kind==='stdio'){assert.deepEqual(configured.transport.env,{GOOGLE_PROJECT_ID:'cloud-project',GOOGLE_APPLICATION_CREDENTIALS:'C:/User Data/keys.json'});}assert.deepEqual(initialInputs(configured),{project:'cloud-project',credentials:'C:/User Data/keys.json'});assert.deepEqual(initialInputs(original),{project:'',credentials:''});});
check('QuickBooks keeps requested defaults with selected token path',()=>{const p=configuredPlugin(plugin('quickbooks'),{tokens:'C:/User Data/tokens.env'})!;if(p.transport.kind==='stdio')assert.deepEqual(p.transport.env,{QUICKBOOKS_DISABLE_WRITE:'true',QUICKBOOKS_DISABLE_UPDATE:'true',QUICKBOOKS_DISABLE_DELETE:'true',QUICKBOOKS_TOKEN_STORE_PATH:'C:/User Data/tokens.env'});});
check('all configured integration vendors remain',()=>{assert.equal(CATALOGUE.length,31);for(const id of ['x','apollo','vidiq','higgsfield','fal','youtube','github','linear','stripe','revenuecat','gmail','supabase','vercel','shopify','slack','notion','sentry','resend','metaads','googleads','blender','unreal','unity','quickbooks','cloudflare-workers','cloudflare-docs'])assert(CATALOGUE.some(p=>p.id===id));});
check('registry arguments reject Windows environment expansion', () => {
  const p = plugin('youtube');
  assert.equal(p.transport.kind, 'stdio');
  if (p.transport.kind === 'stdio') p.transport.args.push('%SPALE_CMD_ARG%');
  const result = readCatalogue({ plugins: [p] });
  assert.equal(result.plugins.length, 0);
  assert.match(result.rejected[0]?.reason ?? '', /argument means something to a shell/);
});
const unrealBridge = { name: 'unreal', enabled: true, transport: 'stdio' as const, command: 'C:/fixture/Unreal-Codex-Bridge/.venv/Scripts/python.exe', args: ['C:/fixture/Unreal-Codex-Bridge/bridge.py'], env: { UNREAL_ENGINE_ROOT: '' }, url: null, headers: {} };
check('existing Codex Unreal bridge is discovered without changing official recipe identity',()=>{assert(isExistingUnrealBridge(unrealBridge));assert.equal(entryMatches(plugin('unreal'),unrealBridge),false);assert.equal(matchesCatalogue(plugin('unreal'),unrealBridge),false);});
check('native Windows path separators are recognized',()=>assert(isExistingUnrealBridge({...unrealBridge,command:unrealBridge.command.replaceAll('/',String.fromCharCode(92)),args:unrealBridge.args.map(a=>a.replaceAll('/',String.fromCharCode(92)))})));
check('renaming existing Unreal bridge does not hide it',()=>assert(isExistingUnrealBridge({...unrealBridge,name:'my-editor'})));
check('disabled bridge remains discoverable as installed configuration',()=>assert(isExistingUnrealBridge({...unrealBridge,enabled:false})));
for(const extra of [{command:'node'}, {args:['C:/fixture/other/bridge.py']}, {args:['C:/fixture/NotUnreal-Codex-Bridge/bridge.py']}, {args:['-c','C:/fixture/Unreal-Codex-Bridge/bridge.py']}, {env:{}}, {transport:'http' as const,command:null,args:[],url:'http://127.0.0.1:8000/mcp'}]) {
 check('unrelated or ambiguous Unreal setup rejected '+JSON.stringify(extra),()=>assert.equal(isExistingUnrealBridge({...unrealBridge,...extra}),false));
}
check('official Unreal HTTP recipe remains distinct',()=>{const e={...unrealBridge,transport:'http' as const,command:null,args:[],env:{},url:'http://127.0.0.1:8000/mcp'};assert(entryMatches(plugin('unreal'),e));assert.equal(isExistingUnrealBridge(e),false);});
console.log(`${passed} plugin configuration checks passed`);
