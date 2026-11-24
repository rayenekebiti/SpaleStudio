import assert from 'node:assert/strict';
import type { BoardProject, BoardTask, MemoryGraph, MemoryHub } from '../src/shared/types';
import type { SwarmRecord } from '../src/renderer/lib/swarm/types';
import { MEMORY_GRAPH_LIMIT, boardColumns, boardList, memoryGraphView, remoteFeatures, swarmDetail, swarmSummary } from '../src/renderer/lib/remote-studio-model';

const groups: string[] = [];

const swarm = {
  workspaceId: 'sw1', name: 'Ship it', rootPath: 'D:\\fixture', goal: 'Release', status: 'active', createdAt: 1_700_000_000_000, boardProjectId: 'b1',
  agents: [
    { id: 'a1', label: 'Coordinator', role: 'coordinator', agentType: 'claude', status: 'running', currentTaskId: 't2', activityText: '  Editing a.rs  ', sessionId: 's1' },
    { id: 'a2', label: 'Builder', role: 'builder', agentType: 'codex', status: 'error', errorMessage: 'CLI exited' },
  ],
  goals: [{ id: 'g1', workspaceId: 'sw1', title: 'Release 1.0', status: 'active', createdAt: 1, updatedAt: 2 }],
  tasks: [
    { id: 't1', workspaceId: 'sw1', goalId: 'g1', title: 'Write notes', status: 'done', ownedFiles: [], acceptanceCriteria: [], dependsOn: [], notes: [], createdAt: 1, updatedAt: 1_700_000_000_000 },
    { id: 't2', workspaceId: 'sw1', goalId: 'g1', title: 'Fix build', status: 'building', ownerAgentLabel: 'Coordinator', ownedFiles: [], acceptanceCriteria: [], dependsOn: ['t1'], notes: [], createdAt: 1, updatedAt: 2 },
    { id: 't3', workspaceId: 'sw1', goalId: 'g1', title: 'Old idea', status: 'cancelled', ownedFiles: [], acceptanceCriteria: [], dependsOn: [], notes: [], createdAt: 1, updatedAt: 2 },
  ],
  messages: Array.from({ length: 130 }, (_, i) => ({ id: `m${i}`, workspaceId: 'sw1', fromAgentId: 'a1', fromAgentLabel: 'Coordinator', toAgentLabel: i % 2 ? 'Builder' : null, content: `message ${i}`, timestamp: 1_700_000_000_000 + i, type: 'chat' })),
} as unknown as SwarmRecord;

{
  const summary = swarmSummary(swarm);
  assert.deepEqual([summary.id, summary.boardId, summary.progress], ['sw1', 'b1', { done: 1, total: 2 }], 'cancelled tasks are not counted');
  assert.deepEqual(summary.agents.map((a) => [a.label, a.cli, a.role, a.state, a.task?.title ?? null, a.activity, a.error]), [
    ['Coordinator', 'claude', 'coordinator', 'running', 'Fix build', 'Editing a.rs', null],
    ['Builder', 'codex', 'builder', 'error', null, null, 'CLI exited'],
  ]);
  const detail = swarmDetail(swarm);
  assert.equal(detail.messages.length, 100, 'the newest hundred messages');
  assert.deepEqual([detail.messages[0].id, detail.messages.at(-1)?.text, detail.messages.at(-1)?.to], ['m30', 'message 129', 'Builder']);
  assert.deepEqual(detail.tasks.map((t) => [t.id, t.owner, t.dependsOn]), [['t1', null, []], ['t2', 'Coordinator', ['t1']], ['t3', null, []]]);
  assert.equal(detail.goals[0].title, 'Release 1.0');
  groups.push('Swarms: agents with their CLI, role, state, current task and activity; goals, tasks and the newest 100 messages; progress leaves cancelled tasks out');
}

{
  const projects: BoardProject[] = [{ id: 'b1', name: 'Release', createdAt: '2026-01-01', taskCount: 3 }, { id: 'b2', name: 'Other', createdAt: '2026-01-02', taskCount: 0, lastOpenedAt: '2026-02-01' }];
  assert.deepEqual(boardList(projects, [swarm]).map((b) => [b.id, b.cards, b.swarmId, b.lastOpenedAt]), [['b1', 3, 'sw1', null], ['b2', 0, null, '2026-02-01']]);
  const tasks: BoardTask[] = [
    { id: 'c2', projectId: 'b1', title: 'Second', status: 'todo', sortOrder: 2, createdAt: '2026-01-02', updatedAt: '2026-01-02' },
    { id: 'c1', projectId: 'b1', title: 'First', status: 'todo', sortOrder: 1, createdAt: '2026-01-03', updatedAt: '2026-01-03' },
    { id: 'c3', projectId: 'b1', title: 'Done', status: 'done', sortOrder: 0, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  ];
  const columns = boardColumns([{ id: 'todo', label: 'To do' }, { id: 'doing', label: 'In progress' }, { id: 'done', label: 'Complete' }], tasks);
  assert.deepEqual(columns.map((c) => [c.id, c.title, c.cards.map((card) => card.id)]), [['todo', 'To do', ['c1', 'c2']], ['doing', 'In progress', []], ['done', 'Complete', ['c3']]]);
  groups.push('Boards: each board with its card count and the Swarm it belongs to; columns in the board\'s own order and words, cards in their sort order');
}

{
  const hubs: MemoryHub[] = [{ path: 'D:\\hub', name: 'Hub', count: 3, present: true, sections: [{ id: 's1', name: 'Wiki', memoryFiles: ['b.md'] }] }];
  const graph: MemoryGraph = {
    nodes: [
      { id: 'D:\\hub\\.spalecontestmemory\\a.md', title: 'A', hub: 'D:\\hub', words: 10, x: null, y: null },
      { id: 'D:\\hub\\.spalecontestmemory\\b.md', title: 'B', hub: 'D:\\hub', words: 5, x: 1, y: 2 },
      { id: 'D:\\hub\\.spalecontestmemory\\c.md', title: 'C', hub: 'D:\\hub', words: 99, x: null, y: null },
    ],
    edges: [{ from: 'D:\\hub\\.spalecontestmemory\\a.md', to: 'D:\\hub\\.spalecontestmemory\\b.md' }, { from: 'D:\\hub\\.spalecontestmemory\\c.md', to: 'D:\\hub\\.spalecontestmemory\\b.md' }],
  };
  const all = memoryGraphView(graph, hubs);
  assert.deepEqual(all.nodes.map((n) => [n.label, n.degree, n.section, n.hubName]), [['B', 2, 'Wiki', 'Hub'], ['C', 1, null, 'Hub'], ['A', 1, null, 'Hub']]);
  assert.equal(all.edges.length, 2);
  assert.deepEqual([all.total, all.truncated], [{ nodes: 3, edges: 2 }, false]);
  const two = memoryGraphView(graph, hubs, 2);
  assert.deepEqual([two.nodes.map((n) => n.label), two.edges.map((e) => e.id), two.truncated], [['B', 'C'], ['D:\\hub\\.spalecontestmemory\\c.md>D:\\hub\\.spalecontestmemory\\b.md'], true]);
  assert.equal(memoryGraphView(graph, hubs, 'x').nodes.length, Math.min(3, MEMORY_GRAPH_LIMIT));
  groups.push('Memory graph: the best-linked notes first up to the limit, only the edges between kept notes, hub and section names attached');
}

{
  assert.deepEqual(remoteFeatures(['hello', 'overview', 'app.info', 'session.send', 'sessions.list', 'board.get', 'board.add', 'screen.capture']), ['app', 'board', 'screen', 'sessions']);
  groups.push('app.info features are the method groups the window really answers');
}

console.log(`PASS ${groups.length} remote studio groups:\n- ${groups.join('\n- ')}`);
