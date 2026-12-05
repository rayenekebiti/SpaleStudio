import { create } from 'zustand';
import { useFileExplorerStore } from './file-explorer-store';
import { saveAllBeforeRun, useRunnerStore } from './runner-store';
import { getLanguageFromExtension, getViewerType } from '../components/files/ViewerRegistry';

export interface AssistEdit {
  path: string;
  next: string;
  hunks: number;
  before: string;
  applied?: boolean;
}

export interface AssistMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  edits?: AssistEdit[];
  failed?: Array<{ path: string; reason: string }>;
  actions?: Array<{ kind: 'run'; path: string } | { kind: 'stop' }>;
  error?: string;
}

interface AssistStore {
  messages: AssistMessage[];
  busy: boolean;
  mode: 'ask' | 'edit';

  setMode: (mode: 'ask' | 'edit') => void;
  send: (text: string, expectedContext?: string) => Promise<void>;
  clear: () => void;

  applyEdit: (messageId: string, path: string) => void;
  applyAll: (messageId: string) => void;
  discardEdit: (messageId: string, path: string) => void;

  runPath: (path: string) => Promise<void>;
  stopRun: () => void;
}

export function openCodeFiles() {
  const { openFiles } = useFileExplorerStore.getState();
  const seen = new Set<string>();
  return openFiles.filter((f) => {
    const kind = getViewerType(`.${f.extension}`);
    if (kind !== 'code' && kind !== 'markdown' && kind !== 'csv' && kind !== 'html-preview') {
      return false;
    }
    const key = f.path.replace(/\\/g, '/').toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function hasCodeOpen(): boolean {
  return openCodeFiles().length > 0;
}


const THREAD_KEY = 'spale.assist.thread';
const THREAD_BUDGET = 1_500_000;

function threadKey(): string {
  try {
    const id = window.localStorage.getItem('spale.currentUserId');
    return id ? `${THREAD_KEY}.${id}` : THREAD_KEY;
  } catch {
    return THREAD_KEY;
  }
}

function loadThread(): AssistMessage[] {
  try {
    const raw = window.localStorage.getItem(threadKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AssistMessage[]) : [];
  } catch {
    return [];
  }
}

function saveThread(messages: AssistMessage[]): void {
  try {
    let keep = messages;
    let text = JSON.stringify(keep);
    while (text.length > THREAD_BUDGET && keep.length > 2) {
      keep = keep.slice(2);
      text = JSON.stringify(keep);
    }
    window.localStorage.setItem(threadKey(), text);
  } catch {
  }
}

export const useAssistStore = create<AssistStore>((set, get) => ({
  messages: loadThread(),
  busy: false,
  mode: 'edit',

  setMode: (mode) => set({ mode }),
  clear: () => {
    try { window.localStorage.removeItem(threadKey()); } catch { }
    set({ messages: [] });
  },

  send: async (text, expectedContext) => {
    const trimmed = text.trim();
    if (expectedContext !== undefined && assistContextKey() !== expectedContext) {
      throw new Error('SpaleAssist context changed before send. Review the current context again.');
    }
    if (!trimmed || get().busy) return;

    const files = openCodeFiles();
    const { activeFilePath } = useFileExplorerStore.getState();

    const mine: AssistMessage = {
      id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: trimmed,
    };
    set((s) => ({ messages: [...s.messages, mine], busy: true }));

    const history = get().messages
      .filter((m) => !m.error)
      .map((m) => ({ role: m.role, content: m.content }));

    let result;
    try {
      result = await window.spalestudio.assistChat({
        messages: history,
        files: files.map((f) => ({
          path: f.path,
          content: f.content,
          language: getLanguageFromExtension(`.${f.extension}`),
          dirty: f.isDirty,
        })),
        activePath: activeFilePath || undefined,
        mode: get().mode,
      });
    } catch (err) {
      result = {
        ok: false as const,
        reason: err instanceof Error ? err.message : 'The assistant could not be reached.',
      };
    }

    const reply: AssistMessage = {
      id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      content: result.ok ? result.reply : '',
      ...(result.ok
        ? {
            edits: result.edits.map((e) => ({
              ...e,
              before: files.find((f) => f.path === e.path)?.content ?? '',
            })),
            failed: result.failed,
            actions: result.actions,
          }
        : { error: result.reason }),
    };

    set((s) => ({ messages: [...s.messages, reply], busy: false }));
  },

  applyEdit: (messageId, path) => {
    const message = get().messages.find((m) => m.id === messageId);
    const edit = message?.edits?.find((e) => e.path === path);
    if (!edit || edit.applied) return;

    useFileExplorerStore.getState().updateFileContent(edit.path, edit.next);

    set((s) => ({
      messages: s.messages.map((m) =>
        m.id !== messageId ? m : {
          ...m,
          edits: m.edits?.map((e) => (e.path === path ? { ...e, applied: true } : e)),
        },
      ),
    }));
  },

  applyAll: (messageId) => {
    const message = get().messages.find((m) => m.id === messageId);
    for (const edit of message?.edits ?? []) {
      if (!edit.applied) get().applyEdit(messageId, edit.path);
    }
  },

  discardEdit: (messageId, path) => {
    set((s) => ({
      messages: s.messages.map((m) =>
        m.id !== messageId ? m : { ...m, edits: m.edits?.filter((e) => e.path !== path) },
      ),
    }));
  },

  runPath: async (path) => {
    const { rootPath } = useFileExplorerStore.getState();
    if (!(await saveAllBeforeRun())) return;
    await useRunnerStore.getState().runActiveFile(path, rootPath || '');
  },

  stopRun: () => {
    const runner = useRunnerStore.getState();
    if (runner.activeTaskId) runner.stopTask(runner.activeTaskId);
  },
}));

export function assistContextKey(): string {
  const store = useAssistStore.getState();
  return JSON.stringify({ account: threadKey(), mode: store.mode, busy: store.busy,
    messages: store.messages,
    files: openCodeFiles().map(f => ({ path: f.path, content: f.content, dirty: f.isDirty })),
    activePath: useFileExplorerStore.getState().activeFilePath });
}

useAssistStore.subscribe((state, prev) => {
  if (state.messages !== prev.messages) saveThread(state.messages);
});
