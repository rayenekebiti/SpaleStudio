import { create } from 'zustand';
import type { ProblemSeverity } from '../../shared/types';

export interface DiagnosticEntry {
  id: string;
  filePath: string;
  severity: ProblemSeverity;
  message: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  source: string;
}

interface DiagnosticCounts {
  errors: number;
  warnings: number;
  infos: number;
}

interface EditorDiagnosticsStore {
  diagnostics: Record<string, DiagnosticEntry[]>;

  setDiagnostics: (filePath: string, entries: DiagnosticEntry[]) => void;
  clearDiagnostics: (filePath: string) => void;
  clearAll: () => void;
  getAllFlat: () => DiagnosticEntry[];
  getCounts: () => DiagnosticCounts;
}

export const useEditorDiagnosticsStore = create<EditorDiagnosticsStore>((set, get) => ({
  diagnostics: {},

  setDiagnostics: (filePath, entries) => {
    set((s) => ({
      diagnostics: { ...s.diagnostics, [filePath]: entries },
    }));
  },

  clearDiagnostics: (filePath) => {
    set((s) => {
      const next = { ...s.diagnostics };
      delete next[filePath];
      return { diagnostics: next };
    });
  },

  clearAll: () => set({ diagnostics: {} }),

  getAllFlat: () => {
    const all: DiagnosticEntry[] = [];
    const diags = get().diagnostics;
    for (const entries of Object.values(diags)) {
      all.push(...entries);
    }
    return all.sort((a, b) => {
      const sevOrder: Record<ProblemSeverity, number> = { error: 0, warning: 1, info: 2 };
      return (sevOrder[a.severity] - sevOrder[b.severity]) || a.filePath.localeCompare(b.filePath) || a.line - b.line;
    });
  },

  getCounts: () => {
    const diags = get().diagnostics;
    let errors = 0, warnings = 0, infos = 0;
    for (const entries of Object.values(diags)) {
      for (const e of entries) {
        if (e.severity === 'error') errors++;
        else if (e.severity === 'warning') warnings++;
        else infos++;
      }
    }
    return { errors, warnings, infos };
  },
}));
