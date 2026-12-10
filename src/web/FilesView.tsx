import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, File, FilePlus, Folder, FolderPlus, Pencil, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { FileEntry } from '../shared/types';
import { byteSize, joinPath, leaf, nameProblem, parentOf, sortedEntries } from './model';
import { reason } from './link';
import { webCall } from './store';
import { Confirm } from './Confirm';

// The files of an agent's project (Contract 1): a tree read a folder at a time, and a plain text editor that saves
// only over the version it opened, so a change made there meanwhile is never overwritten unseen.

interface OpenFile { path: string; size: number; modifiedAt: number | string | null; text?: string; binary?: boolean; tooLarge?: boolean }
const WRITE_MOST = 2 * 1024 * 1024;
type Naming = { kind: 'file' | 'folder'; dir: string } | { kind: 'rename'; path: string } | null;

export const FilesView: React.FC<{ folder: string; computer: string }> = ({ folder, computer }) => {
  const [dirs, setDirs] = useState<Map<string, FileEntry[]>>(new Map());
  /** Folders with more entries than files.list sends, and how many they hold. */
  const [cut, setCut] = useState<Map<string, number>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['']));
  const [problem, setProblem] = useState('');
  const [selected, setSelected] = useState<string>('');
  const [file, setFile] = useState<OpenFile | null>(null);
  const [opening, setOpening] = useState('');
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveProblem, setSaveProblem] = useState('');
  const [saved, setSaved] = useState('');
  const [naming, setNaming] = useState<Naming>(null);
  const [deleting, setDeleting] = useState<FileEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = !!file && file.text !== undefined && text !== file.text;

  const readDir = useCallback(async (path: string) => {
    try {
      const answer = await webCall<{ path: string; entries: FileEntry[]; truncated?: boolean; total?: number }>('files.list', { folder, path });
      setDirs((now) => new Map(now).set(path, sortedEntries(answer?.entries ?? [])));
      setCut((now) => {
        const next = new Map(now);
        if (answer?.truncated) next.set(path, answer.total ?? 0); else next.delete(path);
        return next;
      });
      setProblem('');
    } catch (failure) {
      setProblem(reason(failure));
    }
  }, [folder]);
  useEffect(() => { setDirs(new Map()); setExpanded(new Set([''])); setFile(null); void readDir(''); }, [readDir]);
  const readAgain = () => { [...expanded].forEach((path) => { void readDir(path); }); };

  const toggle = (entry: FileEntry) => {
    setSelected(entry.path);
    setExpanded((now) => {
      const next = new Set(now);
      if (next.has(entry.path)) next.delete(entry.path);
      else { next.add(entry.path); void readDir(entry.path); }
      return next;
    });
  };

  const open = async (path: string) => {
    setSelected(path); setOpening(path); setSaveProblem(''); setSaved('');
    try {
      const answer = await webCall<OpenFile>('files.read', { folder, path });
      setFile({ ...answer, path });
      setText(answer?.text ?? '');
    } catch (failure) {
      setFile(null);
      setProblem(reason(failure));
    } finally {
      setOpening('');
    }
  };

  const save = async () => {
    if (!file || saving) return;
    setSaved('');
    if (new TextEncoder().encode(text).length > WRITE_MOST) { setSaveProblem('This text is over 2 MiB, more than can be saved from here.'); return; }
    setSaving(true); setSaveProblem('');
    try {
      const answer = await webCall<{ ok: true; modifiedAt: number | string }>('files.write', { folder, path: file.path, text, ...(file.modifiedAt != null ? { modifiedAt: file.modifiedAt } : {}) });
      setFile({ ...file, text, modifiedAt: answer?.modifiedAt ?? file.modifiedAt, size: new TextEncoder().encode(text).length });
      setSaved('The file is saved.');
    } catch (failure) {
      setSaveProblem(reason(failure));
    } finally {
      setSaving(false);
    }
  };

  /** New file, new folder or a new name: each is checked here first, then the other side has the last word. */
  const name = async (value: string): Promise<string> => {
    const problemNow = nameProblem(value);
    if (problemNow || !naming) return problemNow;
    setBusy(true);
    try {
      if (naming.kind === 'rename') {
        const to = joinPath(parentOf(naming.path), value.trim());
        await webCall('files.rename', { folder, path: naming.path, to });
        if (file?.path === naming.path) setFile({ ...file, path: to });
        if (selected === naming.path) setSelected(to);
        await readDir(parentOf(naming.path));
      } else {
        const path = joinPath(naming.dir, value.trim());
        await webCall('files.create', { folder, path, ...(naming.kind === 'folder' ? { directory: true } : {}) });
        setExpanded((now) => new Set(now).add(naming.dir));
        await readDir(naming.dir);
        if (naming.kind === 'file') void open(path);
      }
      setNaming(null);
      return '';
    } catch (failure) {
      return reason(failure);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: FileEntry) => {
    setBusy(true);
    try {
      await webCall('files.delete', { folder, path: entry.path });
      setDeleting(null);
      if (file && (file.path === entry.path || file.path.startsWith(`${entry.path}/`))) setFile(null);
      await readDir(parentOf(entry.path));
    } catch (failure) {
      setDeleting(null);
      setProblem(reason(failure));
    } finally {
      setBusy(false);
    }
  };

  const selectedEntry = findEntry(dirs, selected);
  const here = selectedEntry ? (selectedEntry.isDirectory ? selectedEntry.path : parentOf(selectedEntry.path)) : '';

  return (
    <div className={`web-files${file ? ' has-file' : ''}`}>
      <div className="web-files-tree">
        <div className="web-toolbar">
          <span className="web-strong" title={folder}>{leaf(folder)}</span>
          <span className="web-grow" />
          <button type="button" className="web-icon" aria-label="New file" title={here ? `New file in ${here}` : 'New file'} onClick={() => setNaming({ kind: 'file', dir: here })}><FilePlus size={14} aria-hidden="true" /></button>
          <button type="button" className="web-icon" aria-label="New folder" title={here ? `New folder in ${here}` : 'New folder'} onClick={() => setNaming({ kind: 'folder', dir: here })}><FolderPlus size={14} aria-hidden="true" /></button>
          <button type="button" className="web-icon" aria-label="Read the files again" title="Read the files again" onClick={readAgain}><RefreshCw size={13} aria-hidden="true" /></button>
        </div>
        {problem && <p className="web-problem" role="alert">{problem}</p>}
        {naming && <NameForm key={naming.kind === 'rename' ? naming.path : `${naming.kind}:${naming.dir}`} naming={naming} busy={busy} onName={name} onCancel={() => setNaming(null)} />}
        {!dirs.has('') && !problem && <p className="web-quiet web-pad">Reading the files…</p>}
        <ul className="web-tree" role="tree" aria-label="Files">
          <Branch dir="" depth={0} dirs={dirs} cut={cut} expanded={expanded} selected={selected} opening={opening}
            onToggle={toggle} onOpen={(entry) => void open(entry.path)}
            onRename={(entry) => { setSelected(entry.path); setNaming({ kind: 'rename', path: entry.path }); }}
            onDelete={(entry) => { setSelected(entry.path); setDeleting(entry); }} />
        </ul>
      </div>

      <div className="web-files-editor">
        {!file && <p className="web-quiet web-pad">{opening ? 'Opening…' : 'Open a file to read or change it.'}</p>}
        {file && (
          <>
            <div className="web-toolbar">
              <button type="button" className="web-icon web-files-back" aria-label="Back to the files" onClick={() => setFile(null)}><ArrowLeft size={14} aria-hidden="true" /></button>
              <span className="web-strong web-files-path" title={file.path}>{file.path}</span>
              {dirty && <span className="web-quiet">Not saved</span>}
              <span className="web-grow" />
              {file.text !== undefined && (
                <button type="button" className="web-button is-primary" disabled={!dirty || saving} onClick={() => void save()}><Save size={13} aria-hidden="true" />{saving ? 'Saving…' : 'Save'}</button>
              )}
            </div>
            {saveProblem && (
              <div className="web-problem" role="alert">
                <span>{saveProblem}</span>
                <button type="button" className="web-link" onClick={() => void open(file.path)}>Open the version there now</button>
              </div>
            )}
            {saved && !dirty && <p className="web-note" role="status">{saved}</p>}
            {file.binary && <p className="web-quiet web-pad">{`This file is not text, so it cannot be shown here (${byteSize(file.size)}).`}</p>}
            {file.tooLarge && <p className="web-quiet web-pad">{`This file is too large to open here (${byteSize(file.size)}).`}</p>}
            {file.text !== undefined && (
              <textarea className="web-editor" value={text} onChange={(event) => { setText(event.target.value); setSaved(''); }}
                onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); } }}
                spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off" aria-label={`Text of ${file.path}`} />
            )}
          </>
        )}
      </div>

      {deleting && (
        <Confirm title={deleting.isDirectory ? 'Delete this folder?' : 'Delete this file?'} busy={busy}
          body={deleting.isDirectory
            ? `${deleting.path} and everything in it go to the Recycle Bin on ${computer || 'that computer'}.`
            : `${deleting.path} goes to the Recycle Bin on ${computer || 'that computer'}.`}
          confirmLabel="Delete" onCancel={() => setDeleting(null)} onConfirm={() => void remove(deleting)} />
      )}
    </div>
  );
};

function findEntry(dirs: Map<string, FileEntry[]>, path: string): FileEntry | null {
  if (!path) return null;
  return dirs.get(parentOf(path))?.find((entry) => entry.path === path) ?? null;
}

const Branch: React.FC<{
  dir: string; depth: number; dirs: Map<string, FileEntry[]>; cut: Map<string, number>; expanded: Set<string>; selected: string; opening: string;
  onToggle: (entry: FileEntry) => void; onOpen: (entry: FileEntry) => void; onRename: (entry: FileEntry) => void; onDelete: (entry: FileEntry) => void;
}> = (props) => {
  const { dir, depth, dirs, cut, expanded, selected, opening } = props;
  const entries = dirs.get(dir);
  if (!entries) return depth > 0 ? <li className="web-quiet web-tree-note" style={{ paddingLeft: 10 + depth * 14 }}>Reading…</li> : null;
  if (!entries.length) return <li className="web-quiet web-tree-note" style={{ paddingLeft: 10 + depth * 14 }}>Empty</li>;
  return (
    <>
      {entries.map((entry) => {
        const open = entry.isDirectory && expanded.has(entry.path);
        return (
          <li key={entry.path} role="treeitem" aria-expanded={entry.isDirectory ? open : undefined} aria-selected={selected === entry.path}>
            <div className={`web-tree-row${selected === entry.path ? ' is-on' : ''}${entry.isIgnored || entry.isHidden ? ' is-dim' : ''}`} style={{ paddingLeft: 6 + depth * 14 }}>
              <button type="button" className="web-tree-name" onClick={() => (entry.isDirectory ? props.onToggle(entry) : props.onOpen(entry))} title={entry.path}>
                {entry.isDirectory
                  ? <>{open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}<Folder size={13} aria-hidden="true" /></>
                  : <><span className="web-tree-gap" /><File size={13} aria-hidden="true" /></>}
                <span>{entry.name}</span>
                {opening === entry.path && <span className="web-quiet">Opening…</span>}
              </button>
              <button type="button" className="web-icon web-tree-act" aria-label={`Rename ${entry.name}`} title="Rename" onClick={() => props.onRename(entry)}><Pencil size={12} aria-hidden="true" /></button>
              <button type="button" className="web-icon web-tree-act" aria-label={`Delete ${entry.name}`} title="Delete" onClick={() => props.onDelete(entry)}><Trash2 size={12} aria-hidden="true" /></button>
            </div>
            {open && <ul role="group"><Branch {...props} dir={entry.path} depth={depth + 1} /></ul>}
          </li>
        );
      })}
      {cut.has(dir) && (
        <li className="web-quiet web-tree-note" role="note" style={{ paddingLeft: 10 + depth * 14 }}>
          {`Only the first ${entries.length} of ${cut.get(dir)} entries are shown.`}
        </li>
      )}
    </>
  );
};

const NameForm: React.FC<{ naming: NonNullable<Naming>; busy: boolean; onName: (value: string) => Promise<string>; onCancel: () => void }> = ({ naming, busy, onName, onCancel }) => {
  const [value, setValue] = useState(naming.kind === 'rename' ? leaf(naming.path) : '');
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const title = naming.kind === 'rename' ? `New name for ${leaf(naming.path)}`
    : naming.kind === 'file' ? (naming.dir ? `New file in ${naming.dir}` : 'New file')
      : (naming.dir ? `New folder in ${naming.dir}` : 'New folder');
  return (
    <form className="web-name" aria-label={title} onSubmit={(event) => { event.preventDefault(); void onName(value).then(setProblem); }}>
      <label className="web-quiet" htmlFor="web-name-input">{title}</label>
      <div className="web-row">
        <input id="web-name-input" ref={input} className="web-input" value={value} onChange={(event) => { setValue(event.target.value); setProblem(''); }}
          onKeyDown={(event) => { if (event.key === 'Escape') onCancel(); }} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
        <button type="submit" className="web-button is-primary" disabled={busy}>{naming.kind === 'rename' ? 'Rename' : 'Create'}</button>
        <button type="button" className="web-button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
      {problem && <p className="web-problem" role="alert">{problem}</p>}
    </form>
  );
};
