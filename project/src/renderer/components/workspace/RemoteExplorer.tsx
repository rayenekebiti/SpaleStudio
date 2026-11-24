import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp, Check, Download, FilePlus2, FileText, Folder, FolderOpen, FolderPlus, FolderUp, Home, Monitor, Pencil, RefreshCw, Send, Trash2, X,
} from 'lucide-react';
import { create } from 'zustand';
import { useSshComputers } from '../../stores/ssh-computers-store';
import type { SshComputer } from '../../lib/ssh-computers';
import {
  bringFromComputer, deleteOnComputer, listRemoteFolder, newFolderOnComputer, openRemoteFile, remoteJoin, renameOnComputer,
  sendOnToComputer, sendToComputer, type RemoteEntry,
} from '../../lib/ssh-remote';
import { dragHasPaths, readDroppedPathsAsync } from '../../lib/dropped-paths';
import { pickFolder } from '../common/FolderPicker';
import { FilePickerDialog } from '../common/FilePickerDialog';
import './remote-explorer.css';


const reason = (failure: unknown) => String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '');

const SAVE_TO_KEY = 'spale.remote-files.save-to';
const readSaveTo = (): string => { try { return localStorage.getItem(SAVE_TO_KEY) ?? ''; } catch { return ''; } };
const writeSaveTo = (folder: string) => { try { localStorage.setItem(SAVE_TO_KEY, folder); } catch { } };

const COMPUTER_KEY = 'spale.remote-files.computer';

interface ExplorerState {
  computerId: string;
  paths: Record<string, string>;
  show: (computerId: string) => void;
  remember: (computerId: string, path: string) => void;
}
export const useRemoteExplorerStore = create<ExplorerState>((set) => ({
  computerId: (() => { try { return localStorage.getItem(COMPUTER_KEY) ?? ''; } catch { return ''; } })(),
  paths: {},
  show: (computerId) => { try { localStorage.setItem(COMPUTER_KEY, computerId); } catch { } set({ computerId }); },
  remember: (computerId, path) => set((state) => (state.paths[computerId] === path ? state : { paths: { ...state.paths, [computerId]: path } })),
}));

const sizeText = (size: number) => (size < 1024 ? `${size} B` : size < 1048576 ? `${Math.round(size / 1024)} KB` : size < 1073741824 ? `${(size / 1048576).toFixed(1)} MB` : `${(size / 1073741824).toFixed(2)} GB`);
const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;

export function pathParts(path: string): Array<{ label: string; path: string }> {
  const clean = path.replace(/\\/g, '/');
  const parts = clean.split('/').filter(Boolean);
  const out: Array<{ label: string; path: string }> = [];
  let walked = '';
  for (const part of parts) {
    walked += `/${part}`;
    out.push({ label: part, path: /^[A-Za-z]:$/.test(part) ? `${walked}/` : walked });
  }
  return out;
}

type Note = { tone: 'busy' | 'done' | 'bad'; text: string; reveal?: string };
type Asking = { kind: 'rename' | 'newFolder'; target?: RemoteEntry; value: string } | null;

export const RemoteExplorer: React.FC<{ computer: SshComputer; flush?: boolean }> = ({ computer, flush }) => {
  const computers = useSshComputers();
  const others = computers.filter((c) => c.id !== computer.id);
  const remembered = useRemoteExplorerStore((s) => s.paths[computer.id] ?? '');
  const [path, setPath] = useState('');
  const [entries, setEntries] = useState<RemoteEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [sendMenu, setSendMenu] = useState<string | null>(null);
  const [bringMenu, setBringMenu] = useState<string | null>(null);
  const [sendingOn, setSendingOn] = useState<{ entry: RemoteEntry; to: SshComputer; startIn: string } | null>(null);
  const [replace, setReplace] = useState<string[] | null>(null);
  const [dropping, setDropping] = useState(false);
  const [picking, setPicking] = useState(false);
  const [typing, setTyping] = useState<string | null>(null);
  const [saveTo, setSaveTo] = useState(readSaveTo);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const go = useCallback(async (to: string, quiet = false) => {
    setBusy(true);
    if (!quiet) setNote(null);
    try {
      const listed = await listRemoteFolder(computer, to);
      if (!alive.current) return;
      setPath(listed.path); setEntries(listed.entries);
      useRemoteExplorerStore.getState().remember(computer.id, listed.path);
    } catch (failure) {
      if (alive.current) setNote({ tone: 'bad', text: reason(failure) });
    } finally { if (alive.current) setBusy(false); }
  }, [computer]);
  useEffect(() => { setEntries(null); setPath(''); setAsking(null); setConfirm(null); setReplace(null); void go(remembered); }, [computer.id]);
  useEffect(() => {
    if (!confirm) return undefined;
    const timer = setTimeout(() => setConfirm(null), 4000);
    return () => clearTimeout(timer);
  }, [confirm]);

  const act = async (doing: string, work: () => Promise<Note | string>) => {
    if (busy) return;
    setBusy(true); setNote({ tone: 'busy', text: doing }); setConfirm(null); setSendMenu(null); setBringMenu(null);
    try {
      const done = await work();
      if (!alive.current) return;
      setNote(typeof done === 'string' ? { tone: 'done', text: done } : done);
    } catch (failure) {
      if (alive.current) setNote({ tone: 'bad', text: reason(failure) });
    } finally {
      if (alive.current) { setBusy(false); void go(path, true); }
    }
  };

  const parts = pathParts(path);
  const up = () => { if (parts.length > 1) void go(parts[parts.length - 2].path); else void go('/'); };
  const open = (entry: RemoteEntry) => {
    const target = remoteJoin(path, entry.name);
    if (entry.dir) { void go(target); return; }
    void act(`Opening ${entry.name}`, async () => { await openRemoteFile(computer, target); return `${entry.name} is open in the Editor. Saving it sends it back to ${computer.name}.`; });
  };

  const send = (paths: string[], sure = false) => {
    if (!paths.length || !path) return;
    const taken = paths.map(baseName).filter((name) => entries?.some((e) => e.name === name));
    if (taken.length && !sure) {
      setReplace(paths);
      setNote({ tone: 'bad', text: `${taken.length === 1 ? `${taken[0]} is` : `${taken.length} of them are`} already in this folder. Send again to replace ${taken.length === 1 ? 'it' : 'them'}.` });
      return;
    }
    setReplace(null);
    void act(`Sending ${paths.length === 1 ? baseName(paths[0]) : `${paths.length} things`} to ${computer.name}`, async () => {
      const sent = await sendToComputer(computer, paths, path);
      return `Sent ${sent === 1 ? baseName(paths[0]) : `${sent} things`} to ${computer.name}.`;
    });
  };
  const sendFolder = async () => {
    const folder = await pickFolder({ title: `A folder to send to ${computer.name}`, confirmLabel: 'Send this folder', key: 'remoteSendFolder' });
    if (folder) send([folder]);
  };

  const bringTo = (entry: RemoteEntry, folder: string) => {
    void act(`Bringing ${entry.name} here`, async () => {
      const local = await bringFromComputer(computer, remoteJoin(path, entry.name), entry.dir, folder);
      return { tone: 'done' as const, text: `${baseName(local)} is in ${baseName(folder)} on this computer.`, reveal: local };
    });
  };
  const bring = async (entry: RemoteEntry) => {
    if (saveTo) { setSendMenu(null); setBringMenu((open) => (open === entry.name ? null : entry.name)); return; }
    const folder = await pickFolder({ title: 'Where files from your other computers are saved', hint: 'Asked once. After that each file offers this folder, or another one.', confirmLabel: 'Save here', key: 'remoteSaveTo' }) ?? '';
    if (!folder) return;
    writeSaveTo(folder); setSaveTo(folder);
    bringTo(entry, folder);
  };
  const bringElsewhere = async (entry: RemoteEntry) => {
    const folder = await pickFolder({ title: `Where to put ${entry.name} on this computer`, confirmLabel: 'Put it here', startIn: saveTo || null, key: 'remoteBringTo' });
    if (folder) bringTo(entry, folder);
  };
  const changeSaveTo = async () => {
    const folder = await pickFolder({ title: 'Where files from your other computers are saved', confirmLabel: 'Save here', startIn: saveTo || null, key: 'remoteSaveTo' });
    if (folder) { writeSaveTo(folder); setSaveTo(folder); }
  };

  const remove = (entry: RemoteEntry) => {
    if (confirm !== entry.name) { setConfirm(entry.name); return; }
    void act(`Deleting ${entry.name} on ${computer.name}`, async () => {
      const gone = await deleteOnComputer(computer, remoteJoin(path, entry.name), entry.dir);
      return entry.dir && gone > 1 ? `Deleted ${entry.name} and the ${gone - 1} thing${gone === 2 ? '' : 's'} in it.` : `Deleted ${entry.name}.`;
    });
  };
  const chooseThere = (entry: RemoteEntry, to: SshComputer) => {
    setSendMenu(null);
    setSendingOn({ entry, to, startIn: useRemoteExplorerStore.getState().paths[to.id] ?? '' });
  };
  const sendOn = (entry: RemoteEntry, to: SshComputer, folder: string) => {
    void act(`Sending ${entry.name} from ${computer.name} to ${to.name}`, async () => {
      await sendOnToComputer(computer, remoteJoin(path, entry.name), entry.dir, to, folder);
      return `${entry.name} is on ${to.name}, in ${folder}.`;
    });
  };
  const answer = () => {
    if (!asking) return;
    const value = asking.value.trim();
    const target = asking.target;
    setAsking(null);
    if (!value || (target && value === target.name)) return;
    if (asking.kind === 'newFolder') void act(`Making ${value}`, async () => { await newFolderOnComputer(computer, path, value); return `Made the folder ${value}.`; });
    else if (target) void act(`Renaming ${target.name}`, async () => { await renameOnComputer(computer, remoteJoin(path, target.name), value); return `${target.name} is now ${value}.`; });
  };

  const onDrop = async (event: React.DragEvent) => {
    event.preventDefault(); setDropping(false);
    if (busy || !path) return;
    try { send(await readDroppedPathsAsync(event.dataTransfer)); }
    catch (failure) { setNote({ tone: 'bad', text: reason(failure) }); }
  };

  return (
    <div className={`rex${flush ? ' is-flush' : ''}${dropping ? ' is-dropping' : ''}`}
      onDragOver={(e) => { if (dragHasPaths(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (!dropping) setDropping(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
      onDrop={(e) => void onDrop(e)}>
      <div className="rex-bar">
        <button type="button" className="rex-icon" onClick={() => void go('')} disabled={busy} title={`The folder you sign in to on ${computer.name}`} aria-label="Home folder"><Home size={14} /></button>
        <button type="button" className="rex-icon" onClick={up} disabled={busy || parts.length === 0} title="Up one folder" aria-label="Up one folder"><ArrowUp size={14} /></button>
        {typing !== null ? (
          <form className="rex-path is-typing" onSubmit={(e) => { e.preventDefault(); const to = typing.trim(); setTyping(null); if (to) void go(to); }}>
            <input autoFocus value={typing} spellCheck={false} aria-label={`A folder on ${computer.name} to go to`} placeholder="A folder there, such as /home/me/project or C:/Users/me"
              onFocus={(e) => e.target.select()} onChange={(e) => setTyping(e.target.value)} onBlur={() => setTyping(null)}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setTyping(null); } }} />
          </form>
        ) : (
          <nav className="rex-path" aria-label={`Where you are on ${computer.name}`}>
            {parts.length === 0 && <span className="rex-crumb is-here">{entries ? '/' : '…'}</span>}
            {parts.map((part, i) => (
              <React.Fragment key={part.path}>
                {i > 0 && <i aria-hidden="true">/</i>}
                {i === parts.length - 1
                  ? <span className="rex-crumb is-here">{part.label}</span>
                  : <button type="button" className="rex-crumb" onClick={() => void go(part.path)} disabled={busy}>{part.label}</button>}
              </React.Fragment>
            ))}
            <button type="button" className="rex-type" onClick={() => setTyping(path)} disabled={busy} title="Type a folder to go to" aria-label="Type a folder to go to" />
          </nav>
        )}
        <button type="button" className="rex-icon" onClick={() => void go(path)} disabled={busy} title="Read again" aria-label="Read this folder again">
          <RefreshCw size={14} className={busy && !note ? 'is-spinning' : undefined} />
        </button>
      </div>

      <div className="rex-tools">
        <button type="button" className="rex-btn" disabled={busy || !path} onClick={() => setPicking(true)} title={`A file on this computer, sent into this folder on ${computer.name}`}><FilePlus2 size={13} />Send a file</button>
        <button type="button" className="rex-btn" disabled={busy || !path} onClick={() => void sendFolder()} title={`A folder on this computer, sent whole into this folder on ${computer.name}`}><FolderUp size={13} />Send a folder</button>
        <button type="button" className="rex-btn" disabled={busy || !path} onClick={() => setAsking({ kind: 'newFolder', value: '' })}><FolderPlus size={13} />New folder</button>
        {replace && <button type="button" className="rex-btn is-warn" disabled={busy} onClick={() => send(replace, true)}><Check size={13} />Send and replace</button>}
      </div>

      {asking?.kind === 'newFolder' && (
        <form className="rex-ask" onSubmit={(e) => { e.preventDefault(); answer(); }}>
          <FolderPlus size={14} aria-hidden="true" />
          <input autoFocus value={asking.value} placeholder="The new folder's name" spellCheck={false} aria-label="The new folder's name"
            onChange={(e) => setAsking({ ...asking, value: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setAsking(null); } }} />
          <button type="submit" className="rex-btn" disabled={!asking.value.trim()}>Make it</button>
          <button type="button" className="rex-icon" onClick={() => setAsking(null)} aria-label="Cancel"><X size={13} /></button>
        </form>
      )}

      <ul className="rex-list" aria-busy={busy}>
        {entries === null && !note && <li className="rex-empty">Reading {computer.name}…</li>}
        {entries?.length === 0 && <li className="rex-empty">This folder is empty. Drop files here to send them to {computer.name}.</li>}
        {entries?.map((entry) => {
          const renaming = asking?.kind === 'rename' && asking.target?.name === entry.name;
          const confirming = confirm === entry.name;
          return (
            <li key={entry.name} className={`rex-row${confirming ? ' is-confirm' : ''}`}>
              {renaming ? (
                <form className="rex-ask is-row" onSubmit={(e) => { e.preventDefault(); answer(); }}>
                  {entry.dir ? <Folder size={14} aria-hidden="true" /> : <FileText size={14} aria-hidden="true" />}
                  <input autoFocus value={asking.value} spellCheck={false} aria-label={`A new name for ${entry.name}`} onFocus={(e) => e.target.select()}
                    onChange={(e) => setAsking({ ...asking, value: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setAsking(null); } }} />
                  <button type="submit" className="rex-btn" disabled={!asking.value.trim()}>Rename</button>
                  <button type="button" className="rex-icon" onClick={() => setAsking(null)} aria-label="Cancel"><X size={13} /></button>
                </form>
              ) : (
                <>
                  <button type="button" className="rex-open" onClick={() => open(entry)} disabled={busy}
                    title={entry.dir ? `Open ${entry.name}` : `Open ${entry.name} in the Editor here; saving it sends it back to ${computer.name}`}>
                    <span className={`rex-glyph${entry.dir ? ' is-dir' : ''}`} aria-hidden="true">{entry.dir ? <Folder size={14} /> : <FileText size={14} />}</span>
                    <span className="rex-name">{entry.name}</span>
                    <span className="rex-meta">{entry.dir ? '' : sizeText(entry.size)}</span>
                    <span className="rex-meta is-when">{entry.modified}</span>
                  </button>
                  <span className="rex-acts">
                    {confirming ? (
                      <button type="button" className="rex-btn is-danger" disabled={busy} onClick={() => remove(entry)}>
                        <Trash2 size={13} />{entry.dir ? 'Delete it and everything in it' : 'Delete it'}
                      </button>
                    ) : (
                      <>
                        <button type="button" className={`rex-icon${bringMenu === entry.name ? ' is-on' : ''}`} disabled={busy} aria-expanded={saveTo ? bringMenu === entry.name : undefined}
                          onClick={() => void bring(entry)} title={`Bring ${entry.name} to this computer`} aria-label={`Bring ${entry.name} to this computer`}><Download size={14} /></button>
                        {others.length > 0 && (
                          <button type="button" className={`rex-icon${sendMenu === entry.name ? ' is-on' : ''}`} disabled={busy} aria-expanded={sendMenu === entry.name}
                            onClick={() => { setBringMenu(null); setSendMenu((v) => (v === entry.name ? null : entry.name)); }} title={`Send ${entry.name} to another of your computers`} aria-label={`Send ${entry.name} to another computer`}><Send size={14} /></button>
                        )}
                        <button type="button" className="rex-icon" disabled={busy} onClick={() => setAsking({ kind: 'rename', target: entry, value: entry.name })} title="Rename" aria-label={`Rename ${entry.name}`}><Pencil size={14} /></button>
                        <button type="button" className="rex-icon is-danger" disabled={busy} onClick={() => remove(entry)} title="Delete" aria-label={`Delete ${entry.name}`}><Trash2 size={14} /></button>
                      </>
                    )}
                  </span>
                </>
              )}
              {sendMenu === entry.name && !renaming && (
                <div className="rex-send" role="group" aria-label={`Send ${entry.name} to`}>
                  <span>Send to</span>
                  {others.map((to) => (
                    <button key={to.id} type="button" className="rex-btn" disabled={busy} onClick={() => chooseThere(entry, to)} title={`Choose the folder on ${to.name} it goes into`}><Monitor size={13} />{to.name}</button>
                  ))}
                </div>
              )}
              {bringMenu === entry.name && !renaming && (
                <div className="rex-send" role="group" aria-label={`Bring ${entry.name} to`}>
                  <span>Bring to</span>
                  <button type="button" className="rex-btn" disabled={busy} onClick={() => bringTo(entry, saveTo)} title={saveTo}><Folder size={13} />{baseName(saveTo)}</button>
                  <button type="button" className="rex-btn" disabled={busy} onClick={() => void bringElsewhere(entry)}><FolderOpen size={13} />Another folder</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {note && (
        <p className={`rex-note is-${note.tone}`} role={note.tone === 'bad' ? 'alert' : 'status'}>
          {note.tone === 'busy' && <RefreshCw size={13} className="is-spinning" aria-hidden="true" />}
          <span>{note.text}{note.tone === 'busy' ? '…' : ''}</span>
          {note.reveal && <button type="button" className="rex-link" onClick={() => window.spalestudio.fsReveal?.(note.reveal!)}><FolderOpen size={13} />Show it</button>}
        </p>
      )}
      <p className="rex-foot">
        <span>Drop files here to send them. A file you open is edited here and saved back there.</span>
        <button type="button" className="rex-link" onClick={() => void changeSaveTo()} title={saveTo || 'Asked the first time something is brought here'}>
          <Download size={12} />{saveTo ? `Brought files usually go to ${baseName(saveTo)}` : 'Choose where brought files go'}
        </button>
      </p>

      {picking && (
        <FilePickerDialog title={`A file to send to ${computer.name}`} hint={`It is copied into ${path || 'the open folder'} there.`} confirmLabel="Send this file"
          onPick={(file) => { setPicking(false); send([file]); }} onClose={() => setPicking(false)} />
      )}
      {sendingOn && (
        <FolderThere computer={sendingOn.to} startIn={sendingOn.startIn}
          title={`Where on ${sendingOn.to.name} to put ${sendingOn.entry.name}`} hint={`It is copied from ${computer.name} into the folder you choose.`} confirmLabel="Put it here"
          onPick={(folder) => { const { entry, to } = sendingOn; setSendingOn(null); sendOn(entry, to, folder); }} onClose={() => setSendingOn(null)} />
      )}
    </div>
  );
};

const FolderThere: React.FC<{
  computer: SshComputer; title: string; hint: string; startIn: string; confirmLabel: string;
  onPick: (folder: string) => void; onClose: () => void;
}> = ({ computer, title, hint, startIn, confirmLabel, onPick, onClose }) => {
  const [path, setPath] = useState('');
  const [folders, setFolders] = useState<RemoteEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);

  const go = useCallback(async (to: string): Promise<boolean> => {
    setBusy(true); setError('');
    try {
      const listed = await listRemoteFolder(computer, to);
      if (!alive.current) return false;
      setPath(listed.path); setFolders(listed.entries.filter((entry) => entry.dir));
      return true;
    } catch (failure) {
      if (alive.current) setError(reason(failure));
      return false;
    } finally { if (alive.current) setBusy(false); }
  }, [computer]);
  useEffect(() => {
    alive.current = true;
    void go(startIn).then((there) => { if (!there && startIn && alive.current) void go(''); });
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const parts = pathParts(path);
  const up = () => { if (parts.length > 1) void go(parts[parts.length - 2].path); else void go('/'); };
  return (
    <div className="fp-overlay" onClick={onClose}>
      <div className="fp-dialog rex-there" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header className="fp-header">
          <div className="fp-heading"><div className="fp-title">{title}</div><div className="fp-hint">{hint}</div></div>
          <button type="button" className="fp-icon-btn" onClick={onClose} aria-label="Close" title="Close"><X size={16} /></button>
        </header>
        <div className="rex is-flush rex-there-body">
          <div className="rex-bar">
            <button type="button" className="rex-icon" onClick={() => void go('')} disabled={busy} title={`The folder you sign in to on ${computer.name}`} aria-label="Home folder"><Home size={14} /></button>
            <button type="button" className="rex-icon" onClick={up} disabled={busy || parts.length === 0} title="Up one folder" aria-label="Up one folder"><ArrowUp size={14} /></button>
            <nav className="rex-path" aria-label={`Where you are on ${computer.name}`}>
              {parts.length === 0 && <span className="rex-crumb is-here">{folders ? '/' : '…'}</span>}
              {parts.map((part, i) => (
                <React.Fragment key={part.path}>
                  {i > 0 && <i aria-hidden="true">/</i>}
                  {i === parts.length - 1
                    ? <span className="rex-crumb is-here">{part.label}</span>
                    : <button type="button" className="rex-crumb" onClick={() => void go(part.path)} disabled={busy}>{part.label}</button>}
                </React.Fragment>
              ))}
            </nav>
            <button type="button" className="rex-icon" onClick={() => void go(path)} disabled={busy} title="Read again" aria-label="Read this folder again">
              <RefreshCw size={14} className={busy ? 'is-spinning' : undefined} />
            </button>
          </div>
          {error && <p className="rex-note is-bad" role="alert"><span>{error}</span></p>}
          <ul className="rex-list" aria-busy={busy}>
            {folders === null && !error && <li className="rex-empty">Reading {computer.name}…</li>}
            {folders?.length === 0 && <li className="rex-empty">No folder inside this one. It can go right here.</li>}
            {folders?.map((entry) => (
              <li key={entry.name} className="rex-row">
                <button type="button" className="rex-open" onClick={() => void go(remoteJoin(path, entry.name))} disabled={busy} title={`Open ${entry.name}`}>
                  <span className="rex-glyph is-dir" aria-hidden="true"><Folder size={14} /></span>
                  <span className="rex-name">{entry.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <footer className="fp-footer">
          <div className="fp-selection"><span className="fp-selection-path">{path || `Reading ${computer.name}…`}</span></div>
          <div className="fp-actions">
            <button type="button" className="fp-btn fp-btn-secondary" onClick={onClose}>Cancel</button>
            <button type="button" className="fp-btn fp-btn-primary" disabled={!path || busy} onClick={() => onPick(path)}>{confirmLabel}</button>
          </div>
        </footer>
      </div>
    </div>
  );
};

export const ComputersView: React.FC = () => {
  const computers = useSshComputers();
  const chosen = useRemoteExplorerStore((s) => s.computerId);
  const computer = computers.find((c) => c.id === chosen) ?? computers[0];
  if (!computer) {
    return <div className="rex-none"><Monitor size={20} aria-hidden="true" /><b>No computer saved yet</b><span>Save one in Settings &gt; SSH, or in a new Space under On another computer. Its files are then here.</span></div>;
  }
  return (
    <div className="rex-view">
      <div className="rex-chips" role="tablist" aria-label="Your computers">
        {computers.map((c) => (
          <button key={c.id} type="button" role="tab" aria-selected={c.id === computer.id} className={`rex-chip${c.id === computer.id ? ' is-on' : ''}`}
            onClick={() => useRemoteExplorerStore.getState().show(c.id)} title={`Files on ${c.name}`}>
            <Monitor size={13} aria-hidden="true" />{c.name}
          </button>
        ))}
      </div>
      <RemoteExplorer key={computer.id} computer={computer} flush />
    </div>
  );
};
