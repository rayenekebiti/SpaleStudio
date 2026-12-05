import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { buildAgentCommand, buildPermissionCommand, buildResumeCommand, type ShellType } from '../src/renderer/lib/swarm/command';

for (const shell of ['powershell', 'cmd', 'posix', 'wsl'] as ShellType[]) {
  for (const autoApprove of [false, true]) {
    const base = { agentType: 'codex', shell, autoApprove, launchMode: 'normal' as const,
      binDir: 'D:/fixture/bin', prompt: 'Mission' };
    const fresh = buildAgentCommand(base);
    const commands = [fresh.type === 'single' ? fresh.command : fresh.launchCommand,
      buildResumeCommand({ ...base, nativeId: 'saved-conversation' })!, buildPermissionCommand(base)];
    for (const command of commands) {
      assert.ok(command);
      assert.ok(!command.includes('--dangerously-bypass-hook-trust'));
      assert.equal(command.includes('--dangerously-bypass-approvals-and-sandbox'), autoApprove);
    }
    for (const command of commands.slice(0, 2)) assert.ok(command.includes('sp-codex-notify.cjs'), 'fresh/resumed notify stays wired');
  }
}
console.log('PASS Codex fresh/resume/permission commands retain approval mode and notify without forcing hook bypass in all four shells');

const source = readFileSync(new URL('../src/renderer/lib/swarm/controller.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source.slice(0, source.indexOf('export const swarmController ='))
  .replace('class SwarmController {', 'export class SwarmController {'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const noop = () => undefined;
async function checkPreparation() {
  const trace: string[] = [];
  const clis = ['claude', 'codex', 'gemini', 'opencode', 'codex'];
  const agents = clis.map((agentType, id) => ({ id: String(id), label: `Agent ${id}`, role: 'builder', agentType }));
  const record = { workspaceId: 'w', rootPath: 'D:/trusted-fixture', status: 'active', mailSecret: 'fixture', agents };
  const state = { swarms: { w: record }, setSwarmStatus: noop };
  const deps: Record<string, unknown> = { useSwarmStore: { getState: () => state },
    createMenuTailKeeper: () => ({}), createWitnessProbe: () => ({}),
    resolveMemoryMcpCli: (cli: string) => cli,
    ensureMemoryMcp: async (_root: string, cli: string) => { trace.push('memory:' + cli); },
  };
  const exports: any = {};
  new Function('require', 'exports', compiled)(() => new Proxy({}, { get: (_t, name) => deps[String(name)] ?? noop }), exports);
  const controller: any = new exports.SwarmController();
  controller.prepareMailbox = async () => { trace.push('mailbox'); return true; };
  controller.ensureWatchers = noop;
  const releases: Array<() => void> = [];
  (globalThis as any).window = { spalestudio: { cliTrustFolder: (cli: string, root: string) => {
    assert.equal(root, record.rootPath);
    assert.equal(trace.filter(e => e.startsWith('memory:')).length, 4, 'trust follows all configuration setup');
    trace.push('trust:' + cli);
    return new Promise(resolve => releases.push(() => resolve({ ok: true, changed: false })));
  } } };
  const claims = new Map(agents.map(a => [a.id, new AbortController()]));
  controller.launchAborts = claims;
  let completed = false;
  const pending = controller.launchClaimed('w', record, 'scope', agents, new Set(), 0, claims).then(() => { completed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(trace.filter(e => e.startsWith('trust:')), ['trust:claude', 'trust:codex', 'trust:gemini', 'trust:opencode']);
  assert.equal(completed, false, 'launch waits for every trust response');
  controller.halted.add('w');
  releases.forEach(release => release());
  await pending;
  assert.equal(completed, true);
  console.log('PASS launch pre-trusts each supported CLI once after configuration setup and waits before spawning');
}
void checkPreparation().catch(error => { console.error(error); process.exitCode = 1; });
