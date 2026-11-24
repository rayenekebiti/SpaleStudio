import assert from 'node:assert/strict';
import { HOOK_ADDONS, HOOK_BUNDLE_REVISION, type HookAddonSnapshot } from '../src/shared/addons';
import { runSetupHooks, setupHookCandidates } from '../src/shared/setup-addons';
import { setupCatalog } from '../src/shared/setup-plan';

async function main() {
  const snapshot = (): HookAddonSnapshot => ({ schema: 1, bundleRevision: HOOK_BUNDLE_REVISION, available: true, nodeAvailable: true,
    listener: { listening: false }, providers: HOOK_ADDONS.map(row => ({ ...row, capabilities:[...row.capabilities],
      cliAvailable: row.id === 'claude', configuration: 'missing', state: row.id === 'claude' ? 'missing' : 'provider-missing' })) });
  let s = snapshot(); let calls: string[] = [];
  assert(!setupCatalog('win32').some(row => row.id === 'claude-skill'), 'phantom skill must not enter tool installer');
  assert.deepEqual(setupHookCandidates(s, new Set(['cli:codex'])), ['claude','codex']);
  assert.deepEqual(setupHookCandidates({...s,available:false}, new Set(['cli:codex'])), []);
  const deps = { load: async () => { calls.push('load'); return s; }, cancelled: () => false, progress: () => {},
    install: async(id:string) => { calls.push(id); s = {...s, listener:{listening:true},providers:s.providers.map(row => row.id === id ? {...row,configuration:'current',state:'current'}:row)}; return {ok:true,snapshot:s}; } };
  let result = await runSetupHooks(['claude','claude','codex'],deps);
  assert.deepEqual(calls,['load','claude']);
  assert.equal(result[0].ok,true); assert.equal(result[1].ok,false);
  assert.match(result[1].error!,/Install this agent first/);
  calls=[]; result=await runSetupHooks(['claude'],deps); assert.deepEqual(calls,['load']); assert.equal(result[0].ok,true);
  s=snapshot(); s.providers[1].cliAvailable=true;s.providers[1].state='missing'; calls=[];
  result=await runSetupHooks(['claude','codex'],{...deps,install:async id => id==='claude' ? {ok:false,error:'kept custom configuration',snapshot:s} : deps.install(id)});
  assert.deepEqual(result.map(row=>row.ok),[false,true]);
  s=snapshot();result=await runSetupHooks(['claude'],{...deps,install:async()=>({ok:true,snapshot:s})});assert.equal(result[0].ok,false,'success without verified state is failure');
  calls=[];result=await runSetupHooks(['claude'],{...deps,cancelled:()=>true});assert.deepEqual(calls,['load']);assert.match(result[0].error!,/Stop/);
  s=snapshot(); s.nodeAvailable=false; s.providers[0].configuration='current';s.providers[0].state='current';
  assert.deepEqual(setupHookCandidates(s,new Set(['node'])),['claude'],'missing Node must remain repairable');
  s=snapshot();s.providers[0].configuration='conflict';s.providers[0].state='conflict';calls=[];
  result=await runSetupHooks(['claude'],deps);assert.deepEqual(calls,['load']);assert.equal(result[0].ok,false);
  assert.deepEqual(setupHookCandidates(s,new Set()),[]);
  console.log('PASS setup addons: recommendations, offline-local runner, provider rescan, partial failures, verified outcomes, cancellation and conflict preservation');
}
void main().catch(error=>{console.error(error);process.exitCode=1});
