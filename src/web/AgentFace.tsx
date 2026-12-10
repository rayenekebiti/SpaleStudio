import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, FileText, KeyRound, Paperclip, UserRound, X } from 'lucide-react';
import type { AgentAttached, AgentChips, AgentCommands, AgentPicked } from '../renderer/lib/remote-agent';
import type { ComposerRow } from '../renderer/components/chat/chat-assist';
import type { TileModel } from '../renderer/components/terminal/tile-model-chips';
import { Popover } from '../renderer/components/common/Popover';
import { AGENT_CLI_BY_ID } from '../shared/agent-clis';
import { tr } from '../renderer/lib/i18n-runtime';
import { reason } from './link';
import { onPush, onReady, webCall } from './store';
import { ATTACH_MOST_BYTES, ATTACH_MOST_FILES, ATTACH_PART_BYTES, byteSize } from './model';
import '../renderer/components/chat/account-chip.css';

// What an agent's tile has around its composer, for the page: the model, effort and account chips, the "/" list and
// files sent with a message. Each is what the window works out for the same agent, asked for over the protocol
// (`agent.*` in docs/protocol.md); the page only draws it with the window's own parts.

const CHIPS_AGAIN_MS = 15_000;
const CHIPS_AFTER_CHANGE_MS = 1_200;
const COMMANDS_FRESH_MS = 60_000;

export const NO_CHIPS: AgentChips = { cli: '', supported: false, picker: false, queued: false, model: '', effort: '', models: [], efforts: [], account: null };
const knownChips = new Map<string, AgentChips>();

export interface WebChips { chips: AgentChips; tile: TileModel; pickAccount: (id: string) => Promise<void> }

/** The chips of an agent as its tile shows them, read again while they are on screen and after the agent changes. */
export function useAgentChips(sessionId: string, on: boolean, state: string, done: { showTerminal: () => void; failed: (text: string) => void }): WebChips {
  const [chips, setChips] = useState<AgentChips>(() => knownChips.get(sessionId) ?? NO_CHIPS);
  const asked = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const doneRef = useRef(done);
  doneRef.current = done;
  const keep = useCallback((answer: AgentChips) => { knownChips.set(sessionId, answer); if (alive.current) setChips(answer); }, [sessionId]);

  const read = useCallback(async () => {
    if (!on) return;
    const ticket = ++asked.current;
    try {
      const answer = await webCall<AgentChips>('agent.chips', { sessionId });
      if (answer && ticket === asked.current) keep(answer);
    } catch { /* the chips keep what they showed */ }
  }, [sessionId, on, keep]);

  useEffect(() => {
    void read();
    if (!on) return undefined;
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') void read(); }, CHIPS_AGAIN_MS);
    return () => clearInterval(timer);
  }, [read, on]);
  useEffect(() => onReady(() => { void read(); }), [read]);
  // An answer can name another model, and a change waiting for the turn's end goes out when the agent is free.
  const soon = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readSoon = useCallback(() => {
    if (soon.current) clearTimeout(soon.current);
    soon.current = setTimeout(() => { soon.current = null; void read(); }, CHIPS_AFTER_CHANGE_MS);
  }, [read]);
  useEffect(() => () => { if (soon.current) clearTimeout(soon.current); }, []);
  useEffect(() => onPush((push) => { if (push.kind === 'transcript' && push.sessionId === sessionId) readSoon(); }), [sessionId, readSoon]);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } readSoon(); }, [state, readSoon]);

  const pick = useCallback((chip: 'model' | 'effort', id?: string) => {
    // The chip shows a pick at once, as the tile's does; the answer says what it really is now.
    if (id !== undefined) setChips((current) => ({ ...current, [chip]: id }));
    ++asked.current;
    void webCall<AgentPicked>('agent.pick', { sessionId, chip, ...(id !== undefined ? { id } : {}) }).then((answer) => {
      const { terminal, ...rest } = answer;
      keep(rest);
      if (terminal) doneRef.current.showTerminal();
    }, (failure) => {
      if (!alive.current) return;
      doneRef.current.failed(reason(failure));
      void read();
    });
  }, [sessionId, keep, read]);

  const pickAccount = useCallback(async (id: string) => {
    ++asked.current;
    const answer = await webCall<AgentPicked>('agent.pick', { sessionId, chip: 'account', id });
    const { terminal: _terminal, ...rest } = answer;
    keep(rest);
  }, [sessionId, keep]);

  const tile = useMemo<TileModel>(() => ({
    supported: chips.supported, queued: chips.queued, model: chips.model, effort: chips.effort, models: chips.models, efforts: chips.efforts,
    picker: chips.picker, pick: (kind, id) => pick(kind, id), openPicker: (kind) => pick(kind),
  }), [chips, pick]);
  return { chips, tile, pickAccount };
}

/** The tile's account chip, by name only: which account the agent starts on next. Accounts are added and named in the window. */
export const WebAccountChip: React.FC<{ cli: string; account: AgentChips['account']; disabled?: boolean; onPick: (id: string) => Promise<void> }> = ({ cli, account, disabled, onPick }) => {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!account || !account.accounts.length) return null;
  const cliName = AGENT_CLI_BY_ID[cli]?.name ?? cli;
  const chosen = account.accounts.find((one) => one.id === account.chosen) ?? account.accounts[0];
  const close = () => { setOpen(false); setError(''); };
  const pick = (id: string) => {
    setBusy(true); setError('');
    void onPick(id).then(close, (failure) => setError(reason(failure))).finally(() => setBusy(false));
  };
  const detail = (one: { id: string; kind: string }) => (one.id === 'own' ? tr('Signed in where SpaleStudio runs') : one.kind === 'apiKey' ? tr('API key') : tr('{0} login', cliName));
  return <>
    <button ref={button} type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={tr('{0} account', cliName)} disabled={disabled}
      title={tr('{0} account: {1}', cliName, chosen.name)} className={`asg-chip acct-chip${open ? ' asg-chip--open' : ''}`}
      data-chosen={chosen.id !== 'own' || undefined} onClick={() => setOpen((value) => !value)}>
      <span className="asg-chip-icon" aria-hidden="true">{chosen.kind === 'apiKey' ? <KeyRound size={13} /> : <UserRound size={13} />}</span>
      <span className="asg-chip-label">{chosen.name}</span>
      <ChevronDown size={10} className="asg-chip-chevron" aria-hidden="true" />
    </button>
    {open && <Popover anchorRef={button} align="right" gap={6} className="asg-menu acct-menu" role="listbox" aria-label={tr('{0} accounts', cliName)} onClose={close}>
      <div className="acct-head">This agent, from its next start</div>
      <div className="acct-cards">
        {account.accounts.map((one) => (
          <div key={one.id} className="acct-card" data-selected={chosen.id === one.id || undefined}>
            <button type="button" role="option" aria-selected={chosen.id === one.id} className="acct-pick" disabled={busy} onClick={() => pick(one.id)}>
              <span className="acct-icon" aria-hidden="true">{one.kind === 'apiKey' ? <KeyRound size={14} /> : <UserRound size={14} />}</span>
              <span className="acct-text">
                <span className="acct-title"><span className="acct-name">{one.name}</span>{one.isDefault && <em>Default</em>}</span>
                <span className="acct-kind">{detail(one)}</span>
              </span>
              {chosen.id === one.id && <Check size={13} strokeWidth={3} aria-hidden="true" />}
            </button>
          </div>
        ))}
      </div>
      {error && <p className="acct-error" role="alert">{error}</p>}
    </Popover>}
  </>;
};

const knownCommands = new Map<string, { at: number; answer: AgentCommands }>();

/** The "/" list of the agent's composer, read when "/" is typed, as the tile reads its own then. */
export function useAgentCommands(sessionId: string, on: boolean, active: boolean): { rows: ComposerRow[]; known: (name: string) => boolean } {
  const [answer, setAnswer] = useState<AgentCommands | null>(() => knownCommands.get(sessionId)?.answer ?? null);
  useEffect(() => {
    if (!on || !active) return undefined;
    const kept = knownCommands.get(sessionId);
    if (kept && Date.now() - kept.at < COMMANDS_FRESH_MS) { setAnswer(kept.answer); return undefined; }
    let live = true;
    void webCall<AgentCommands>('agent.commands', { sessionId }).then((read) => {
      if (!read || !Array.isArray(read.rows)) return;
      knownCommands.set(sessionId, { at: Date.now(), answer: read });
      if (live) setAnswer(read);
    }, () => undefined);
    return () => { live = false; };
  }, [sessionId, on, active]);
  const rows = useMemo<ComposerRow[]>(() => (answer?.rows ?? []).map((row) => ({ ...row })), [answer]);
  const names = useMemo(() => new Set(rows.flatMap((row) => [row.name ?? row.id, ...(row.aliases ?? [])].map((name) => name.toLowerCase()))), [rows]);
  const known = useCallback((name: string) => names.has(name.toLowerCase()), [names]);
  return { rows, known };
}

// ------------------------------------------------------------------------------------------------------ files

export interface WebAttachment { key: string; name: string; size: number; preview?: string; uploading: boolean; error?: string; insert?: string }

const partOf = (file: Blob, start: number): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => { const url = String(reader.result ?? ''); resolve(url.slice(url.indexOf(',') + 1)); };
  reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
  reader.readAsDataURL(file.slice(start, start + ATTACH_PART_BYTES));
});

/** Sends one file to the agent in parts small enough for one message of the link each. */
async function sendFile(sessionId: string, file: File): Promise<string> {
  const parts = Math.max(1, Math.ceil(file.size / ATTACH_PART_BYTES));
  let upload = '';
  for (let part = 0; part < parts; part++) {
    const data = await partOf(file, part * ATTACH_PART_BYTES);
    const answer = await webCall<AgentAttached>('agent.attach', { sessionId, name: file.name, data, part, parts, ...(upload ? { upload } : {}) });
    if ('insert' in answer) return answer.insert;
    upload = answer.upload;
  }
  throw new Error('The file did not arrive whole. Send it again.');
}

let keys = 0;

/** Files picked for the next message: each goes to the agent's computer at once, and the message names where it is. */
export function useWebAttachments(sessionId: string, failed: (text: string) => void) {
  const [files, setFiles] = useState<WebAttachment[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const alive = useRef(true);
  const latest = useRef(files);
  latest.current = files;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const change = useCallback((key: string, patch: Partial<WebAttachment>) => {
    if (alive.current) setFiles((current) => current.map((file) => (file.key === key ? { ...file, ...patch } : file)));
  }, []);
  const add = useCallback((list: File[]) => {
    const room = ATTACH_MOST_FILES - latest.current.length;
    if (list.length > room) failed(tr('A message can carry at most {0} files.', ATTACH_MOST_FILES));
    const taken: Array<{ entry: WebAttachment; file: File }> = [];
    for (const file of list.slice(0, Math.max(0, room))) {
      if (file.size > ATTACH_MOST_BYTES) { failed(tr('{0} is larger than 20 MiB, the most a file sent to an agent may be.', file.name)); continue; }
      const entry: WebAttachment = { key: `web-file-${++keys}`, name: file.name, size: file.size, uploading: true, ...(file.type.startsWith('image/') ? { preview: URL.createObjectURL(file) } : {}) };
      taken.push({ entry, file });
    }
    if (!taken.length) return;
    latest.current = [...latest.current, ...taken.map((one) => one.entry)];
    setFiles((current) => [...current, ...taken.map((one) => one.entry)]);
    for (const { entry, file } of taken) {
      queue.current = queue.current.then(() => sendFile(sessionId, file)).then(
        (insert) => change(entry.key, { uploading: false, insert }),
        (failure) => change(entry.key, { uploading: false, error: reason(failure) }),
      );
    }
  }, [sessionId, failed, change]);
  const drop = (file: WebAttachment) => { if (file.preview) URL.revokeObjectURL(file.preview); };
  const remove = useCallback((key: string) => {
    const gone = latest.current.find((file) => file.key === key);
    if (gone) drop(gone);
    setFiles((current) => current.filter((file) => file.key !== key));
  }, []);
  const clear = useCallback(() => { latest.current.forEach(drop); setFiles([]); }, []);
  useEffect(() => () => { latest.current.forEach(drop); }, []);
  const uploading = files.some((file) => file.uploading);
  const inserts = files.filter((file) => file.insert).map((file) => file.insert as string);
  return { files, add, remove, clear, uploading, inserts };
}

export const AttachButton: React.FC<{ disabled?: boolean; onFiles: (files: File[]) => void }> = ({ disabled, onFiles }) => {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input ref={input} type="file" multiple hidden aria-label="Choose attachments" onChange={(event) => {
      const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) onFiles(files);
    }} />
    <button type="button" className="asg-chip chat-attach-button" aria-label="Attach files" title="Attach files or images" disabled={disabled} onClick={() => input.current?.click()}><Paperclip size={14} /></button>
  </>;
};

/** SpaleChat's strip of files waiting to be sent, with the same cards. */
export const AttachmentStrip: React.FC<{ files: WebAttachment[]; onRemove: (key: string) => void }> = ({ files, onRemove }) => {
  if (!files.length) return null;
  return <div className="chat-attachment-strip" aria-label="Attachments">
    {files.map((file) => (
      <div key={file.key} className="chat-file chat-file--compact">
        <div className="chat-file-info">
          <span className="chat-file-name web-file-name" title={file.name}>
            {file.preview ? <img src={file.preview} alt="" /> : <FileText size={17} />}
            <span><strong>{file.name}</strong><small>{byteSize(file.size)}</small></span>
          </span>
          <button type="button" className="chat-file-action" onClick={() => onRemove(file.key)} aria-label={tr('Remove {0}', file.name)} title="Remove attachment"><X size={12} /></button>
        </div>
        {file.uploading && <p className="chat-file-upload" role="status">Uploading…</p>}
        {file.error && <p className="chat-file-error" role="alert">{file.error}</p>}
      </div>
    ))}
  </div>;
};
