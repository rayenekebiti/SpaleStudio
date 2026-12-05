import { create } from 'zustand';
import type { Note, NoteCreateInput, NoteUpdateInput, Notebook } from '../../shared/types';


export const NOTE_TEMPLATES: Array<{ id: string; name: string; icon: string; category: string; content: string }> = [
  {
    id: 'daily-journal',
    name: 'Daily Journal',
    icon: 'journal',
    category: 'Journal',
    content: `## How was today?\n\n\n\n## What did I accomplish?\n\n- \n\n## What am I grateful for?\n\n- \n\n## Tomorrow's plan\n\n- \n`,
  },
  {
    id: 'study-session',
    name: 'Study Session Note',
    icon: 'study',
    category: 'Study',
    content: `## Topic\n\n\n\n## Key Concepts\n\n- \n\n## Notes\n\n\n\n## Questions\n\n- \n\n## Summary\n\n`,
  },
  {
    id: 'weekly-plan',
    name: 'Weekly Plan',
    icon: 'plan',
    category: 'Plans',
    content: `## Goals for this week\n\n- [ ] \n- [ ] \n- [ ] \n\n## Monday\n\n- \n\n## Tuesday\n\n- \n\n## Wednesday\n\n- \n\n## Thursday\n\n- \n\n## Friday\n\n- \n\n## Weekend\n\n- \n\n## Review\n\n`,
  },
  {
    id: 'project-note',
    name: 'Project Note',
    icon: 'project',
    category: 'Projects',
    content: `## Project\n\n\n\n## Goals\n\n- \n\n## Progress\n\n- [ ] \n\n## Issues / Blockers\n\n- \n\n## Next Steps\n\n- \n`,
  },
  {
    id: 'brain-dump',
    name: 'Brain Dump',
    icon: 'ideas',
    category: 'Ideas',
    content: `## Brain Dump\n\nJust write. Don't organize. Don't edit.\n\n---\n\n`,
  },
  {
    id: 'todo-note',
    name: 'To-Do Note',
    icon: 'todo',
    category: 'Plans',
    content: `## To-Do\n\n### High Priority\n\n- [ ] \n\n### Medium Priority\n\n- [ ] \n\n### Low Priority\n\n- [ ] \n\n### Done\n\n- [x] \n`,
  },
];

export const NOTE_CATEGORIES = [
  'General', 'Journal', 'Study', 'Plans', 'Coding Notes', 'Ideas', 'Daily', 'Projects',
] as const;


export type NoteSortBy = 'updated' | 'created' | 'alpha' | 'pinned';
export type NoteFilter = 'all' | 'pinned' | 'journal' | string;

interface NotesStore {
  notes: Note[];
  notebooks: Notebook[];
  activeNoteId: number | null;
  activeNotebookId: number | null;

  isLoaded: boolean;
  searchQuery: string;
  searchResults: Note[];
  sortBy: NoteSortBy;
  filter: NoteFilter;
  viewMode: 'list' | 'grid';

  loadNotes: () => Promise<void>;
  loadNotebooks: () => Promise<void>;
  loadAll: () => Promise<void>;

  createNote: (input: NoteCreateInput) => Promise<Note | null>;
  createFromTemplate: (templateId: string) => Promise<Note | null>;
  createJournalEntry: (date?: string) => Promise<Note | null>;
  updateNote: (id: number, input: NoteUpdateInput) => Promise<boolean>;
  deleteNote: (id: number) => Promise<boolean>;
  duplicateNote: (id: number) => Promise<Note | null>;
  togglePin: (id: number) => Promise<void>;
  setActiveNote: (id: number | null) => void;

  createNotebook: (name: string, icon?: string, color?: string) => Promise<Notebook | null>;
  updateNotebook: (id: number, name: string, icon?: string, color?: string) => Promise<boolean>;
  deleteNotebook: (id: number) => Promise<boolean>;
  setActiveNotebook: (id: number | null) => void;

  searchNotes: (query: string) => Promise<void>;
  clearSearch: () => void;
  setSortBy: (sort: NoteSortBy) => void;
  setFilter: (filter: NoteFilter) => void;
  setViewMode: (mode: 'list' | 'grid') => void;

  getActiveNote: () => Note | null;
  getFilteredNotes: () => Note[];
  getRecentNotes: () => Note[];
  getPinnedNotes: () => Note[];
  getJournalNotes: () => Note[];
}

function sortNotes(notes: Note[], sortBy: NoteSortBy): Note[] {
  const sorted = [...notes];
  switch (sortBy) {
    case 'updated':
      return sorted.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    case 'created':
      return sorted.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    case 'alpha':
      return sorted.sort((a, b) => a.title.localeCompare(b.title));
    case 'pinned':
      return sorted.sort((a, b) => {
        if (a.isPinned !== b.isPinned) return b.isPinned - a.isPinned;
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });
    default:
      return sorted;
  }
}

export const useNotesStore = create<NotesStore>((set, get) => ({
  notes: [],
  notebooks: [],
  activeNoteId: null,
  activeNotebookId: null,
  isLoaded: false,
  searchQuery: '',
  searchResults: [],
  sortBy: 'pinned',
  filter: 'all',
  viewMode: 'list',

  loadNotes: async () => {
    try {
      const notes = await window.spalestudio.notesGetAll();
      set({ notes, isLoaded: true });
    } catch { set({ isLoaded: true }); }
  },

  loadNotebooks: async () => {
    try {
      const notebooks = await window.spalestudio.notebooksGetAll();
      set({ notebooks });
    } catch {}
  },

  loadAll: async () => {
    await Promise.all([get().loadNotes(), get().loadNotebooks()]);
  },

  createNote: async (input) => {
    const note = await window.spalestudio.notesCreate(input);
    if (note) {
      set(s => ({ notes: [note, ...s.notes], activeNoteId: note.id }));
    }
    return note;
  },

  createFromTemplate: async (templateId) => {
    const template = NOTE_TEMPLATES.find(t => t.id === templateId);
    if (!template) return null;
    return get().createNote({
      title: template.name,
      content: template.content,
      category: template.category,
      template: template.id,
    });
  },

  createJournalEntry: async (date) => {
    const d = date || new Date().toISOString().slice(0, 10);
    const existing = get().notes.find(n => n.isJournal && n.journalDate === d);
    if (existing) {
      set({ activeNoteId: existing.id });
      return existing;
    }
    const dayName = new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    const template = NOTE_TEMPLATES.find(t => t.id === 'daily-journal');
    return get().createNote({
      title: dayName,
      content: template?.content || `## ${dayName}\n\n`,
      category: 'Journal',
      isJournal: true,
      journalDate: d,
      template: 'daily-journal',
    });
  },

  updateNote: async (id, input) => {
    const success = await window.spalestudio.notesUpdate(id, input);
    if (success) {
      set(s => ({
        notes: s.notes.map(n => n.id === id ? {
          ...n,
          ...input,
          tags: input.tags ? JSON.stringify(input.tags) : n.tags,
          isPinned: input.isPinned !== undefined ? (input.isPinned ? 1 : 0) : n.isPinned,
          updatedAt: new Date().toISOString(),
          wordCount: input.content ? input.content.split(/\s+/).filter(Boolean).length : n.wordCount,
        } : n),
      }));
    }
    return success;
  },

  deleteNote: async (id) => {
    const success = await window.spalestudio.notesDelete(id);
    if (success) {
      set(s => ({
        notes: s.notes.filter(n => n.id !== id),
        activeNoteId: s.activeNoteId === id ? null : s.activeNoteId,
      }));
    }
    return success;
  },

  duplicateNote: async (id) => {
    const note = await window.spalestudio.notesDuplicate(id);
    if (note) {
      set(s => ({ notes: [note, ...s.notes], activeNoteId: note.id }));
    }
    return note;
  },

  togglePin: async (id) => {
    const note = get().notes.find(n => n.id === id);
    if (!note) return;
    await get().updateNote(id, { isPinned: !note.isPinned });
  },

  setActiveNote: (id) => set({ activeNoteId: id }),

  createNotebook: async (name, icon, color) => {
    const nb = await window.spalestudio.notebooksCreate(name, icon, color);
    if (nb) set(s => ({ notebooks: [...s.notebooks, nb] }));
    return nb;
  },

  updateNotebook: async (id, name, icon, color) => {
    const success = await window.spalestudio.notebooksUpdate(id, name, icon, color);
    if (success) {
      set(s => ({ notebooks: s.notebooks.map(nb => nb.id === id ? { ...nb, name, icon: icon || nb.icon, color: color || nb.color, updatedAt: new Date().toISOString() } : nb) }));
    }
    return success;
  },

  deleteNotebook: async (id) => {
    const success = await window.spalestudio.notebooksDelete(id);
    if (success) {
      set(s => ({
        notebooks: s.notebooks.filter(nb => nb.id !== id),
        activeNotebookId: s.activeNotebookId === id ? null : s.activeNotebookId,
      }));
    }
    return success;
  },

  setActiveNotebook: (id) => {
    set({ activeNotebookId: id, filter: id ? `notebook:${id}` : 'all' });
  },

  searchNotes: async (query) => {
    if (!query.trim()) {
      set({ searchQuery: '', searchResults: [] });
      return;
    }
    set({ searchQuery: query });
    const results = await window.spalestudio.notesSearch(query);
    set({ searchResults: results });
  },

  clearSearch: () => set({ searchQuery: '', searchResults: [] }),

  setSortBy: (sortBy) => set({ sortBy }),
  setFilter: (filter) => set({ filter }),
  setViewMode: (mode) => set({ viewMode: mode }),

  getActiveNote: () => {
    const { notes, activeNoteId } = get();
    return notes.find(n => n.id === activeNoteId) || null;
  },

  getFilteredNotes: () => {
    const { notes, filter, sortBy, activeNotebookId } = get();
    let filtered = notes;

    if (filter === 'pinned') {
      filtered = notes.filter(n => n.isPinned);
    } else if (filter === 'journal') {
      filtered = notes.filter(n => n.isJournal);
    } else if (filter.startsWith('notebook:')) {
      const nbId = parseInt(filter.split(':')[1]);
      filtered = notes.filter(n => n.notebookId === nbId);
    } else if (filter !== 'all') {
      filtered = notes.filter(n => n.category === filter);
    } else if (activeNotebookId) {
      filtered = notes.filter(n => n.notebookId === activeNotebookId);
    }

    return sortNotes(filtered, sortBy);
  },

  getRecentNotes: () => {
    return [...get().notes]
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 10);
  },

  getPinnedNotes: () => {
    return get().notes.filter(n => n.isPinned);
  },

  getJournalNotes: () => {
    return get().notes
      .filter(n => n.isJournal)
      .sort((a, b) => (b.journalDate || '').localeCompare(a.journalDate || ''));
  },
}));
