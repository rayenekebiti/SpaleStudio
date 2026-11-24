
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import ts from 'typescript';

const repo = process.cwd();
let source = fs.readFileSync(path.join(repo, 'src/renderer/lib/swarm/controller.ts'), 'utf8');
const singleton = source.indexOf('export const swarmController =');
assert.ok(singleton > 0, 'controller singleton boundary exists');
source = source.slice(0, singleton).replace('class SwarmController {', 'export class SwarmController {');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

async function main() {
  for (const scenario of ['recorded-error', 'thrown-error', 'success', 'announcement-error', 'concurrent-board-edit', 'cancelled']) {
    const record: any = { workspaceId: 'w', rootPath: 'root', projectId: 'p', agents: [], tasks: [], messages: [], goals: [] };
    let board = 'Original board', serial = 0, current = true;
    const original = new Error('Provider binary unavailable');
    const noop = () => {};
    const state = {
      swarms: { w: record },
      addAgent: (_ws: string, agent: any) => record.agents.push(agent),
      removeAgent: (_ws: string, id: string) => { record.agents = record.agents.filter((a: any) => a.id !== id); },
      updateAgent: (_ws: string, id: string, patch: any) => Object.assign(record.agents.find((a: any) => a.id === id), patch),
    };
    const deps: Record<string, unknown> = {
      useSwarmStore: { getState: () => state },
      useResourceStore: { getState: () => ({ snapshot: { settings: { maxLogicalAgents: 100 } } }) },
      getAgentCli: () => ({}), addedAgentConfig: (config: any) => config,
      newAgentId: () => String(++serial), newPaneId: () => 'pane',
      syncSwarmMailboxAgents: async () => {}, swarmPaths: () => ({ board: 'board' }),
      readFile: async () => board, writeFile: async (_p: string, text: string) => { board = text; },
      appendAgentBoardSection: (text: string, a: any) => text + '\nAgent:' + a.label,
      createMenuTailKeeper: () => ({}), createWitnessProbe: () => ({}),
    };
    const exports: any = {};
    new Function('require', 'exports', code)(() => new Proxy({}, { get: (_target, key: string) => deps[key] ?? noop }), exports);
    const controller = new exports.SwarmController();
    controller.ownsWatcher = () => current;
    controller.scopeOf = () => 'scope';
    controller.continueMission = noop;
    controller.launchAgents = async (_ws: string, [id]: string[]) => {
      if (scenario === 'thrown-error') throw original;
      if (scenario === 'concurrent-board-edit') { board += '\nOperator note'; throw original; }
      if (scenario === 'cancelled') { current = false; return; }
      Object.assign(record.agents.find((a: any) => a.id === id), scenario === 'recorded-error'
        ? { status: 'error', errorMessage: original.message }
        : { status: 'spawning', sessionId: 'original-terminal', pid: 42 });
    };
    controller.sendOperatorMessage = async () => { if (scenario === 'announcement-error') throw Error('mail transport down'); };
    const promise = controller.addAgent('w', { label: 'Builder', role: 'builder', agentType: 'codex' });
    if (['recorded-error', 'thrown-error', 'concurrent-board-edit', 'cancelled'].includes(scenario)) {
      await assert.rejects(promise, (error: Error) => scenario === 'cancelled' ? /cancelled/.test(error.message)
        : scenario === 'recorded-error' ? error.message === original.message : error === original);
      assert.equal(record.agents.length, 0, 'no failed provisional agent remains');
      assert.equal(board, scenario === 'concurrent-board-edit' ? 'Original board\nAgent:Builder\nOperator note' : 'Original board', 'only unchanged owned append is rolled back');
    } else {
      assert.equal(await promise, '1');
      assert.equal(record.agents.length, 1);
      assert.equal(record.agents[0].sessionId, 'original-terminal', 'a real CLI survives an announcement error');
    }
    assert.equal(controller.addingAgents.size, 0, 'startup lock is always released');
    console.log(`PASS actual addAgent controller: ${scenario}`);
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
