import assert from 'node:assert/strict';
import { AGENT_CLIS } from '../src/shared/agent-clis';
import { canResumeAgentHistory, agentHistoryResumeCommand, resumeAgentHistory } from '../src/renderer/lib/resume-agent-history';
import { watchAgentHistoryContext } from '../src/renderer/lib/resume-agent-history-context';
import type { CliResolution, TerminalContinuation, TerminalSession } from '../src/shared/types';
const sample = { provider: 'claude', nativeSessionId: 'session_123-abcd', cwd: 'C:\\project', title: 'Saved work' };
const resolution: CliResolution = { file: 'C:\\Agent Tools\\node.exe', args: ['entry.js'], resolvedFrom: 'C:\\Agent Tools\\agent.cmd' };
const session: TerminalSession = { id: 'resumed', type: 'terminal', name: 'Saved work', cwd: sample.cwd, shell: 'pwsh.exe', isActive: true, createdAt: 1 };

async function run() {
  for (const cli of AGENT_CLIS) {
    const input = { ...sample, provider: cli.id };
    const expected = cli.resumeStrategy === 'native-id' && !!cli.resumeTemplate;
    assert.equal(canResumeAgentHistory(input), expected, cli.id);
    if (expected) {
      const command = agentHistoryResumeCommand(input, 'pwsh.exe', resolution, null);
      assert.ok(command.includes(sample.nativeSessionId), cli.id + ': exact ID remains in the command');
      assert.doesNotMatch(command, /--last|--continue|--yolo|dangerously|bypass-approvals/, cli.id + ': default continuation never broadens permissions');
      assert.ok(command.includes('Agent Tools'), cli.id + ': resolved wrapper path is preserved');
    }
  }
  for (const nativeSessionId of [undefined, '', '--last', '../session', 'id;whoami', 'id\nnext', 'x'.repeat(129)]) {
    assert.equal(canResumeAgentHistory({ ...sample, nativeSessionId }), false);
  }
  for (const cwd of ['', 'relative', 'C:relative', 'C:\nwrong']) assert.equal(canResumeAgentHistory({ ...sample, cwd }), false);
  assert.equal(canResumeAgentHistory({ ...sample, provider: 'unknown-future-cli' }), false);
  const opencode = agentHistoryResumeCommand({ ...sample, provider: 'opencode' }, 'pwsh.exe', resolution, null);
  assert.match(opencode, /OPENCODE_PERMISSION=.*ask/); assert.doesNotMatch(opencode, /\$env:PATH/);
  const plan = agentHistoryResumeCommand({ ...sample, provider: 'codex' }, 'pwsh.exe', resolution, null, { autoApprove: false, launchMode: 'plan' });
  assert.match(plan, /--sandbox read-only/); assert.match(plan, /--ask-for-approval on-request/); assert.doesNotMatch(plan, /dangerously/);
  const cursor = agentHistoryResumeCommand({ ...sample, provider: 'cursor' }, 'pwsh.exe', resolution, null);
  assert.match(cursor, /--resume session_123-abcd/, 'Cursor targets the exact chat flag');
  assert.doesNotMatch(cursor, /(?:^|\s)resume\s/, 'Cursor must not invoke its latest-chat subcommand');
  const cmd = agentHistoryResumeCommand(sample, 'cmd.exe', resolution, null);
  assert.match(cmd, /call "C:/);

  let created = 0, presented = 0, started = 0;
  const ports = {
    directory: async () => true,
    caps: async () => null,
    create: async (options: any) => {
      created++; assert.equal(options.cwd, sample.cwd); assert.equal(options.requireExistingCwd, true);
      assert.equal(options.resourceVariant, 'resume'); options.onSessionCreated(session);
      const command = options.command(session, resolution); assert.ok(command.includes(sample.nativeSessionId));
      return session;
    }, present: () => { presented++; },
  };
  for (const provider of ['claude', 'codex', 'opencode', 'kimi']) {
    let resumedIdentity: string | undefined;
    await resumeAgentHistory({ ...sample, provider }, { present: false }, { ...ports,
      create: async options => { resumedIdentity = options.resumeNativeSessionId; return session; },
    });
    assert.equal(resumedIdentity, provider === 'kimi' ? undefined : sample.nativeSessionId,
      provider + ': verified resume target is forwarded independently of command text');
  }
  assert.equal(created, 0, 'Capability checks and history selection never create a session');
  await resumeAgentHistory(sample, { onStarting: () => { started++; } }, ports);
  assert.equal(created, 1); assert.equal(presented, 1); assert.equal(started, 1);
  assert.equal(session.restoringConversation, true, 'Exact continuation is labelled as conversation restoration, not a fresh launch');
  await assert.rejects(resumeAgentHistory(sample, {}, { ...ports, directory: async () => false }), /original working folder/);
  assert.equal(created, 1, 'Missing folder launches nothing');
  const before = new AbortController(); before.abort();
  await assert.rejects(resumeAgentHistory(sample, { signal: before.signal }, ports), { name: 'AbortError' });
  assert.equal(created, 1);
  const waiting = new AbortController();
  await assert.rejects(resumeAgentHistory(sample, { signal: waiting.signal }, { ...ports,
    caps: async () => { waiting.abort(); return null; },
  }), { name: 'AbortError' });
  assert.equal(created, 1, 'Canceled capability wait cannot launch later');
  let queued = '';
  const queue = new AbortController();
  await assert.rejects(resumeAgentHistory(sample, { signal: queue.signal, onQueued: reason => { queued = reason; queue.abort(); } }, {
    ...ports, create: async options => { options.onQueued?.('commit reserve'); if (options.signal?.aborted) throw new DOMException('cancelled','AbortError'); return session; },
  }), { name: 'AbortError' });
  assert.equal(queued, 'commit reserve'); assert.equal(presented, 1, 'Cancelled queued continuation never steals focus');
  const late = new AbortController();
  await resumeAgentHistory(sample, { signal: late.signal }, { ...ports, create: async () => { late.abort(); return session; } });
  assert.equal(presented, 1, 'Already-started work survives late view change without stealing focus');
  for (const field of ['projectId', 'workspaceId'] as const) {
    let identity = { projectId: 'project-a', workspaceId: 'workspace-a' };
    const listeners = new Set<() => void>();
    const context = new AbortController();
    const release = watchAgentHistoryContext(context, {
      read: () => identity,
      subscribe: changed => { listeners.add(changed); return () => { listeners.delete(changed); }; },
    });
    let resolveFolder!: (exists: boolean) => void;
    const firstAwait = new Promise<boolean>(resolve => { resolveFolder = resolve; });
    const oldCreated = created, oldPresented = presented;
    const pending = resumeAgentHistory(sample, { signal: context.signal }, { ...ports, directory: () => firstAwait });
    for (const listener of listeners) listener();
    assert.equal(context.signal.aborted, false);
    identity = { ...identity, [field]: 'new-context' };
    for (const listener of [...listeners]) listener();
    assert.equal(context.signal.aborted, true, field + ': hidden retained panel is canceled synchronously');
    identity = { projectId: 'project-a', workspaceId: 'workspace-a' };
    resolveFolder(true);
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(created, oldCreated, field + ': initial resolution cannot launch after navigation');
    assert.equal(presented, oldPresented);
    assert.equal(listeners.size, 0, 'Cancellation releases the context subscription');
    release();
  }
  const completed = new AbortController();
  const completionListeners = new Set<() => void>();
  const releaseCompleted = watchAgentHistoryContext(completed, {
    read: () => ({ projectId: null, workspaceId: null }),
    subscribe: changed => { completionListeners.add(changed); return () => { completionListeners.delete(changed); }; },
  });
  releaseCompleted(); releaseCompleted();
  assert.equal(completionListeners.size, 0, 'Settled attempts release subscriptions idempotently');
  assert.equal(completed.signal.aborted, false, 'Disposal does not cancel already-started work');
  let decorated = false;
  const oldPresented = presented;
  await resumeAgentHistory(sample, {
    present: false, historyKey: 'saved-key', historyArchiveId: 'last-run', shell: 'cmd.exe',
    onSessionCreated: created => { assert.equal(created.id, session.id); decorated = true; },
  }, { ...ports, create: async options => {
    assert.equal(options.historyKey, 'saved-key'); assert.equal(options.historyArchiveId, 'last-run');
    assert.equal(options.shell, 'cmd.exe'); options.onSessionCreated?.(session); return session;
  } });
  assert.equal(decorated, true, 'Saved identity applied before the created terminal mounts');
  assert.equal(presented, oldPresented, 'Bulk workspace restore preserves its chosen active terminal');
  const archiveInput = { ...sample, archiveId: 'archive-original', nativeSessionId: 'catalog-session-start-only' };
  const verified: TerminalContinuation = { historyKey: 'legacy-archive-original', archiveIds: ['archive-original', 'archive-latest'],
    latestArchiveId: 'archive-latest', provider: 'claude', nativeSessionId: 'provider-real-conversation', resumeStatus: 'verified', cwd: sample.cwd };
  let verifiedCreated = 0, verificationCalls = 0;
  const verifiedPorts = { ...ports,
    continuation: async (key: string, archive: string) => {
      verificationCalls++; assert.equal(key, 'legacy-archive-original'); assert.equal(archive, 'archive-original'); return verified;
    },
    create: async (options: any) => {
      verifiedCreated++; assert.equal(options.historyKey, verified.historyKey); assert.equal(options.historyArchiveId, verified.latestArchiveId);
      const created = { ...session, archiveId: 'new-run', historyArchiveIds: undefined };
      options.onSessionCreated(created);
      assert.deepEqual(created.historyArchiveIds, verified.archiveIds, 'Verified ancestry is present before mounting');
      const command = options.command(created, resolution);
      assert.ok(command.includes('provider-real-conversation')); assert.ok(!command.includes('catalog-session-start-only'));
      return created;
    },
  };
  assert.equal(verificationCalls, 0, 'Listing or capability checks do not resolve provider history');
  await resumeAgentHistory(archiveInput, { present: false }, verifiedPorts);
  assert.equal(verifiedCreated, 1); assert.equal(verificationCalls, 1);
  for (const status of ['missing', 'ambiguous', 'unpersisted'] as const) {
    await assert.rejects(resumeAgentHistory(archiveInput, {}, { ...verifiedPorts,
      continuation: async () => ({ ...verified, resumeStatus: status, nativeSessionId: undefined }),
      caps: async () => { throw Error('Capability probe ran before history validation'); },
    }), status === 'unpersisted' ? /No conversation was saved/ : /unavailable or cannot be verified/);
  }
  await assert.rejects(resumeAgentHistory(archiveInput, {}, { ...verifiedPorts,
    continuation: async () => ({ ...verified, provider: 'codex' }),
  }), /identity could not be verified/);
  await assert.rejects(resumeAgentHistory(archiveInput, {}, { ...verifiedPorts,
    continuation: async () => ({ ...verified, resumeStatus: undefined }),
  }), /unavailable or cannot be verified/);
  const verificationAbort = new AbortController();
  await assert.rejects(resumeAgentHistory(archiveInput, { signal: verificationAbort.signal }, { ...verifiedPorts,
    continuation: async () => { verificationAbort.abort(); return verified; },
  }), { name: 'AbortError' });
  assert.equal(verifiedCreated, 1, 'Unpersisted, missing, mismatched, unverified or canceled histories never create a PTY');
  console.log('PASS exact agent history resume: all provider capabilities, literal IDs, wrapper paths, Safe/plan policy, original cwd, resource queue cancellation and ownership transfer; Cursor exact flag; explicit Studio archive verification and lineage; unavailable histories never launch');
}
void run().catch(error => { console.error(error); process.exitCode = 1; });
