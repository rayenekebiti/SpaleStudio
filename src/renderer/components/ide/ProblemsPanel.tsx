import React, { useState, useMemo, useEffect } from 'react';
import {
  AlertCircle, AlertTriangle, Info, Trash2, Filter,
  Search, ChevronUp, ChevronDown, FileCode,
} from 'lucide-react';
import { useRunnerStore } from '../../stores/runner-store';
import { useEditorDiagnosticsStore, type DiagnosticEntry } from '../../stores/editor-diagnostics-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import type { ProblemSeverity } from '../../../shared/types';

const SEVERITY_ICON: Record<ProblemSeverity, React.ReactNode> = {
  error: <AlertCircle size={14} className="pp-icon pp-icon-error" />,
  warning: <AlertTriangle size={14} className="pp-icon pp-icon-warning" />,
  info: <Info size={14} className="pp-icon pp-icon-info" />,
};

const SEV_ORDER: Record<ProblemSeverity, number> = { error: 0, warning: 1, info: 2 };

type SortKey = 'severity' | 'file' | 'line' | 'message';
type SortDir = 'asc' | 'desc';

export const ProblemsPanel: React.FC = () => {
  const { problems, clearProblems, markProblemsSeen } = useRunnerStore();

  useEffect(() => { markProblemsSeen(); }, [markProblemsSeen, problems.length]);
  const { getAllFlat, getCounts, clearAll } = useEditorDiagnosticsStore();
  const { openFile } = useFileExplorerStore();

  const [filter, setFilter] = useState<ProblemSeverity | 'all'>('all');
  const [searchText, setSearchText] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('severity');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const counts = getCounts();
  const diagEntries = getAllFlat();

  const allEntries = useMemo(() => {
    const diagIds = new Set(diagEntries.map(d => d.id));
    const fromRunner: DiagnosticEntry[] = problems
      .filter(p => !diagIds.has(p.id))
      .map(p => ({
        id: p.id,
        filePath: p.file || '',
        severity: p.severity,
        message: p.message,
        line: p.line || 0,
        column: p.column || 0,
        source: p.source || 'runner',
      }));
    return [...diagEntries, ...fromRunner];
  }, [diagEntries, problems]);

  const filtered = useMemo(() => {
    let items = allEntries;
    if (filter !== 'all') {
      items = items.filter(e => e.severity === filter);
    }
    if (searchText.trim()) {
      const q = searchText.toLowerCase();
      items = items.filter(e =>
        e.message.toLowerCase().includes(q) ||
        e.filePath.toLowerCase().includes(q) ||
        e.source.toLowerCase().includes(q)
      );
    }
    return items;
  }, [allEntries, filter, searchText]);

  const sorted = useMemo(() => {
    const mul = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      switch (sortKey) {
        case 'severity': return mul * (SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
        case 'file': return mul * a.filePath.localeCompare(b.filePath);
        case 'line': return mul * (a.line - b.line);
        case 'message': return mul * a.message.localeCompare(b.message);
        default: return 0;
      }
    });
  }, [filtered, sortKey, sortDir]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const handleClick = (entry: DiagnosticEntry) => {
    if (entry.filePath) {
      openFile(entry.filePath);
    }
  };

  const handleClearAll = () => {
    clearProblems();
    clearAll();
  };

  const totalCount = allEntries.length;
  const errorCount = counts.errors + problems.filter(p => p.severity === 'error' && !diagEntries.find(d => d.id === p.id)).length;
  const warningCount = counts.warnings + problems.filter(p => p.severity === 'warning' && !diagEntries.find(d => d.id === p.id)).length;
  const infoCount = counts.infos + problems.filter(p => p.severity === 'info' && !diagEntries.find(d => d.id === p.id)).length;

  const SortIcon: React.FC<{ col: SortKey }> = ({ col }) => {
    if (sortKey !== col) return null;
    return sortDir === 'asc' ? <ChevronUp size={10} /> : <ChevronDown size={10} />;
  };

  return (
    <div className="pp-root">
      <div className="pp-header">
        <div className="pp-filters">
          <button
            className={`pp-filter-btn ${filter === 'all' ? 'pp-filter-active' : ''}`}
            onClick={() => setFilter('all')}
          >
            <Filter size={11} /> All <span className="pp-count">{totalCount}</span>
          </button>
          <button
            className={`pp-filter-btn pp-filter-error ${filter === 'error' ? 'pp-filter-active' : ''}`}
            onClick={() => setFilter('error')}
          >
            <AlertCircle size={11} /> <span className="pp-count">{errorCount}</span>
          </button>
          <button
            className={`pp-filter-btn pp-filter-warning ${filter === 'warning' ? 'pp-filter-active' : ''}`}
            onClick={() => setFilter('warning')}
          >
            <AlertTriangle size={11} /> <span className="pp-count">{warningCount}</span>
          </button>
          <button
            className={`pp-filter-btn pp-filter-info ${filter === 'info' ? 'pp-filter-active' : ''}`}
            onClick={() => setFilter('info')}
          >
            <Info size={11} /> <span className="pp-count">{infoCount}</span>
          </button>
        </div>

        <div className="pp-header-right">
          <div className="pp-search-wrap">
            <Search size={11} className="pp-search-icon" />
            <input
              className="pp-search"
              type="text"
              placeholder="Filter problems..."
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
            />
          </div>
          <button className="pp-clear-btn" onClick={handleClearAll} title="Clear all problems">
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      {sorted.length > 0 && (
        <div className="pp-col-headers">
          <button className="pp-col pp-col-sev" onClick={() => handleSort('severity')}>
            Type <SortIcon col="severity" />
          </button>
          <button className="pp-col pp-col-msg" onClick={() => handleSort('message')}>
            Message <SortIcon col="message" />
          </button>
          <button className="pp-col pp-col-file" onClick={() => handleSort('file')}>
            File <SortIcon col="file" />
          </button>
          <button className="pp-col pp-col-line" onClick={() => handleSort('line')}>
            Line <SortIcon col="line" />
          </button>
        </div>
      )}

      <div className="pp-list">
        {sorted.length === 0 ? (
          <div className="pp-empty">
            <div className="pp-empty-icon">
              <FileCode size={28} strokeWidth={1.2} />
            </div>
            <div className="pp-empty-text">No problems detected</div>
            <div className="pp-empty-hint">Problems from builds and the editor will appear here</div>
          </div>
        ) : (
          sorted.map((entry, i) => (
            <button
              key={entry.id}
              className={`pp-row ${i % 2 === 0 ? 'pp-row-even' : ''}`}
              onClick={() => handleClick(entry)}
              title={entry.filePath ? `${entry.filePath}:${entry.line || ''}` : undefined}
            >
              <span className="pp-row-sev">{SEVERITY_ICON[entry.severity]}</span>
              <span className="pp-row-msg">{entry.message}</span>
              {entry.filePath && (
                <span className="pp-row-file">
                  {entry.filePath.split(/[/\\]/).pop()}
                </span>
              )}
              <span className="pp-row-line">
                {entry.line > 0 ? `${entry.line}` : ''}
                {entry.column > 0 ? `:${entry.column}` : ''}
              </span>
              {entry.source && <span className="pp-row-source">{entry.source}</span>}
            </button>
          ))
        )}
      </div>

      <style>{ppStyles}</style>
    </div>
  );
};

const ppStyles = `
  .pp-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    font-family: var(--font-sans);
    background: var(--bg-primary);
  }

  .pp-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px;
    gap: 8px;
    border-bottom: 1px solid var(--border-secondary);
    background: var(--bg-secondary);
    flex-shrink: 0;
  }
  .pp-filters {
    display: flex;
    gap: 2px;
  }
  .pp-filter-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 8px;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--text-tertiary);
    font-size: 11px;
    font-weight: 500;
    font-family: var(--font-sans);
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }
  .pp-filter-btn:hover {
    background: var(--bg-hover);
    color: var(--text-secondary);
  }
  .pp-filter-active {
    background: var(--bg-press) !important;
    color: var(--text-primary) !important;
  }
  .pp-filter-error.pp-filter-active { color: var(--danger) !important; }
  .pp-filter-warning.pp-filter-active { color: var(--warning) !important; }
  .pp-filter-info.pp-filter-active { color: var(--info) !important; }

  .pp-count {
    font-weight: 700;
    font-size: 10px;
    min-width: 16px;
    height: 16px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 100px;
    background: var(--bg-hover);
    padding: 0 4px;
  }

  .pp-header-right {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .pp-search-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }
  .pp-search-icon {
    position: absolute;
    left: 7px;
    color: var(--text-quaternary);
    pointer-events: none;
  }
  .pp-search {
    width: 150px;
    padding: 4px 8px 4px 24px;
    background: var(--input-bg);
    border: 1px solid var(--input-border);
    border-radius: 6px;
    color: var(--text-primary);
    font-size: 11px;
    font-family: var(--font-sans);
    transition:
      border-color var(--dur-fast) var(--ease-out),
      box-shadow var(--dur-fast) var(--ease-out);
  }
  .pp-search:focus {
    border-color: var(--input-focus-border);
    box-shadow: 0 0 0 2px rgba(var(--accent-primary-rgb), 0.16);
  }

  .pp-clear-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--text-tertiary);
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out);
  }
  .pp-clear-btn:hover {
    background: var(--danger-subtle);
    color: var(--danger);
  }

  .pp-col-headers {
    display: flex;
    padding: 0 10px;
    border-bottom: 1px solid var(--border-secondary);
    flex-shrink: 0;
  }
  .pp-col {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 5px 4px;
    border: none;
    background: none;
    color: var(--text-quaternary);
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    font-family: var(--font-sans);
    cursor: pointer;
    transition: color var(--dur-fast) var(--ease-out);
  }
  .pp-col:hover { color: var(--text-secondary); }
  .pp-col-sev { width: 50px; }
  .pp-col-msg { flex: 1; }
  .pp-col-file { width: 120px; }
  .pp-col-line { width: 60px; }

  .pp-list {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .pp-row {
    display: flex;
    align-items: center;
    width: 100%;
    padding: 5px 10px;
    gap: 6px;
    border: none;
    background: none;
    text-align: left;
    font-family: var(--font-sans);
    cursor: pointer;
    transition: background-color var(--dur-fast) var(--ease-out);
  }
  .pp-row-even {
    background: var(--bg-secondary);
  }
  .pp-row:hover {
    background: var(--bg-hover);
  }

  .pp-row-sev {
    display: flex;
    align-items: center;
    width: 20px;
    flex-shrink: 0;
  }

  .pp-icon { transition: filter var(--dur-fast) var(--ease-out); }
  .pp-icon-error { color: var(--danger); filter: drop-shadow(0 0 4px rgba(var(--alert-rgb), 0.3)); }
  .pp-icon-warning { color: var(--warning); filter: drop-shadow(0 0 4px rgba(var(--warn-rgb), 0.3)); }
  .pp-icon-info { color: var(--info); filter: drop-shadow(0 0 4px rgba(var(--info-rgb), 0.2)); }

  .pp-row-msg {
    flex: 1;
    font-size: 12px;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pp-row-file {
    font-size: 11px;
    color: var(--text-tertiary);
    font-family: var(--font-mono);
    width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .pp-row-line {
    font-size: 11px;
    color: var(--text-quaternary);
    font-family: var(--font-mono);
    width: 50px;
    flex-shrink: 0;
  }
  .pp-row-source {
    font-size: 10px;
    color: var(--text-quaternary);
    background: var(--bg-hover);
    padding: 1px 5px;
    border-radius: 4px;
    flex-shrink: 0;
  }

  .pp-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    gap: 6px;
    padding: 32px;
    opacity: 0.6;
  }
  .pp-empty-icon {
    color: var(--text-quaternary);
    margin-bottom: 4px;
  }
  .pp-empty-text {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-secondary);
  }
  .pp-empty-hint {
    font-size: 11px;
    color: var(--text-tertiary);
  }
`;
