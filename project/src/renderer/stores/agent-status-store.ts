import { create } from 'zustand';

export type AgentStatus = 'idle' | 'thinking' | 'streaming' | 'done' | 'error' | 'stopped';

interface AgentStatusEntry {
  status: AgentStatus;
  startedAt?: number;
  error?: string;
}

interface AgentStatusStore {
  agents: Record<string, AgentStatusEntry>;

  getStatus: (sessionId: string) => AgentStatus;
  getEntry: (sessionId: string) => AgentStatusEntry | undefined;
  setThinking: (sessionId: string) => void;
  setStreaming: (sessionId: string) => void;
  setDone: (sessionId: string) => void;
  setError: (sessionId: string, error?: string) => void;
  setStopped: (sessionId: string) => void;
  setIdle: (sessionId: string) => void;
  clear: (sessionId: string) => void;

  activeAgents: Record<string, AgentStatus>;
}

export const useAgentStatusStore = create<AgentStatusStore>((set, get) => ({
  agents: {},
  activeAgents: {},

  getStatus: (sessionId) => {
    return get().agents[sessionId]?.status || 'idle';
  },

  getEntry: (sessionId) => {
    return get().agents[sessionId];
  },

  setThinking: (sessionId) => {
    const entry: AgentStatusEntry = { status: 'thinking', startedAt: Date.now() };
    set({
      agents: { ...get().agents, [sessionId]: entry },
      activeAgents: { ...get().activeAgents, [sessionId]: 'thinking' },
    });
  },

  setStreaming: (sessionId) => {
    const prev = get().agents[sessionId];
    const entry: AgentStatusEntry = { status: 'streaming', startedAt: prev?.startedAt || Date.now() };
    set({
      agents: { ...get().agents, [sessionId]: entry },
      activeAgents: { ...get().activeAgents, [sessionId]: 'streaming' },
    });
  },

  setDone: (sessionId) => {
    const entry: AgentStatusEntry = { status: 'done' };
    const nextAgents = { ...get().agents, [sessionId]: entry };
    const nextActive = { ...get().activeAgents, [sessionId]: 'done' as AgentStatus };
    set({ agents: nextAgents, activeAgents: nextActive });
    setTimeout(() => {
      if (get().agents[sessionId]?.status === 'done') {
        get().setIdle(sessionId);
      }
    }, 5000);
  },

  setError: (sessionId, error) => {
    const entry: AgentStatusEntry = { status: 'error', error };
    set({
      agents: { ...get().agents, [sessionId]: entry },
      activeAgents: { ...get().activeAgents, [sessionId]: 'error' },
    });
  },

  setStopped: (sessionId) => {
    const entry: AgentStatusEntry = { status: 'stopped' };
    set({
      agents: { ...get().agents, [sessionId]: entry },
      activeAgents: { ...get().activeAgents, [sessionId]: 'stopped' },
    });
    setTimeout(() => {
      if (get().agents[sessionId]?.status === 'stopped') {
        get().setIdle(sessionId);
      }
    }, 3000);
  },

  setIdle: (sessionId) => {
    const nextAgents = { ...get().agents };
    delete nextAgents[sessionId];
    const nextActive = { ...get().activeAgents };
    delete nextActive[sessionId];
    set({ agents: nextAgents, activeAgents: nextActive });
  },

  clear: (sessionId) => {
    const nextAgents = { ...get().agents };
    delete nextAgents[sessionId];
    const nextActive = { ...get().activeAgents };
    delete nextActive[sessionId];
    set({ agents: nextAgents, activeAgents: nextActive });
  },
}));
