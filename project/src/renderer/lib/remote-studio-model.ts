import type { BoardProject, BoardStatus, BoardTask, MemoryGraph, MemoryHub } from '../../shared/types';
import type { SwarmRecord } from './swarm/types';
import { isoTime } from './remote-sessions-model';

export const MEMORY_GRAPH_LIMIT = 300;
export const MEMORY_GRAPH_MOST = 2000;
export const SWARM_MESSAGES = 100;

const fileName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function swarmSummary(swarm: SwarmRecord, line: (text: string | undefined) => string | null = (text) => text?.trim() || null) {
  const tasks = new Map(swarm.tasks.map((task) => [task.id, task]));
  const done = swarm.tasks.filter((task) => task.status === 'done').length;
  const counted = swarm.tasks.filter((task) => task.status !== 'cancelled').length;
  return {
    id: swarm.workspaceId,
    name: swarm.name,
    status: swarm.status,
    goal: swarm.goal,
    rootPath: swarm.rootPath,
    boardId: swarm.boardProjectId ?? null,
    createdAt: isoTime(swarm.createdAt),
    progress: { done, total: counted },
    agents: swarm.agents.map((agent) => {
      const task = agent.currentTaskId ? tasks.get(agent.currentTaskId) : undefined;
      return {
        id: agent.id,
        label: agent.label,
        cli: agent.agentType,
        role: agent.role,
        state: agent.status,
        task: task ? { id: task.id, title: task.title, status: task.status } : null,
        activity: line(agent.activityText),
        sessionId: agent.sessionId ?? null,
        error: agent.errorMessage ?? null,
      };
    }),
  };
}

export function swarmDetail(swarm: SwarmRecord, line?: (text: string | undefined) => string | null, messages = SWARM_MESSAGES) {
  return {
    ...swarmSummary(swarm, line),
    goals: swarm.goals.map((goal) => ({ id: goal.id, title: goal.title, status: goal.status, description: goal.description ?? null })),
    tasks: swarm.tasks.map((task) => ({
      id: task.id, goalId: task.goalId, title: task.title, status: task.status, owner: task.ownerAgentLabel ?? null,
      description: task.description ?? null, blockedReason: task.blockedReason ?? null, dependsOn: task.dependsOn,
      updatedAt: isoTime(task.updatedAt),
    })),
    messages: swarm.messages.slice(-messages).map((message) => ({
      id: message.id, from: message.fromAgentLabel, to: message.toAgentLabel ?? null, text: message.content,
      type: message.type, at: isoTime(message.timestamp),
    })),
  };
}

export function boardList(projects: readonly BoardProject[], swarms: readonly SwarmRecord[]) {
  return projects.map((project) => ({
    id: project.id,
    name: project.name,
    cards: project.taskCount,
    createdAt: project.createdAt,
    lastOpenedAt: project.lastOpenedAt ?? null,
    swarmId: swarms.find((swarm) => swarm.boardProjectId === project.id)?.workspaceId ?? null,
  }));
}

export function boardColumns(columns: readonly { id: BoardStatus; label: string }[], tasks: readonly BoardTask[]) {
  return columns.map((column) => ({
    id: column.id,
    title: column.label,
    cards: tasks.filter((task) => task.status === column.id)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt))
      .map((task) => ({ id: task.id, title: task.title, status: task.status, order: task.sortOrder, createdAt: task.createdAt, updatedAt: task.updatedAt })),
  }));
}

export function memoryGraphView(graph: MemoryGraph, hubs: readonly MemoryHub[], limit?: unknown) {
  const most = typeof limit === 'number' && Number.isInteger(limit) && limit > 0 ? Math.min(limit, MEMORY_GRAPH_MOST) : MEMORY_GRAPH_LIMIT;
  const degree = new Map<string, number>();
  for (const edge of graph.edges) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }
  const kept = [...graph.nodes]
    .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || b.words - a.words || a.title.localeCompare(b.title))
    .slice(0, most);
  const keptIds = new Set(kept.map((node) => node.id));
  const hubOf = new Map(hubs.map((hub) => [hub.path, hub]));
  const sectionOf = (hub: MemoryHub | undefined, id: string): string | null =>
    hub?.sections.find((section) => section.memoryFiles.includes(fileName(id)))?.name ?? null;
  return {
    nodes: kept.map((node) => {
      const hub = hubOf.get(node.hub);
      return {
        id: node.id, label: node.title, type: 'note', hub: node.hub, hubName: hub?.name ?? fileName(node.hub),
        section: sectionOf(hub, node.id), words: node.words, degree: degree.get(node.id) ?? 0, x: node.x, y: node.y,
      };
    }),
    edges: graph.edges.filter((edge) => keptIds.has(edge.from) && keptIds.has(edge.to))
      .map((edge) => ({ id: `${edge.from}>${edge.to}`, from: edge.from, to: edge.to, type: 'link' })),
    hubs: hubs.map((hub) => ({ id: hub.path, name: hub.name, notes: hub.count, present: hub.present, sections: hub.sections.map((section) => section.name) })),
    total: { nodes: graph.nodes.length, edges: graph.edges.length },
    truncated: graph.nodes.length > kept.length,
    partial: !!graph.metadataPartial,
  };
}

export function remoteFeatures(methods: readonly string[]): string[] {
  const groups = new Set<string>();
  for (const method of methods) {
    const dot = method.indexOf('.');
    if (dot <= 0) continue;
    const group = method.slice(0, dot);
    groups.add(group === 'session' ? 'sessions' : group);
  }
  return [...groups].sort();
}
