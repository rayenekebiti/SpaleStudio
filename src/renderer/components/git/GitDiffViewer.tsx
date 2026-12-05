import React, { useRef, useEffect } from 'react';
import { Plus, Minus, File, Undo2, ChevronRight } from 'lucide-react';
import { useGitStore } from '../../stores/git-store';


interface GitDiffLine {
  type: 'add' | 'remove' | 'context';
  content: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

interface GitDiffHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: GitDiffLine[];
}

interface GitFileDiff {
  path: string;
  hunks: GitDiffHunk[];
  additions: number;
  deletions: number;
}


const DiffHunk: React.FC<{ hunk: GitDiffHunk }> = ({ hunk }) => (
  <div className="gdv-hunk">
    <div className="gdv-hunk-header">
      @@ -{hunk.oldStart},{hunk.oldCount} +{hunk.newStart},{hunk.newCount} @@
    </div>
    {hunk.lines.map((line, i) => {
      const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
      const lineClass =
        line.type === 'add'
          ? 'gdv-line--add'
          : line.type === 'remove'
            ? 'gdv-line--remove'
            : 'gdv-line--context';

      return (
        <div key={i} className={`gdv-line ${lineClass}`}>
          <span className="gdv-line-num gdv-line-num--old">
            {line.oldLineNumber ?? ''}
          </span>
          <span className="gdv-line-num gdv-line-num--new">
            {line.newLineNumber ?? ''}
          </span>
          <span className="gdv-line-prefix">{prefix}</span>
          <span className="gdv-line-content">{line.content}</span>
        </div>
      );
    })}
  </div>
);


export const GitDiffViewer: React.FC = () => {
  const { selectedDiff, selectedFilePath, stageFiles, discardFiles } = useGitStore();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [selectedFilePath]);

  if (!selectedDiff || !selectedFilePath) {
    return (
      <div className="gdv-container">
        <div className="empty gdv-empty">
          <div className="empty-icon">
            <File size={22} strokeWidth={1.4} />
          </div>
          <span className="empty-title">Pick a file to inspect</span>
          <span className="empty-desc">
            Select a changed file in the source control list and its diff opens here.
          </span>
        </div>
      </div>
    );
  }

  const diff: GitFileDiff = selectedDiff;
  const fileName = diff.path.split(/[/\\]/).pop() || diff.path;

  const handleStage = () => stageFiles([diff.path]);
  const handleDiscard = () => {
    if (confirm(`Discard all changes to "${fileName}"?`)) {
      discardFiles([diff.path]);
    }
  };

  return (
    <div className="gdv-container">
      <div className="gdv-header">
        <div className="gdv-header-path">
          <File size={14} />
          <span className="gdv-path-segments">
            {diff.path.split(/[/\\]/).map((segment, i, arr) => (
              <React.Fragment key={i}>
                {i > 0 && <ChevronRight size={11} className="gdv-path-sep" />}
                <span className={i === arr.length - 1 ? 'gdv-path-file' : 'gdv-path-dir'}>
                  {segment}
                </span>
              </React.Fragment>
            ))}
          </span>
        </div>

        <div className="gdv-header-meta">
          {diff.additions > 0 && (
            <span className="gdv-badge gdv-badge--add">+{diff.additions}</span>
          )}
          {diff.deletions > 0 && (
            <span className="gdv-badge gdv-badge--remove">-{diff.deletions}</span>
          )}
          <button className="btn-icon gdv-action-btn" onClick={handleStage} title="Stage file">
            <Plus size={14} />
          </button>
          <button className="btn-icon gdv-action-btn" onClick={handleDiscard} title="Discard changes">
            <Undo2 size={14} />
          </button>
        </div>
      </div>

      <div className="gdv-body" ref={scrollRef}>
        {diff.hunks.length === 0 ? (
          <div className="gdv-no-changes">
            No content changes (binary or empty diff)
          </div>
        ) : (
          diff.hunks.map((hunk, i) => <DiffHunk key={i} hunk={hunk} />)
        )}
      </div>
    </div>
  );
};


const style = document.createElement('style');
style.textContent = `


.gdv-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  background: var(--bg-primary);
}


.gdv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border-secondary);
  flex-shrink: 0;
  gap: var(--space-3);
  min-height: 40px;
}

.gdv-header-path {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  flex: 1;
  color: var(--text-secondary);
}

.gdv-path-segments {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
}

.gdv-path-sep {
  color: var(--text-quaternary);
  flex-shrink: 0;
}

.gdv-path-dir {
  color: var(--text-tertiary);
}

.gdv-path-file {
  color: var(--text-primary);
  font-weight: var(--weight-semibold);
}

.gdv-header-meta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}

.gdv-badge {
  font-size: var(--text-xs);
  font-weight: var(--weight-bold);
  padding: 1px 8px;
  border-radius: var(--radius-full);
  font-family: var(--font-mono);
}

.gdv-badge--add {
  color: var(--success);
  background: var(--success-subtle);
}

.gdv-badge--remove {
  color: var(--danger);
  background: var(--danger-subtle);
}

.gdv-action-btn {
  width: 28px;
  height: 28px;
}


.gdv-body {
  flex: 1;
  overflow-y: auto;
  overflow-x: auto;
}


.gdv-hunk {
  border-bottom: 1px solid var(--border-secondary);
}

.gdv-hunk-header {
  padding: var(--space-1) var(--space-3);
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  color: var(--text-accent);
  background: var(--bg-active);
  user-select: none;
  position: sticky;
  top: 0;
  z-index: var(--z-raised);
}


.gdv-line {
  display: flex;
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  line-height: 20px;
  min-height: 20px;
  white-space: pre;
}

.gdv-line--add {
  background: var(--success-subtle);
}

.gdv-line--add .gdv-line-prefix,
.gdv-line--add .gdv-line-content {
  color: var(--success);
}

.gdv-line--remove {
  background: var(--danger-subtle);
}

.gdv-line--remove .gdv-line-prefix,
.gdv-line--remove .gdv-line-content {
  color: var(--danger);
}

.gdv-line--context .gdv-line-content {
  color: var(--text-tertiary);
}

.gdv-line-num {
  width: 48px;
  min-width: 48px;
  text-align: right;
  padding-right: var(--space-2);
  color: var(--text-quaternary);
  user-select: none;
  border-right: 1px solid var(--border-secondary);
  font-variant-numeric: tabular-nums;
}

.gdv-line-num--new {
  margin-right: var(--space-1);
}

.gdv-line-prefix {
  width: 16px;
  min-width: 16px;
  text-align: center;
  user-select: none;
  color: var(--text-quaternary);
}

.gdv-line-content {
  flex: 1;
  padding-right: var(--space-4);
}


.gdv-empty {
  flex: 1;
}

.gdv-no-changes {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-6);
  color: var(--text-tertiary);
  font-size: var(--text-base);
}
`;
if (!document.getElementById('gdv-styles')) {
  style.id = 'gdv-styles';
  document.head.appendChild(style);
}
