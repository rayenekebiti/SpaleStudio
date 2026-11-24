import assert from 'node:assert/strict';

async function main() {
  const writes: string[] = [];
  const files = new Map<string, string>();
  const created: any[] = [];
  let queuedCommand = "";
  let continuation: () => Promise<any> = async () => { throw new Error('The saved conversation could not be resumed: catalogue offline'); };
  const api: any = {
    cliResolve: async () => ({ file: 'C:\\fixture\\codex.exe', args: [], resolvedFrom: 'C:\\fixture\\codex.exe' }),
    swarmHooksEnsure: async () => ({ cooperative: true }),
    terminalDetectShells:async()=>[{id:"cmd",path:"cmd.exe",isDefault:true}],automationInternalLaunchWitness:async()=>({grant:null,args:[]}),
    terminalQueuedLaunch:async()=>{writes.push(queuedCommand+"\r");return true;},
    onResourceUpdate: () => () => {}, onTerminalData: () => () => {}, onTerminalExit: () => () => {},
    terminalWrite: (_id: string, data: string) => { writes.push(data); },
    terminalPaste: async (_id: string, text: string) => { writes.push('PASTE:' + text); },
    terminalClose: async () => {},
    terminalContinuation: (...args: unknown[]) => continuation(...(args as [])),
    swarmMkdirAll: async () => ({ success: true }),
    swarmWriteFile: async (path: string, content: string) => { files.set(path.replaceAll('\\', '/'), content); return { success: true }; },
    terminalCheckAgentStart: async () => ({ ok: true }),
    swarmProcessHasChildren: async () => true,
  };
  Object.assign(globalThis, { window: { spalestudio: api, addEventListener() {}, removeEventListener() {} } });
  const Module = (await import('node:module')).default as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
  const realLoad = Module._load;
  const inert: any = new Proxy(function () {}, { get: (_t, k) => k === Symbol.toPrimitive ? () => 'inert' : k === 'then' ? undefined : k === '__esModule' ? true : inert, apply: () => inert, construct: () => inert });
  const fakes: Record<string, unknown> = {
    '../create-terminal-session': {
      createTerminalSession: async (opts: any) => { opts={...opts,...opts.nativePayload};created.push(opts); return { id: 't-fresh', pid: 77, shell: 'cmd.exe', cwd: opts.cwd, historyKey: opts.historyKey, archiveId: 'new-archive', workspaceId: 'w', isActive: true, name: opts.name }; },
      isTrustRefusal: () => false,
    },
    '../resource-client': { awaitResourceAdmission: async (request:any) => {queuedCommand=request.launchWitness.shellCommand;return 'ticket-1';}, awaitTerminalExecution: async () => {}, cancelResourceRequests: async () => {} },
    '../resource-command': { startWithResourceAdmission: async () => {} },
  };
  Module._load = function (request: string, ...rest: unknown[]) {
    if (request === 'flexlayout-react') return inert;
    const parent = rest[0] as { filename?: string } | undefined;
    if (request in fakes && parent?.filename?.replaceAll('\\', '/').endsWith('/swarm/launcher.ts')) return fakes[request];
    return realLoad.call(this, request, ...rest);
  };
  const { spawnSwarmAgent, SwarmSpawnError } = await import('../src/renderer/lib/swarm/launcher');
  const base = { workspaceId: 'w', rootPath: 'D:\\fixture', scopeId: '1234567890abcd', index: 0, historyKey: 'key-a', historyArchiveId: 'old-archive', knownNativeSessionId: 'stale-native',
    config: { agentType: 'codex' as const, label: 'Verifier 1', role: 'verifier' as const, autoApprove: false, launchMode: 'normal' as const } };
  const promptOf = () => { const entry = [...files.entries()].find(([path]) => /prompt-Verifier_1-\d+\.md$/.test(path)); return entry?.[1]; };
  const command = () => writes.filter((w) => !w.startsWith('PASTE:')).join('');
  const reset = () => { writes.length = 0; files.clear(); created.length = 0; };
  let checks = 0;
  const check = (name: string, ok: boolean, detail?: unknown) => { checks++; assert.ok(ok, name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']')); console.log('PASS ' + name); };

  {
    reset();
    const result = await spawnSwarmAgent({ ...base, prompt: 'MISSION', freshPrompt: 'MISSION\n\nSAVED HANDOFF: the checkpoint', freshWhenUnverifiable: true, resume: { catchUpNudge: 'CATCH UP' } } as any);
    check('a thrown lookup on an automatic resume starts a new conversation and says why', typeof result.freshReason === 'string' && result.freshReason.includes('could not be verified'), result.freshReason);
    check('no resume or continue command reaches the terminal', !command().includes('resume --last') && !command().includes('--continue') && !/ resume [A-Za-z0-9]/.test(command()), command().slice(0, 200));
    check('the fresh brief is written and named on the command line', promptOf() === 'MISSION\n\nSAVED HANDOFF: the checkpoint' && /prompt-Verifier_1-\d+\.md/.test(command()), command().slice(0, 200));
    check('the catch-up nudge of the resume is not typed', !writes.some((w) => w.includes('CATCH UP')));
    check('the terminal is appended to the same lineage after the last known archive, with no native resume id', created[0]?.historyKey === 'key-a' && created[0]?.historyArchiveId === 'old-archive' && created[0]?.resumeNativeSessionId === undefined, created[0]);
    check('no native id is reported for the new conversation', result.nativeSessionId === undefined);
    await result.verification;
  }
  {
    reset();
    continuation = async () => ({ historyKey: 'key-a', archiveIds: ['old-archive'], latestArchiveId: 'old-archive', provider: 'codex', nativeSessionId: undefined, resumeStatus: 'unpersisted' });
    const result = await spawnSwarmAgent({ ...base, prompt: '', freshPrompt: 'MISSION\n\nSAVED HANDOFF: the checkpoint', freshWhenUnverifiable: true, requireVerifiedResume: true, resume: {} } as any);
    check('an unmet requireVerifiedResume starts a new conversation instead of throwing', typeof result.freshReason === 'string', result.freshReason);
    check('with the fresh brief, not the empty silent-resume prompt', promptOf() === 'MISSION\n\nSAVED HANDOFF: the checkpoint' && !command().includes('resume --last') && !command().includes('--continue'), command().slice(0, 200));
    check('appended after the lineage head', created[0]?.historyArchiveId === 'old-archive' && created[0]?.resumeNativeSessionId === undefined, created[0]);
    await result.verification;
  }
  {
    reset();
    continuation = async () => ({ historyKey: 'key-a', archiveIds: ['old-archive'], latestArchiveId: 'old-archive', provider: 'codex', nativeSessionId: 'conv-1', resumeStatus: 'verified' });
    const result = await spawnSwarmAgent({ ...base, prompt: 'MISSION', freshPrompt: 'MISSION\n\nSAVED HANDOFF', freshWhenUnverifiable: true, resume: {} } as any);
    check('a verified conversation resumes by its exact id', command().includes('resume conv-1') && result.freshReason === undefined && result.nativeSessionId === 'conv-1' && promptOf() === undefined, command().slice(0, 200));
    check('and the terminal carries that id for native verification', created[0]?.resumeNativeSessionId === 'conv-1', created[0]);
    await result.verification;
  }
  {
    reset();
    continuation = async () => { throw new Error('The saved conversation could not be resumed: catalogue offline'); };
    await assert.rejects(spawnSwarmAgent({ ...base, prompt: 'MISSION', resume: { catchUpNudge: 'CATCH UP' } } as any), (e: unknown) => e instanceof SwarmSpawnError && /could not be resumed/.test((e as Error).message));
    check('without freshWhenUnverifiable a thrown lookup still fails the launch, and types nothing', writes.length === 0 && created.length === 0);
  }
  {
    reset();
    continuation = async () => ({ historyKey: 'key-a', archiveIds: ['old-archive', 'head-archive'], latestArchiveId: 'head-archive', provider: 'codex', nativeSessionId: undefined, resumeStatus: 'missing', historyBindingValid: true, cwd: 'D:\\fixture' });
    const result = await spawnSwarmAgent({ ...base, prompt: 'MISSION', freshPrompt: 'MISSION\n\nSAVED HANDOFF', freshWhenUnverifiable: true, resume: { catchUpNudge: 'CATCH UP' } } as any);
    check('a missing conversation with a readable lineage starts fresh after the lineage head, not the stale saved archive', typeof result.freshReason === 'string' && created[0]?.historyKey === 'key-a' && created[0]?.historyArchiveId === 'head-archive' && created[0]?.resumeNativeSessionId === undefined, created[0]);
    await result.verification;
  }
  {
    reset();
    continuation = async () => { throw new Error('The saved conversation could not be resumed: catalogue offline'); };
    const refuse = fakes['../create-terminal-session'] as any;
    const realCreate = refuse.createTerminalSession;
    refuse.createTerminalSession = async (opts: any) => { if (opts.historyKey) { created.push(opts); throw new Error('Terminal history changed while reopening; reopen the saved SpaleSpace again'); } return realCreate(opts); };
    try {
      await assert.rejects(spawnSwarmAgent({ ...base, prompt: 'MISSION', freshPrompt: 'MISSION\n\nSAVED HANDOFF', freshWhenUnverifiable: true, resume: { catchUpNudge: 'CATCH UP' } } as any), /Terminal history changed/);
      check('a reviewed lineage refusal keeps its history and never reuses the ticket for a new line', created.length === 1 && created[0]?.nativePayload.historyKey === 'key-a' && writes.length === 0);
    } finally { refuse.createTerminalSession = realCreate; }
  }
  {
    reset();
    continuation = async () => ({ historyKey: 'key-a', archiveIds: ['old-archive'], latestArchiveId: 'old-archive', provider: 'codex', nativeSessionId: 'conv-1', resumeStatus: 'verified', cwd: 'D:\\fixture' });
    const refuse = fakes['../create-terminal-session'] as any;
    const realCreate = refuse.createTerminalSession;
    refuse.createTerminalSession = async () => { throw new Error('Terminal history changed while reopening; reopen the saved SpaleSpace again'); };
    try {
      await assert.rejects(spawnSwarmAgent({ ...base, prompt: 'MISSION', freshWhenUnverifiable: true, resume: {} } as any), (e: unknown) => e instanceof SwarmSpawnError && /Terminal history changed/.test((e as Error).message));
      check('a verified resume the native side refuses fails as before, never a silent new line', writes.length === 0);
    } finally { refuse.createTerminalSession = realCreate; }
  }
  console.log(`Fresh resume on the real launcher: ${checks} checks passed (no --continue or resume --last without a verified id, the fresh brief is written, freshReason returned, verified ids still resume).`);
  process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
