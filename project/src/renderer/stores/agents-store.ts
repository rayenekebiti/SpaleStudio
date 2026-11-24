import { create } from 'zustand';
import type { Agent, AgentConversation, AgentMessage, AgentMemory, CreateAgentInput, CreateMemoryInput } from '../../shared/types';

interface AgentsStore {
  agents: Agent[];
  isLoading: boolean;
  selectedAgent: Agent | null;
  conversations: AgentConversation[];
  activeConversation: AgentConversation | null;
  messages: AgentMessage[];
  memories: AgentMemory[];
  showCreateAgent: boolean;
  showAgentSettings: boolean;

  loadAgents: (projectId?: string | null) => Promise<void>;
  createAgent: (input: CreateAgentInput) => Promise<Agent | null>;
  updateAgent: (id: number, updates: Partial<CreateAgentInput>) => Promise<void>;
  deleteAgent: (id: number) => Promise<void>;
  duplicateAgent: (id: number) => Promise<void>;
  selectAgent: (agent: Agent | null) => Promise<void>;
  togglePinAgent: (id: number) => Promise<void>;

  loadConversations: (agentId: number) => Promise<void>;
  createConversation: (agentId: number, title?: string, projectId?: string | null) => Promise<AgentConversation | null>;
  deleteConversation: (id: number) => Promise<void>;
  selectConversation: (conv: AgentConversation | null) => Promise<void>;

  loadMessages: (conversationId: number) => Promise<void>;
  sendMessage: (conversationId: number, content: string) => Promise<void>;

  loadMemory: (agentId: number, projectId?: string | null) => Promise<void>;
  addMemory: (input: CreateMemoryInput) => Promise<void>;
  updateMemory: (id: number, content: string) => Promise<void>;
  deleteMemory: (id: number) => Promise<void>;

  setShowCreateAgent: (show: boolean) => void;
  setShowAgentSettings: (show: boolean) => void;
}

export const useAgentsStore = create<AgentsStore>((set, get) => ({
  agents: [],
  isLoading: false,
  selectedAgent: null,
  conversations: [],
  activeConversation: null,
  messages: [],
  memories: [],
  showCreateAgent: false,
  showAgentSettings: false,

  loadAgents: async (projectId) => {
    set({ isLoading: true });
    try {
      const agents = await window.spalestudio.getAgents(projectId);
      set({ agents: agents || [], isLoading: false });
    } catch (err) {
      console.error('[SpaleStudio] Failed to load agents:', err);
      set({ agents: [], isLoading: false });
    }
  },

  createAgent: async (input) => {
    try {
      const agent = await window.spalestudio.createAgent(input);
      if (agent) {
        set({ agents: [agent, ...get().agents], showCreateAgent: false });
      }
      return agent;
    } catch (err) {
      console.error('[SpaleStudio] Failed to create agent:', err);
      return null;
    }
  },

  updateAgent: async (id, updates) => {
    try {
      await window.spalestudio.updateAgent(id, updates);
      const agents = get().agents.map((a) =>
        a.id === id ? { ...a, ...updates, updatedAt: new Date().toISOString() } : a
      );
      set({ agents });
      if (get().selectedAgent?.id === id) {
        set({ selectedAgent: agents.find((a) => a.id === id) || null });
      }
    } catch (err) {
      console.error('[SpaleStudio] Failed to update agent:', err);
    }
  },

  deleteAgent: async (id) => {
    try {
      await window.spalestudio.deleteAgent(id);
      set({
        agents: get().agents.filter((a) => a.id !== id),
        selectedAgent: get().selectedAgent?.id === id ? null : get().selectedAgent,
        conversations: get().selectedAgent?.id === id ? [] : get().conversations,
        activeConversation: get().selectedAgent?.id === id ? null : get().activeConversation,
        messages: get().selectedAgent?.id === id ? [] : get().messages,
      });
    } catch (err) {
      console.error('[SpaleStudio] Failed to delete agent:', err);
    }
  },

  duplicateAgent: async (id) => {
    try {
      const agent = await window.spalestudio.duplicateAgent(id);
      if (agent) {
        set({ agents: [agent, ...get().agents] });
      }
    } catch (err) {
      console.error('[SpaleStudio] Failed to duplicate agent:', err);
    }
  },

  selectAgent: async (agent) => {
    set({ selectedAgent: agent, activeConversation: null, messages: [], memories: [] });
    if (agent) {
      await Promise.all([
        get().loadConversations(agent.id),
        get().loadMemory(agent.id),
      ]);
    } else {
      set({ conversations: [] });
    }
  },

  togglePinAgent: async (id) => {
    const agent = get().agents.find((a) => a.id === id);
    if (!agent) return;
    await get().updateAgent(id, { pinned: !agent.pinned } as any);
  },

  loadConversations: async (agentId) => {
    try {
      const conversations = await window.spalestudio.getConversations(agentId);
      set({ conversations: conversations || [] });
    } catch (err) {
      console.error('[SpaleStudio] Failed to load conversations:', err);
      set({ conversations: [] });
    }
  },

  createConversation: async (agentId, title, projectId) => {
    try {
      const conv = await window.spalestudio.createConversation({ agentId, title, projectId });
      if (conv) {
        set({ conversations: [conv, ...get().conversations] });
      }
      return conv;
    } catch (err) {
      console.error('[SpaleStudio] Failed to create conversation:', err);
      return null;
    }
  },

  deleteConversation: async (id) => {
    try {
      await window.spalestudio.deleteConversation(id);
      set({
        conversations: get().conversations.filter((c) => c.id !== id),
        activeConversation: get().activeConversation?.id === id ? null : get().activeConversation,
        messages: get().activeConversation?.id === id ? [] : get().messages,
      });
    } catch (err) {
      console.error('[SpaleStudio] Failed to delete conversation:', err);
    }
  },

  selectConversation: async (conv) => {
    set({ activeConversation: conv, messages: [] });
    if (conv) {
      await get().loadMessages(conv.id);
    }
  },

  loadMessages: async (conversationId) => {
    try {
      const messages = await window.spalestudio.getMessages(conversationId);
      set({ messages: messages || [] });
    } catch (err) {
      console.error('[SpaleStudio] Failed to load messages:', err);
      set({ messages: [] });
    }
  },

  sendMessage: async (conversationId, content) => {
    try {
      const userMsg = await window.spalestudio.addMessage(conversationId, 'user', content);
      if (userMsg) {
        set({ messages: [...get().messages, userMsg] });
      }
    } catch (err) {
      console.error('[SpaleStudio] Failed to send message:', err);
    }
  },

  loadMemory: async (agentId, projectId) => {
    try {
      const memories = await window.spalestudio.getAgentMemory(agentId, projectId);
      set({ memories: memories || [] });
    } catch (err) {
      console.error('[SpaleStudio] Failed to load memory:', err);
      set({ memories: [] });
    }
  },

  addMemory: async (input) => {
    try {
      const memory = await window.spalestudio.addAgentMemory(input);
      if (memory) {
        set({ memories: [memory, ...get().memories] });
      }
    } catch (err) {
      console.error('[SpaleStudio] Failed to add memory:', err);
    }
  },

  updateMemory: async (id, content) => {
    try {
      await window.spalestudio.updateAgentMemory(id, content);
      set({
        memories: get().memories.map((m) =>
          m.id === id ? { ...m, content, updatedAt: new Date().toISOString() } : m
        ),
      });
    } catch (err) {
      console.error('[SpaleStudio] Failed to update memory:', err);
    }
  },

  deleteMemory: async (id) => {
    try {
      await window.spalestudio.deleteAgentMemory(id);
      set({ memories: get().memories.filter((m) => m.id !== id) });
    } catch (err) {
      console.error('[SpaleStudio] Failed to delete memory:', err);
    }
  },

  setShowCreateAgent: (show) => set({ showCreateAgent: show }),
  setShowAgentSettings: (show) => set({ showAgentSettings: show }),
}));
