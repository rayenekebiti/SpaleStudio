const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const root=path.resolve(__dirname,'..'),cache=new Map();
const context=vm.createContext({console,crypto:require('node:crypto').webcrypto,TextEncoder,Date,Map,Set,Promise,setTimeout,clearTimeout});
function load(rel){if(cache.has(rel))return cache.get(rel);const exports={};cache.set(rel,exports);const source=fs.readFileSync(path.join(root,rel),'utf8').replaceAll('import.meta.hot','undefined');const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;const require=id=>{assert(id.startsWith('.'),id);return load(path.posix.normalize(path.posix.join(path.posix.dirname(rel),id+'.ts')));};vm.runInContext('(function(exports,require){'+code+'\n})',context,{filename:rel})(exports,require);return exports;}
async function main(){
  const controller=load('src/renderer/lib/automation-technical-history.ts'),local=load('src/renderer/lib/local-technical-history.ts');
  const stored=new Map(),storage={getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,v),removeItem:k=>stored.delete(k)};
  const history=local.createLocalTechnicalHistory(storage,()=>1800000000000),port={read:()=>history.read(),clear:()=>history.clear()},active=async()=>{};
  history.setEnabled(true);const event={entity:'terminal',action:'state',ref:1,stage:'fit',geometry:{cols:80,rows:24}};history.append(event);history.flush();
  const page=await controller.technicalHistoryPage(port,0,1);assert.equal(page.events.length,1);assert.equal(page.revision.length,64);assert.equal(stored.size,1);
  await assert.rejects(controller.technicalHistoryPage(port,0,201),/technical-history page/);
  await assert.rejects(controller.clearTechnicalHistory(port,'stale',active),/changed/);assert.equal(history.read().total,1);
  await assert.rejects(controller.clearTechnicalHistory(port,page.revision,async()=>{throw Error('revoked');}),/revoked/);assert.equal(history.read().total,1);
  await assert.rejects(controller.clearTechnicalHistory(port,page.revision,async()=>history.append(event)),/changed/);assert.equal(history.read().total,2);
  const fresh=await controller.technicalHistoryPage(port,0,200);let exported;
  await controller.exportTechnicalHistory(port,fresh.revision,'D:/fixture/new.json',active,async(target,content)=>{exported={target,data:JSON.parse(content)};history.append(event);return {exported:true};});
  assert.equal(exported.target,'D:/fixture/new.json');assert.equal(exported.data.total,2);assert.equal(history.read().total,3);assert.equal(exported.data.enabled,true);
  const current=await controller.technicalHistoryPage(port,0,200),cleared=await controller.clearTechnicalHistory(port,current.revision,active);assert.equal(cleared.clearedInMemory,true);assert.equal(cleared.recordingEnabled,true);assert.equal(cleared.uploaded,false);assert.equal(history.read().total,0);assert.equal(stored.size,0);
  const broken=local.createLocalTechnicalHistory({getItem:()=>null,setItem:()=>{},removeItem:()=>{throw Error('disk');}},()=>1800000000000);broken.setEnabled(true);broken.append(event);const brokenPort={read:()=>broken.read(),clear:()=>broken.clear()},brokenPage=await controller.technicalHistoryPage(brokenPort,0,20);assert.equal((await controller.clearTechnicalHistory(brokenPort,brokenPage.revision,active)).persistenceConfirmed,false);
  const {executeMetadata}=load('src/renderer/lib/automation-metadata.ts'),calls=[];let enabled=true;
  const ctx=(operation,input={})=>({job:{operation,input},active:async()=>{if(!enabled)throw Error('revoked');},call:async(...args)=>{calls.push(args);return {fixture:true};}});
  for(const [operation,input,method,args]of [['trusted_folders_metadata',{offset:2,limit:10},'automationMetadataTrust',[2,10]],['provider_key_presence',{},'automationMetadataProviderKeys',[]],['mcp_servers_metadata',{},'automationMetadataMcp',[]]]){await executeMetadata(ctx(operation,input));assert.deepEqual(calls.at(-1),[method,...args]);}
  enabled=false;await assert.rejects(executeMetadata(ctx('provider_key_presence')),/revoked/);assert.equal(calls.length,3);
  enabled=true;
  const skills=(operation,value,after=()=>{})=>({...ctx(operation),call:async(...args)=>{calls.push(args);after();return value;}});
  const placed=await executeMetadata(skills('skills_placement',{placed:{claude:{'Ship-It':12,codex_rescue:13,'../escape':9,broken:-1},spalestudio:{draft:20,'Bad-Slug':30}},hub:{installed:true,running:true,ok:true,reason:'private-secret',machineId:'private-secret',signedInAs:'private-secret'},claudeRoot:'private-secret'}));
  assert.deepEqual(calls.at(-1),['skillsPlacement']);assert.equal(placed.placed.claude.length,2);assert.equal(placed.placed.spalestudio.length,1);assert(!Object.hasOwn(placed,'hub'));assert(!JSON.stringify(placed).includes('private-secret'));
  const placementMany=await executeMetadata(skills('skills_placement',{placed:{claude:Object.fromEntries(Array.from({length:501},(_,i)=>['skill-'+i,i]))}}));assert.equal(placementMany.placed.claude.length,500);
  {const value={placed:{claude:{},spalestudio:{}}};enabled=true;await assert.rejects(executeMetadata(skills('skills_placement',value,()=>{enabled=false;})),/revoked/);const before=calls.length;await assert.rejects(executeMetadata(skills('skills_placement',value)),/revoked/);assert.equal(calls.length,before);}
  const fragment=JSON.parse(fs.readFileSync(path.join(root,'src/shared/automation-additions-metadata.json'),'utf8'));assert.equal(fragment.length,4);assert(fragment.every(op=>op.effect==='read'&&op.inputSchema.additionalProperties===false));assert.equal(fragment.find(op=>op.name==='skills_placement').domain,'skills');
  const reports=JSON.parse(fs.readFileSync(path.join(root,'src/shared/automation-additions-reports.json'),'utf8'));assert.equal(reports.find(op=>op.name==='reports_technical_export').inputSchema.properties.path['x-project-path'],true);
  console.log('PASS metadata and actual technical history: exact revisions, revocation, clear/export, fixed read ports, bounded Skills metadata, secret/prose/path omission, post-read revocation.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
