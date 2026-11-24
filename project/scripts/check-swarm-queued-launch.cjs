const fs = require('node:fs'), assert = require('node:assert/strict'), vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const ts = require('typescript');
function declaration(file, name) {
  const source = fs.readFileSync(file, 'utf8'), sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const node = sf.statements.find(n => n.name?.getText(sf) === name);
  assert.ok(node, name); return node.getText(sf).replace(/^export\s+/, '');
}
const launcher = 'src/renderer/lib/swarm/launcher.ts', creator = 'src/renderer/lib/create-terminal-session.ts';
const source = ['SwarmSpawnError', 'installedCliResolution', 'choicesFor', 'spawnSwarmAgent'].map(n => declaration(launcher,n)).join('\n')
  + '\n' + declaration(creator,'createTerminalSession')
  + '\nthis.spawn=spawnSwarmAgent;';
const compiled = ts.transpileModule(source, { compilerOptions: { target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS } }).outputText;
function fixture(options = {}) {
  const calls = { queue:[], create:[], launch:[], raw:[], cancel:[], prompts:[], hooks:0, prepare:0, resolve:0, internal:0, memory:0, watchdog:0, cline:0, refusals:[] };
  const settings = { terminal:{ defaultShell:'C:/Windows/cmd.exe' } };
  const cli = { resolvedFrom:'C:/Tools/codex.exe', file:'C:/Tools/codex.exe', args:[], version:'fixture' };
  const caps = { model:{ flag:'--model' } };
  const signal = new AbortController().signal;
  const scope = '1234567890abcd';
  const config = { agentType:'codex', label:'Builder 1', role:'builder', launchMode:'normal', autoApprove:false, model:'initial-model', mailToken:'private-mail-token-fixture-123456', resourceNonce:'nonce' };
  const input = { workspaceId:'workspace', rootPath:'D:/fixture', scopeId:scope, config, index:0, prompt:'original mission', ...options.input };
  const sandbox = {
    console, crypto:webcrypto, TextEncoder, Uint8Array, AbortController, DOMException, setTimeout, clearTimeout,
    AGENT_CLI_BY_ID:{ codex:{ name:'Codex', resumeStrategy:'native-id', resumeTemplate:'resume' }, cline:{name:'Cline'} },
    loadSwarmPermissions:async()=>{}, effectiveSwarmMode:value=>value,
    reportSwarmRefusal:(...args)=>calls.refusals.push(args),
    prepareAgentCli:async()=>{calls.prepare++;return cli;}, resolveAgentCli:async()=>{calls.resolve++;return cli;},
    buildResourceProfile:(_provider,resolution,cwd)=>({ executable:resolution.resolvedFrom,cwd }),
    useSettingsStore:{getState:()=>({settings})}, useCliCapsStore:{getState:()=>({caps:{codex:caps},ensureLoaded:async()=>caps})},
    swarmPaths:root=>({bin:root+'/.spalecontest/swarms/'+scope+'/bin'}),
    agentEnv:c=>({SWARM_AGENT_NAME:c.label,SWARM_AGENT_TOKEN:c.mailToken,SPALE_RESOURCE_NONCE:c.resourceNonce,SPALESTUDIO_SWARM_SCOPE_ID:scope,SPALESTUDIO_FAST_SHELL:'1'}),
    detectShellType:shell=>shell.includes('wsl')?'wsl':'cmd', envPreamble:env=>'LEGACY_ENV '+env.SWARM_AGENT_TOKEN+'; ',
    writePromptFile:async(root,_scope,label,text)=>{const path=root+'/.spalecontest/swarms/'+scope+'/prompt-Builder_1-1.md';calls.prompts.push({path,text});return {promptFilePath:path,promptRelPath:'.spalecontest/swarms/'+scope+'/prompt-Builder_1-1.md'};},
    buildAgentCommand:value=>({type:'single',command:'codex --model '+value.choices.model+' --prompt '+value.promptFilePath+' '+value.automationArgs.join(' ')}),
    buildResumeCommand:value=>'codex resume '+value.nativeId+' '+value.automationArgs.join(' '),
    freezeQueuedLaunch:payload=>{const clone=JSON.parse(JSON.stringify(payload));const freeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}};freeze(clone);return clone;},
    supportsNativeHistoryVerification:()=>true,
    resolveSwarmHistory:async()=>options.history,
    awaitResourceAdmission:async request=>{calls.queue.push(request);await options.onQueue?.({request,input,settings,cli,caps});return 'ticket';},
    cancelResourceRequests:async value=>calls.cancel.push(value),
    captureWorkspaceProjectContext:()=>({signal,isCurrent:()=>true}),foregroundSpaceLaunch:()=>({signal,isCurrent:()=>true,dispose(){}}),
    useEnhancedWorkspaceStore:{getState:()=>({currentWorkspaceId:'unrelated-current-space'})},
    resolveTerminalCwd:async requested=>requested, LEGACY_NAME:/^Terminal \d+$/,pickTerminalName:()=> 'Changed Pool Name',
    terminalCreateAsking:async payload=>{calls.create.push(payload);if(options.refuseHistory)throw Error('Terminal history changed while reopening');return {id:'session',pid:42,shell:payload.shell,cwd:payload.cwd,name:payload.name,historyKey:payload.historyKey,archiveId:'archive',isActive:true};},
    beginTerminalIO(){},useTerminalStore:{getState:()=>({sessions:[],addSession(){},removeSession:id=>calls.cancel.push({session:id})})},
    captureMemory:()=>calls.memory++,isTrustRefusal:()=>false,
    startWithResourceAdmission:async()=>{},pidOnceStarted:async()=>42,
    waitForPromptReady:async()=>{},watchdog:()=>{calls.watchdog++;return ()=>{};},verifyLaunch:async()=>({kind:'verified',via:'process'}),withMemoryHint:value=>value,
    writeTerminal:(...args)=>calls.raw.push(args),swarmDebug(){},EOL:'\r',
  };
  sandbox.window={spalestudio:{
    terminalDetectShells:async()=>[{id:'cmd',path:options.wsl?'C:/Windows/wsl.exe':'C:/Windows/cmd.exe',isDefault:true}],
    swarmHooksEnsure:async()=>{calls.hooks++;return {cooperative:true};},
    automationInternalLaunchWitness:async()=>{calls.internal++;return {grant:null,args:[]};},
    clineHubEnsure:async()=>{calls.cline++;return {running:true};},
    terminalCheckAgentStart:async()=>({ok:true}),
    terminalQueuedLaunch:async id=>{calls.launch.push(id);if(options.failLaunch)throw Error('ACK lost');return true;},
  }};
  if(options.wsl)settings.terminal.defaultShell='C:/Windows/wsl.exe';
  vm.createContext(sandbox);vm.runInContext(compiled,sandbox);
  return {calls,input,sandbox,run:()=>sandbox.spawn(input)};
}
async function main() {
  let checks=0;const check=async(name,fn)=>{await fn();checks++;console.log('PASS '+name);};
  await check('roster, settings, resolved CLI and model mutations during queue cannot change the approved payload',async()=>{
    const f=fixture({onQueue:({request,input,settings,cli,caps})=>{
      assert.equal(Object.isFrozen(request.launchWitness.terminal),true);assert.equal(Object.isFrozen(request.launchWitness.terminal.env),true);
      input.config.model='later-model';input.config.mailToken='later-secret';input.prompt='later mission';settings.terminal.defaultShell='C:/Other/shell.exe';cli.resolvedFrom='C:/Other/cli.exe';caps.model.flag='--changed';
    }});const result=await f.run(),w=f.calls.queue[0].launchWitness,p=f.calls.create[0];
    assert.deepEqual(JSON.parse(JSON.stringify(p)),{...JSON.parse(JSON.stringify(w.terminal)),resourceTicket:'ticket'});
    assert.match(result.command,/initial-model/);assert.doesNotMatch(result.command,/later-model|private-mail-token|later-secret|LEGACY_ENV/);
    assert.equal(p.env.SWARM_AGENT_TOKEN,'private-mail-token-fixture-123456');assert.equal(f.calls.prompts[0].text,'original mission');
    assert.equal(w.swarm.promptFile.sha256,require('node:crypto').createHash('sha256').update('original mission').digest('hex'));
    assert.deepEqual(f.calls.launch,['session']);assert.deepEqual(f.calls.raw,[]);assert.equal(f.calls.watchdog,0);
    assert.match(p.historyKey,/^[a-f0-9-]{36}$/);assert.equal(p.name,'Builder 1');assert.equal(p.background,true);
  });
  await check('reviewed automation forces normal permission policy and creates no hooks, updater or internal grant',async()=>{
    const f=fixture({input:{reviewedAutomation:true}});f.input.config.autoApprove=true;f.input.config.launchMode='plan';await f.run();
    const w=f.calls.queue[0].launchWitness;assert.equal(w.swarm.autoApprove,false);assert.equal(w.swarm.launchMode,'normal');
    assert.deepEqual(JSON.parse(JSON.stringify(w.terminal.internalLaunchWitness)),{grant:null,args:[]});
    assert.equal(f.calls.prepare,0);assert.equal(f.calls.resolve,1);assert.equal(f.calls.hooks,0);assert.equal(f.calls.internal,0);assert.equal(f.calls.memory,0);
  });
  await check('frozen history refusal does not silently switch lineage or reuse its approved ticket',async()=>{
    const f=fixture({refuseHistory:true,input:{historyKey:'existing-line',freshWhenUnverifiable:true}});
    await assert.rejects(f.run(),/Terminal history changed/);assert.equal(f.calls.create.length,1);assert.equal(f.calls.queue.length,1);assert.equal(f.calls.launch.length,0);
    assert.equal(f.calls.create[0].historyKey,'existing-line');assert.equal(f.calls.cancel.length,1);
  });
  await check('reviewed Cline launch skips the app daemon setup and all persistent preparation',async()=>{
    const f=fixture({input:{reviewedAutomation:true}});f.input.config.agentType='cline';await f.run();
    assert.equal(f.calls.cline,0);assert.equal(f.calls.prepare,0);assert.equal(f.calls.hooks,0);assert.equal(f.calls.internal,0);assert.equal(f.calls.memory,0);assert.equal(f.calls.resolve,1);
  });
  await check('an uncertain bound launch acknowledgement is not replayable and sends no raw command',async()=>{
    const f=fixture({failLaunch:true});await assert.rejects(f.run(),error=>error.retryable===false&&/not be replayed/.test(error.message));
    assert.deepEqual(f.calls.launch,['session']);assert.equal(f.calls.watchdog,0);assert.deepEqual(f.calls.raw,[]);
  });
  await check('WSL keeps its explicit legacy path and has no misleading reviewable queue witness',async()=>{
    const f=fixture({wsl:true});await f.run();assert.equal(f.calls.queue[0].launchWitness,undefined);assert.equal(f.calls.launch.length,0);
    assert.equal(f.calls.internal,0);assert.equal(f.calls.raw.length,1);assert.match(f.calls.raw[0][1],/^LEGACY_ENV /);
  });
  console.log(`Swarm queued launch: ${checks} production-flow checks passed; native/provider/file ports are fixtures.`);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
