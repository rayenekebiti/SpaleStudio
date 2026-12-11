import assert from 'node:assert/strict';
import fs from 'node:fs';
import { prepareGovernedCommand, registerTerminalAdmission, startTerminalWithAdmission } from '../src/renderer/lib/resource-command';
import { providerBin, providerId, resolveAgentCli, buildResourceProfile, resolvedShellCommand } from '../src/renderer/lib/resource-provider';
import { AGENT_CLIS } from '../src/shared/agent-clis';
import resourceAdapters from '../src/shared/provider-resource-adapters.json';

const tick = () => new Promise(resolve => setTimeout(resolve, 1));
let checks = 0;
function fixture() {
  const calls: string[] = [];
  const updates = new Set<() => void>();
  const exits = new Set<(id: string, code: number) => void>();
  const data = new Set<(id:string,data:string)=>void>();
  let admission = 'admitted';
  let requestCount=0;
  const starts: any[]=[];
  let start: ()=>Promise<boolean> = async()=>true;
  let check: () => Promise<{ok:boolean;reason?:string}> = async () => ({ok:true});
  let created: any;
  let requested: any;
  (globalThis as any).window = { spalestudio: {
    onResourceUpdate: (cb: () => void) => { updates.add(cb); return () => updates.delete(cb); },
    onTerminalExit: (cb: (id:string,code:number)=>void) => { exits.add(cb); return () => exits.delete(cb); },
    onTerminalData: (cb:(id:string,chunk:string)=>void) => {data.add(cb);return()=>data.delete(cb);},
    resourceRequest: async (req:any) => { calls.push('request'); requested=req; requestCount++; return {status:admission,ticket:admission==='admitted'?'ticket-'+requestCount:undefined,reason:'commit reserve'}; },
    resourceCancel: async () => { calls.push('cancel'); },
    terminalCreate: async (opts:any) => {calls.push('create');created=opts;return {id:'test-terminal',cwd:opts.cwd,type:'terminal'};},
    terminalStart: async (id:string,cols:number,rows:number,admission:any) => {calls.push('start');starts.push({id,cols,rows,admission});return start();},
    terminalCheckAgentStart: async () => {calls.push('check');return check();},
    terminalWrite: async (_id:string,line:string) => {calls.push('write:'+line);},
    terminalClose: async () => {calls.push('close');},
    cliResolve: async (bin:string) => {calls.push('resolve:'+bin);return {file:bin+'.exe',args:[],resolvedFrom:bin+'.exe'};},
  }};
  return { calls,updates,exits,data,starts,start(fn:()=>Promise<boolean>){start=fn;},get created(){return created;},get requested(){return requested;},
    admission(value:string){admission=value;},check(value:typeof check){check=value;},
    wake(){for(const cb of [...updates])cb();},exit(){for(const cb of [...exits])cb('test-terminal',0);},
  };
}
const options = (command='custom wrapper') => ({command,provider:'unknown',owner:'workspace:test',terminal:{cwd:'C:/test',shell:'cmd.exe',resourceProfile:{variant:'custom wrapper'}}});

async function main() {
  {
    const f=fixture(); f.admission('queued');
    const pending=prepareGovernedCommand(options());
    await tick(); assert.equal(f.calls.includes('create'),false);
    f.admission('admitted');f.wake();
    const prepared=await pending;
    assert.equal(f.created.resourceProvider,'unknown');
    assert.ok(f.created.resourceTicket.startsWith('ticket-'));
    assert.deepEqual(f.requested.profile,{variant:'custom wrapper'});
    await prepared.start('custom wrapper',{settleMs:0});
    assert.ok(f.calls.indexOf('start') < f.calls.indexOf('check'));
    assert.equal(f.calls.at(-1),'write:custom wrapper\r');
    await prepared.close();assert.equal(f.updates.size,0);assert.equal(f.exits.size,0);checks++;
  }
  {
    const f=fixture();f.admission('queued');const controller=new AbortController();
    const pending=prepareGovernedCommand({...options(),signal:controller.signal});
    await tick();controller.abort();await assert.rejects(pending,/cancelled/);
    assert.equal(f.calls.includes('create'),false);assert.ok(f.calls.includes('cancel'));
    assert.equal(f.updates.size,0);checks++;
  }
  {
    const f=fixture();const controller=new AbortController();
    const pending=prepareGovernedCommand({...options(),signal:controller.signal},async opts=>{
      const session=await window.spalestudio.terminalCreate(opts);controller.abort();return session;
    });
    await assert.rejects(pending,/cancelled/);assert.equal(f.calls.filter(x=>x==='close').length,1);
    assert.ok(f.calls.includes('cancel'));checks++;
  }
  {
    const f=fixture();f.check(async()=>({ok:false,reason:'RESOURCE_DEFERRED: commit headroom'}));
    const prepared=await prepareGovernedCommand(options('claude --resume opaque-id'));
    const first=prepared.start('claude --resume opaque-id',{settleMs:0});
    const second=prepared.start('claude --resume opaque-id',{settleMs:0});
    await assert.rejects(prepared.start('must not substitute a different command'),/Queued command changed/);
    assert.equal(first,second);await tick();await tick();
    assert.equal(f.calls.some(x=>x.startsWith('write:')),false);
    f.check(async()=>({ok:true}));f.wake();await first;
    assert.equal(f.calls.filter(x=>x.startsWith('write:')).length,1);
    await prepared.close();assert.equal(f.updates.size,0);assert.equal(f.exits.size,0);checks++;
  }
  {
    const f=fixture();f.check(async()=>({ok:false,reason:'No lease belongs to this session'}));
    const prepared=await prepareGovernedCommand(options('do not run'));
    await assert.rejects(prepared.start('do not run',{settleMs:0}),/No lease/);
    assert.equal(f.calls.some(x=>x.startsWith('write:')),false);assert.ok(f.calls.includes('close'));
    assert.equal(f.updates.size,0);checks++;
  }
  {
    const f=fixture();f.check(async()=>({ok:false,reason:'RESOURCE_DEFERRED: high load'}));
    const prepared=await prepareGovernedCommand(options('do not run'));
    const start=prepared.start('do not run',{settleMs:0});
    await tick();await tick();f.exit();await assert.rejects(start,/cancelled/);
    assert.equal(f.calls.some(x=>x.startsWith('write:')),false);
    assert.ok(f.calls.includes('cancel'));assert.equal(f.exits.size,0);checks++;
  }
  {
    const f=fixture();
    for(const provider of AGENT_CLIS) {
      const adapter=resourceAdapters[provider.id as keyof typeof resourceAdapters];
      assert.deepEqual(provider.resourceConfigFiles,adapter.resourceConfigFiles,'native and renderer share one config declaration');
      assert.equal(providerBin(provider.id),provider.bin);assert.equal(providerId(provider.bin),provider.id);
      await resolveAgentCli(provider.id);assert.equal(f.calls.at(-1),'resolve:'+provider.bin);
      const profile=buildResourceProfile(provider.id,{file:'cmd.exe',args:['/c','C:/cli.cmd'],resolvedFrom:'C:/cli.cmd'},'C:/project','plan');
      assert.equal(profile.executable,'cmd.exe');assert.ok(profile.args!.includes('C:/cli.cmd'));assert.equal(profile.variant,'plan');assert.ok(profile.configFiles!.length);
      profile.configFiles!.push('mutated');assert.equal(provider.resourceConfigFiles!.includes('mutated'),false);
    }
    assert.equal(providerBin('future-agent'),'future-agent');
    const selected=buildResourceProfile('claude',{file:'claude.exe',args:[]},'C:\\repo\\project');
    assert.ok(selected.configJsonPointers!['~/.claude.json'].includes('/projects/C:\\repo\\project/mcpServers'));
    assert.ok(selected.configJsonPointers!['~/.claude.json'].includes('/projects/C:~1repo~1project/mcpServers'));
    checks++;
  }

  {
    const f=fixture();
    f.start(async()=>{f.admission('queued');throw new Error('RESOURCE_DEFERRED: pressure changed before native spawn');});
    const prepared=await prepareGovernedCommand(options('resume existing native ID'));
    const pending=prepared.start('resume existing native ID',{settleMs:0});
    await tick();await tick();
    assert.equal(f.calls.filter(x=>x==='create').length,1);
    assert.equal(f.calls.some(x=>x.startsWith('write:')),false);
    f.start(async()=>true);f.admission('admitted');f.wake();await pending;
    assert.equal(f.starts.length,2);assert.equal(f.starts[0].id,f.starts[1].id);
    assert.notEqual(f.starts[0].admission.resourceTicket,f.starts[1].admission.resourceTicket);
    assert.equal(f.calls.filter(x=>x==='create').length,1,'pressure retry cannot replace the native terminal identity');
    assert.equal(f.calls.filter(x=>x.startsWith('write:')).length,1);
    await prepared.close();checks++;
  }
  {
    const f=fixture();const controller=new AbortController();let cleanups=0;
    f.start(async()=>{f.admission('queued');throw new Error('RESOURCE_DEFERRED: expired ticket');});
    registerTerminalAdmission('test-terminal',{request:{id:'restored-request',provider:'codex',owner:'restore',priority:'interactive'},ticket:'old-ticket',signal:controller.signal},()=>cleanups++);
    const start=startTerminalWithAdmission('test-terminal',83,27);
    await tick();await tick();controller.abort();await assert.rejects(start,/cancelled/);
    assert.equal(f.calls.some(x=>x.startsWith('write:')),false);
    assert.equal(f.starts[0].cols,83);assert.equal(f.starts[0].rows,27);
    assert.equal(f.updates.size,0);assert.equal(f.exits.size,0);
    assert.equal(cleanups,1,'cleanup once despite abort and the rejected start finally');
    checks++;
  }

  {
    const binary={file:'C:\\CLI Folder\\claude.exe',args:[],resolvedFrom:'C:\\CLI Folder\\claude.exe'};
    assert.equal(resolvedShellCommand(binary,'cmd.exe',['--resume','session-id']),'"C:\\CLI Folder\\claude.exe" "--resume" "session-id"');
    assert.equal(resolvedShellCommand(binary,'pwsh.exe',['--teleport']),"& 'C:\\CLI Folder\\claude.exe' '--teleport'");
    const wrapper={file:'cmd.exe',args:['/d','/s','/c','C:\\CLI Folder\\codex.cmd'],resolvedFrom:'C:\\CLI Folder\\codex.cmd'};
    assert.ok(resolvedShellCommand(wrapper,'cmd.exe').startsWith('call "C:\\CLI Folder\\codex.cmd"'));
    assert.ok(resolvedShellCommand(wrapper,'bash.exe').startsWith("MSYS_NO_PATHCONV=1 cmd.exe /d /s /c "));
    const cline=buildResourceProfile('cline',binary,'C:/project');
    assert.ok(cline.configJsonPointers!['~/.cline/data/settings/providers.json'].includes('/providers/*/settings'));
    assert.equal(cline.configJsonPointers!['~/.cline/data/settings/providers.json'].some(pointer=>pointer.includes('updatedAt')),false);
    checks++;
  }

  {
    const f=fixture();const controller=new AbortController();let released=0;
    registerTerminalAdmission('test-terminal',{request:{id:'hidden',provider:'claude',owner:'workspace',priority:'background'},signal:controller.signal},()=>released++);
    for(const cb of [...f.data])cb('test-terminal','native agent started');
    controller.abort();
    assert.equal(released,1);
    assert.equal(f.calls.includes('close'),false,'workspace cancellation cannot kill an already active hidden agent');
    assert.equal(f.data.size,0);assert.equal(f.exits.size,0);checks++;
  }
  {
    const read=(p:string)=>fs.readFileSync(p,'utf8');
    const claude=read('src/renderer/components/panels/ClaudeSessionsPanel.tsx');
    assert.ok(claude.includes('createCommandSession'));assert.ok(!claude.includes('terminalWrite'));
    assert.ok(claude.includes("cliArgs: ['--resume', s.id]"));assert.ok(claude.includes("cliArgs: ['--teleport']"));
    const handoff=read('src/renderer/components/terminal/menu/handoff-engine.ts');
    assert.ok(handoff.includes('prepareGovernedCommand'));assert.ok(!handoff.includes('window.spalestudio.terminalCreate('));
    assert.ok(handoff.includes('prepared!.start('));assert.ok(handoff.includes('events.signal'));assert.ok(handoff.includes('prepareAgentCli(id)'));
    const workspace=read('src/renderer/components/workspace/WorkspaceRail.tsx');
    assert.ok(workspace.includes('createCommandSession({ cwd'));assert.ok(!workspace.includes('seedCommands'));
    const restored=read('src/renderer/App.tsx');assert.match(restored,/prepareAgentCli\(cliId(?:,|\))/);
    // A resumed agent (typed into its shell) has its folder pre-trusted like a fresh launch: Claude never saves
    // the home folder's trust itself, so without this it asks again after every reopen.
    assert.ok(read('src/renderer/lib/create-terminal-session.ts').includes('autoConfirmTrust: options.cli ? true : undefined'));
    assert.match(read('src-tauri/src/term.rs'),/\(launch\.is_some\(\) \|\| cli_id\.is_some\(\)\) && opts\.get\("autoConfirmTrust"\)/);
    checks++;
  }
  {
    const f=fixture();f.admission('queued');const input=options('immutable command');
    const pending=prepareGovernedCommand(input);await tick();input.command='changed';input.terminal.resourceProfile.variant='changed';
    assert.equal(f.requested.launchWitness.shellCommand,'immutable command');assert.equal(f.requested.launchWitness.terminal.resourceProfile.variant,'custom wrapper');
    f.admission('admitted');f.wake();const prepared=await pending;
    await assert.rejects(prepared.start('changed'),/Queued command changed/);assert.equal(f.calls.includes('start'),false);
    await prepared.start('immutable command',{settleMs:0});assert.equal(f.calls.at(-1),'write:immutable command\r');await prepared.close();checks++;
  }
  console.log('PASS '+checks+' provider launch route scenarios, including all '+AGENT_CLIS.length+' aliases/profiles; no real provider launched.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
