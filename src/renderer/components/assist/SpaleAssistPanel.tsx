import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp, Check, X, Play, Square, FileCode, ChevronDown, ChevronRight, Trash2,
} from 'lucide-react';
import { useAssistStore, type AssistEdit } from '../../stores/assist-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useRunnerStore } from '../../stores/runner-store';
import { getViewerType } from '../files/ViewerRegistry';
import { SpaleAppIcon } from '../common/SpaleLogo';
import { renderReply } from './reply-markdown';
import { useSettingsStore } from '../../stores/settings-store';
import { DEFAULT_SETTINGS } from '../../../shared/constants';


interface DiffLine { kind: 'same' | 'add' | 'remove'; text: string }

function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');

  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head
    && tail < b.length - head
    && a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) tail++;

  const removed = a.slice(head, a.length - tail);
  const added = b.slice(head, b.length - tail);

  const out: DiffLine[] = [];
  for (const line of a.slice(Math.max(0, head - 2), head)) out.push({ kind: 'same', text: line });
  for (const line of removed) out.push({ kind: 'remove', text: line });
  for (const line of added) out.push({ kind: 'add', text: line });
  for (const line of a.slice(a.length - tail, a.length - tail + 2)) out.push({ kind: 'same', text: line });
  return out;
}

const MAX_DIFF_LINES = 40;


const EditCard: React.FC<{
  edit: AssistEdit;
  onDisk: boolean;
  onApply: () => void;
  onDiscard: () => void;
}> = ({ edit, onDisk, onApply, onDiscard }) => {
  const name = edit.path.split(/[/\\]/).pop() || edit.path;
  const lines = useMemo(() => lineDiff(edit.before, edit.next), [edit.before, edit.next]);
  const shown = lines.slice(0, MAX_DIFF_LINES);
  const hidden = lines.length - shown.length;

  const added = lines.filter((l) => l.kind === 'add').length;
  const removed = lines.filter((l) => l.kind === 'remove').length;

  const [expanded, setExpanded] = useState(!edit.applied);
  useEffect(() => { setExpanded(!edit.applied); }, [edit.applied]);

  return (
    <div className={`sa-edit${edit.applied ? ' sa-edit--applied' : ''}`}>
      <button
        className="sa-edit-head"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        title={expanded ? 'Hide the change' : 'Show the change'}
      >
        {expanded
          ? <ChevronDown size={12} className="sa-edit-fold" />
          : <ChevronRight size={12} className="sa-edit-fold" />}
        <FileCode size={12} className="sa-edit-icon" />
        <span className="sa-edit-name" title={edit.path}>{name}</span>
        {edit.applied && <Check size={11} className="sa-edit-tick" />}
        <span className="sa-edit-stat" title={`${added} added, ${removed} removed`}>
          {added > 0 && <span className="sa-stat-add">+{added}</span>}
          {removed > 0 && <span className="sa-stat-remove">−{removed}</span>}
        </span>
      </button>

      {expanded && (
        <pre className="sa-diff">
          {shown.map((line, i) => (
            <div key={i} className={`sa-diff-line sa-diff-${line.kind}`}>
              <span className="sa-diff-mark">
                {line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '}
              </span>
              {line.text || ' '}
            </div>
          ))}
          {hidden > 0 && (
            <div className="sa-diff-line sa-diff-same sa-diff-more">
              … {hidden} more line{hidden === 1 ? '' : 's'}
            </div>
          )}
        </pre>
      )}

      <div className="sa-edit-foot">
        {edit.applied ? (
          <span className="sa-edit-done">
            <Check size={11} /> {onDisk ? 'In the file' : 'In the editor — not saved yet'}
          </span>
        ) : (
          <>
            <button className="sa-btn sa-btn--ghost" onClick={onDiscard}>Discard</button>
            <button className="sa-btn sa-btn--primary" onClick={onApply}>Apply</button>
          </>
        )}
      </div>
    </div>
  );
};


export const SpaleAssistPanel: React.FC = () => {
  const {
    messages, busy, mode, setMode, send, clear,
    applyEdit, applyAll, discardEdit, runPath, stopRun,
  } = useAssistStore();
  const openFiles = useFileExplorerStore((s) => s.openFiles);
  const activeFilePath = useFileExplorerStore((s) => s.activeFilePath);
  const isRunning = useRunnerStore(
    (s) => s.tasks.some((t) => t.id === s.activeTaskId && t.status === 'running'),
  );

  const [draft, setDraft] = useState('');
  const [showFiles, setShowFiles] = useState(false);
  const threadRef = useRef<HTMLDivElement>(null);

  const fontSize = useSettingsStore(
    (s) => s.settings.codeAssist?.assistFontSize ?? DEFAULT_SETTINGS.codeAssist!.assistFontSize ?? 13,
  );
  const avatarSize = Math.round(fontSize * 2);
  const markSize = Math.round(fontSize * 4.9);

  const codeFiles = useMemo(
    () => openFiles.filter((f) => {
      const kind = getViewerType(`.${f.extension}`);
      return kind === 'code' || kind === 'markdown' || kind === 'csv' || kind === 'html-preview';
    }),
    [openFiles],
  );

  const openers = useMemo(() => {
    const name = (activeFilePath || codeFiles[0]?.path || '').split(/[/\\]/).pop();
    return name
      ? [`Explain ${name}`, `Find what is wrong with ${name}`, `Add comments to ${name}`]
      : ['Explain this code', 'Find what is wrong with it', 'Add comments'];
  }, [activeFilePath, codeFiles]);

  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const submit = useCallback(() => {
    const text = draft;
    setDraft('');
    void send(text);
  }, [draft, send]);

  return (
    <div className="sa" style={{ ["--sa-font" as any]: `${fontSize}px` } as React.CSSProperties}>
      <div className="sa-thread" ref={threadRef}>
        {messages.length === 0 && (
          <div className="sa-empty">
            <SpaleAppIcon size={markSize} className="sa-empty-mark" />
            <h2 className="sa-empty-name">SpaleAssist</h2>
            <p className="sa-empty-line">Ask about your code, or say what to change.</p>

            <div className="sa-openers">
              {openers.map((o) => (
                <button key={o} className="sa-opener" onClick={() => void send(o)}>
                  {o}
                </button>
              ))}
            </div>

            <p className="sa-empty-note">Nothing is written until you apply it.</p>
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`sa-msg sa-msg--${m.role}`}>
            {m.role === 'user' ? (
              <div className="sa-said">{m.content}</div>
            ) : (
              <>
                <SpaleAppIcon size={avatarSize} className="sa-avatar" />
                <div className="sa-body">
                  {m.error ? (
                    <div className="sa-error">{m.error}</div>
                  ) : (
                    <>
                {m.content && <div className="sa-reply">{renderReply(m.content)}</div>}

                {!!m.edits?.length && (
                  <>
                    {m.edits.length > 1 && m.edits.some((e) => !e.applied) && (
                      <button className="sa-applyall" onClick={() => applyAll(m.id)}>
                        Apply all {m.edits.length} files
                      </button>
                    )}
                    {m.edits.map((edit) => (
                      <EditCard
                        key={edit.path}
                        edit={edit}
                        onDisk={!openFiles.find((f) => f.path === edit.path)?.isDirty}
                        onApply={() => applyEdit(m.id, edit.path)}
                        onDiscard={() => discardEdit(m.id, edit.path)}
                      />
                    ))}
                  </>
                )}

                {m.failed?.map((f) => (
                  <div key={f.path} className="sa-failed">
                    Could not prepare a change to <b>{f.path.split(/[/\\]/).pop()}</b> — {f.reason}.
                  </div>
                ))}

                {!!m.actions?.length && (
                  <div className="sa-actions">
                    {m.actions.map((a, i) => a.kind === 'run' ? (
                      <button
                        key={i}
                        className="sa-btn sa-btn--run"
                        onClick={() => void runPath(a.path)}
                      >
                        <Play size={11} />
                        Run {a.path.split(/[/\\]/).pop()}
                      </button>
                    ) : (
                      <button key={i} className="sa-btn sa-btn--stop" onClick={stopRun}>
                        <Square size={11} />
                        Stop
                      </button>
                    ))}
                  </div>
                )}
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        ))}

        {busy && (
          <div className="sa-msg sa-msg--assistant">
            <SpaleAppIcon size={avatarSize} className="sa-avatar" />
            <div className="sa-body">
              <div className="sa-thinking">Thinking…</div>
            </div>
          </div>
        )}
      </div>

      <div className="sa-context">
        <button className="sa-context-head" onClick={() => setShowFiles((v) => !v)}>
          {showFiles ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          Reading {codeFiles.length} file{codeFiles.length === 1 ? '' : 's'}
        </button>
        {showFiles && (
          <div className="sa-context-list">
            {codeFiles.map((f) => (
              <div
                key={f.path}
                className={`sa-context-file${f.path === activeFilePath ? ' sa-context-file--active' : ''}`}
                title={f.path}
              >
                <span className="sa-context-name">{f.name}</span>
                {f.isDirty && <span className="sa-context-dirty">unsaved</span>}
              </div>
            ))}
          </div>
        )}
        {messages.length > 0 && (
          <button className="sa-clear" onClick={clear} title="Start over">
            <Trash2 size={11} />
          </button>
        )}
      </div>

      <div className="sa-composer">
        <textarea
          className="sa-input"
          value={draft}
          rows={2}
          placeholder={mode === 'edit' ? 'Ask, or say what to change' : 'Ask about this code'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
          }}
        />
        <div className="sa-composer-foot">
          <div className="sa-modes">
            {(['ask', 'edit'] as const).map((m) => (
              <button
                key={m}
                className={`sa-mode${mode === m ? ' sa-mode--on' : ''}`}
                onClick={() => setMode(m)}
                title={m === 'ask' ? 'Answers only — nothing is changed' : 'May propose changes to your files'}
              >
                {m === 'ask' ? 'Ask' : 'Edit'}
              </button>
            ))}
          </div>

          {isRunning && (
            <button className="sa-btn sa-btn--stop sa-stop-inline" onClick={stopRun}>
              <Square size={11} /> Stop
            </button>
          )}

          <button
            className="sa-send"
            onClick={submit}
            disabled={busy || !draft.trim()}
            title="Send (Enter)"
            aria-label="Send"
          >
            <ArrowUp size={14} />
          </button>
        </div>
      </div>
    </div>
  );
};
