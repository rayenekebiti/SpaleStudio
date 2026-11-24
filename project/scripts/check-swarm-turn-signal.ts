import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

async function main() {
  const sourceArg = process.argv.indexOf('--monitor-source');
  const bundle = await build({ entryPoints: ['src/renderer/lib/swarm/activity-monitor.ts'], bundle: true, write: false, platform: 'node', format: 'cjs',
    define: { 'process.env.NODE_ENV': '"production"' }, plugins: [{ name: 'monitor-fixture', setup(p) {
    if (sourceArg >= 0) p.onLoad({ filter: /[\\/]activity-monitor\.ts$/ }, () => ({ contents: readFileSync(process.argv[sourceArg + 1], 'utf8'), loader: 'ts' }));
    p.onResolve({ filter: /^\.\/(terminal-feed|fs)$/ }, (a) => a.importer.replaceAll('\\', '/').endsWith('/activity-monitor.ts') ? { path: a.path, namespace: 'fixture' } : undefined);
    p.onLoad({ filter: /.*/, namespace: 'fixture' }, (a) => ({ contents: a.path === './terminal-feed'
      ? 'export const onTerminalData=fn=>(fixture.data=fn,()=>fixture.data=()=>{});export const onTerminalExit=fn=>(fixture.exit=fn,()=>fixture.exit=()=>{});export const onTerminalInput=fn=>(fixture.input=fn,()=>fixture.input=()=>{});'
      : 'export const hasProcessProbe=()=>false;export const processHasChildren=async()=>null;' }));
  } }] });
  function create() {
    let now = 1789479700000, id = 0;
    const timers = new Map<number, { at: number; run: () => void }>();
    const agents = new Map<string, any>(); const events: any[] = [];
    const fixture: any = {}; const module = { exports: {} as any };
    vm.runInNewContext(bundle.outputFiles[0].text, { module, exports: module.exports, fixture, console, Date: class extends Date { static now() { return now; } }, setTimeout: (run: () => void, ms: number) => { timers.set(++id, { at: now + ms, run }); return id; }, clearTimeout: (id: number) => timers.delete(id) });
    const micro = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
    const update = (id: string, patch: any) => { const agent = agents.get(id); if (!agent) return; Object.assign(agent, patch); monitor.updateAgentRef(agent.sessionId, { ...agent }); };
    const monitor = module.exports.createActivityMonitor({
      onProviderStateChange: (_ws: string, id: string, state: any, reason: string) => { events.push(['provider', id, state]); update(id, { providerState: state, providerReason: reason }); },
      onStatusChange: (_ws: string, id: string, status: any) => { events.push(['status', id, status]); update(id, { status }); },
      onBatchActivity: (batch: any[]) => { for (const patch of batch) update(patch.agentId, { activityText: patch.activityText, lastActivityAt: patch.timestamp }); },
      onHeartbeatStale: (_ws: string, id: string) => events.push(['stale', id]),
    });
    return { fixture, monitor, agents, events, now: () => now,
      add(patch: any = {}) { const agent = { id: 'agent', workspaceId: 'ws', sessionId: 'pty', pid: 1, agentType: 'codex', status: 'running', createdAt: now, lastActivityAt: now, ...patch }; agents.set(agent.id, agent); monitor.registerAgent(agent); return agent; },
      async advance(ms: number) { await micro(); const end = now + ms; for (let guard = 0; guard < 1000; guard++) { const next = [...timers].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!next) { now = end; await micro(); return; } now = next[1].at; timers.delete(next[0]); next[1].run(); await micro(); } throw Error('unbounded timer loop'); },
      statuses() { return events.filter((e) => e[0] === 'status').map((e) => e[2]); },
    };
  }
  const work = '\x1b[2K• Ran npm run check:types\r\n';
  const finished = '\x1b[2K• Ran npm run check:types\r\n\x1b[2K── Worked for 6m 54s ──\r\n\x1b[2K› Ask Codex to do anything\r\n';
  let checks = 0;
  const check = (name: string, ok: boolean, detail?: unknown) => { checks++; assert.ok(ok, `${name}${detail === undefined ? '' : ': ' + JSON.stringify(detail)}`); console.log('PASS ' + name); };

  const traceArg = process.argv.indexOf('--trace');
  if (traceArg >= 0) {
    const records = JSON.parse(readFileSync(process.argv[traceArg + 1], 'utf8')) as Array<{ kind: string; data?: string }>;
    const f = create(); f.add(); f.fixture.data('pty', work); await f.advance(600);
    const notifyAt = f.now();
    for (const row of records.filter(row => row.kind === 'output').slice(0, 300)) {
      f.fixture.data('pty', row.data ?? ''); await f.advance(100);
    }
    await f.advance(600);
    check('captured decorative PTY output does not invalidate its delayed turn-complete notification', f.monitor.reportStatusBySession('pty', 'idle', notifyAt) && f.agents.get('agent').status === 'idle', f.statuses());
  }

  {
    const f = create(); f.add();
    f.fixture.data('pty', work); await f.advance(600);
    const notifyAt = f.now();
    f.fixture.data('pty', finished); await f.advance(600);
    check('the finished frame paints after the notify', f.agents.get('agent').status === 'running');
    const applied = f.monitor.reportStatusBySession('pty', 'idle', notifyAt);
    check('an idle reported by the CLI is applied although its screen painted a moment later', applied === true && f.agents.get('agent').status === 'idle', f.statuses());
  }
  {
    const f = create(); f.add();
    f.fixture.data('pty', work); await f.advance(600);
    const oldEvidence = f.now();
    await f.advance(5000);
    f.fixture.data('pty', work); await f.advance(600);
    check('an idle older than the last output by more than the paint grace is not applied', f.monitor.reportStatusBySession('pty', 'idle', oldEvidence) === false && f.agents.get('agent').status === 'running');
  }
  {
    const f = create(); f.add();
    f.fixture.data('pty', work); await f.advance(600);
    f.monitor.reportStatusBySession('pty', 'idle', f.now());
    check('idle after the CLI said so', f.agents.get('agent').status === 'idle');
    f.fixture.data('pty', finished); await f.advance(600);
    check('a lone repaint after an explicit idle does not flip the agent to running', f.agents.get('agent').status === 'idle', f.statuses());
    await f.advance(30_000);
    f.fixture.data('pty', finished); await f.advance(600);
    check('a second lone repaint half a minute later still does not', f.agents.get('agent').status === 'idle', f.statuses());
    f.fixture.data('pty', finished); await f.advance(3000);
    f.fixture.data('pty', finished); await f.advance(3000);
    check('two repaints inside one idle window are still under the sustained threshold', f.agents.get('agent').status === 'idle', f.statuses());
  }
  {
    const f = create(); f.add();
    f.fixture.data('pty', work); await f.advance(600);
    f.monitor.reportStatusBySession('pty', 'idle', f.now());
    for (let i = 0; i < 12; i++) { f.fixture.data('pty', finished); await f.advance(1000); }
    check('continuous redraws of the same finished frame remain idle beyond the sustained-output window', f.agents.get('agent').status === 'idle', f.statuses());
  }
  {
    const f = create(); f.add();
    f.fixture.data('pty', work); await f.advance(600);
    const notifyAt = f.now();
    for (let i = 0; i < 12; i++) { f.fixture.data('pty', '\r\x1b[2K' + '· '.repeat(24)); await f.advance(1000); }
    check('decorative output cannot make a delayed explicit idle report stale', f.monitor.reportStatusBySession('pty', 'idle', notifyAt) && f.agents.get('agent').status === 'idle', f.statuses());
  }
  {
    const f = create(); f.add();
    f.fixture.data('pty', work); await f.advance(600);
    f.monitor.reportStatusBySession('pty', 'idle', f.now());
    f.fixture.input('pty', 'Read your inbox\r');
    f.fixture.data('pty', '\x1b[2K• Thinking\r\n'); await f.advance(600);
    check('input followed by output is a running turn', f.agents.get('agent').status === 'running', f.statuses());
    await f.advance(9000);
    check('and it goes idle by inactivity as before', f.agents.get('agent').status === 'idle', f.statuses());
  }
  {
    const f = create(); f.add(); f.fixture.data('pty', work); await f.advance(600);
    const notifyAt = f.now(); await f.advance(100);
    f.fixture.input('pty', '\r'); f.fixture.data('pty', '\r\x1b[2K····'); await f.advance(600);
    check('an older idle cannot cross a new Enter even within the final-paint grace', !f.monitor.reportStatusBySession('pty', 'idle', notifyAt));
  }
  {
    const f = create(); f.add();
    f.fixture.data('pty', work); await f.advance(600);
    f.monitor.reportStatusBySession('pty', 'idle', f.now());
    for (let i = 0; i < 8; i++) { f.fixture.data('pty', `\x1b[2K• Working ${i}\r\n`); await f.advance(1000); }
    check('sustained output flips an explicitly idle agent to running', f.agents.get('agent').status === 'running', f.statuses());
  }
  {
    const f = create(); f.add();
    f.fixture.data('pty', work); await f.advance(600);
    f.monitor.reportStatusBySession('pty', 'idle', f.now());
    f.fixture.input('pty', '\r');
    f.fixture.data('pty', finished); await f.advance(600);
    check('a bare Enter written by the Operator box makes the next repaint a turn', f.agents.get('agent').status === 'running', f.statuses());
  }
  {
    const f = create(); f.add({ agentType: 'unknown-provider' });
    f.fixture.data('pty', work); await f.advance(600);
    await f.advance(9000);
    check('inactivity idle as before', f.agents.get('agent').status === 'idle');
    f.fixture.data('pty', finished); await f.advance(600);
    check('without an explicit idle a burst of text is running, as before', f.agents.get('agent').status === 'running', f.statuses());
  }
  {
    const f = create(); f.add();
    f.fixture.data('pty', work); await f.advance(600);
    f.monitor.reportStatusBySession('pty', 'idle', f.now());
    f.monitor.reportStatusBySession('pty', 'running', f.now());
    check('a running report after the idle counts', f.agents.get('agent').status === 'running');
    f.monitor.unregisterAgent('pty');
    check('an untracked session is reported as such', f.monitor.isTracked('pty') === false && f.monitor.reportStatusBySession('pty', 'idle', f.now()) === false);
  }
  console.log(`Turn signal: ${checks} checks passed (explicit idle survives the finished frame, a lone repaint is not a turn, input or sustained output is).`);
}
main().catch((error) => { console.error(error); process.exit(1); });
