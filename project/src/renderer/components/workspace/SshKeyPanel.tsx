import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, Copy, Eye, EyeOff, FileKey, FolderOpen, KeyRound, LockKeyhole, Pencil } from 'lucide-react';
import type { SshKeyMade } from '../../../shared/types';
import { rememberSshKey } from '../../stores/ssh-computers-store';
import './ssh-panels.css';

const DEFAULT_KEY_NAME = 'id_ed25519';
const validKeyName = (name: string) => /^[A-Za-z0-9._-]{1,64}$/.test(name) && !name.startsWith('.') && !/\.pub$/i.test(name);

export const SshKeyPanel: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [folder, setFolder] = useState('');
  const [name, setName] = useState(DEFAULT_KEY_NAME);
  const keyName = name.trim();
  const nameOk = validKeyName(keyName);
  const [made, setMade] = useState<SshKeyMade | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<'public' | 'private' | null>(null);
  const [privateKey, setPrivateKey] = useState<string | null>(null);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    let live = true;
    void window.spalestudio.sshKeyFolder?.().then((own) => { if (live && own) setFolder((current) => current || own); }).catch(() => {});
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(null), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  const reason = (failure: unknown) => String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '');
  const choose = async () => {
    try {
      const picked = await window.spalestudio.selectDirectory();
      if (picked) { setFolder(picked); setError(''); }
    } catch { }
  };
  const make = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const key = await window.spalestudio.sshKeyCreate?.(folder, keyName);
      if (!key) throw new Error('This build cannot make a key yet.');
      setMade(key);
      await rememberSshKey(key);
    } catch (failure) { setError(reason(failure)); } finally { setBusy(false); }
  };
  const copy = (which: 'public' | 'private') => {
    const text = which === 'public' ? made?.publicKey : privateKey;
    if (!text) return;
    window.spalestudio.clipboardWriteText(text);
    setCopied(which);
  };
  const togglePrivate = async () => {
    if (privateKey !== null || !made) { setPrivateKey(null); return; }
    try { setPrivateKey(await window.spalestudio.sshKeyPrivate?.(made.folder, made.name ?? keyName) ?? null); }
    catch (failure) { setError(reason(failure)); }
  };
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameTried, setRenameTried] = useState(false);
  const renameOk = renaming !== null && validKeyName(renaming.trim());
  const rename = async () => {
    if (!made || busy || renaming === null || !renameOk) return;
    setBusy(true);
    setError('');
    try {
      const key = await window.spalestudio.sshKeyRename?.(made.folder, made.name ?? keyName, renaming.trim());
      if (!key) throw new Error('This build cannot rename a key yet.');
      setMade(key);
      setName(key.name ?? renaming.trim());
      setPrivateKey(null);
      setRenaming(null);
      await rememberSshKey(key);
    } catch (failure) { setError(reason(failure)); } finally { setBusy(false); }
  };

  if (!made) {
    return (
      <form className="sshp-body" noValidate onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (nameOk && folder.trim()) void make();
      }}>
        <p className="sshp-lead">
          With a key, the other computer lets you in without asking for a password.
          A key is two files, made together:
        </p>
        <div className="sshp-pair" aria-hidden="true">
          <div className="sshp-file is-private">
            <LockKeyhole size={22} />
            <b>Private key</b>
            <span>Stays on this computer. Nobody else ever gets it.</span>
            <code>{keyName}</code>
          </div>
          <ArrowRight className="sshp-pair-arrow" size={18} />
          <div className="sshp-file is-public">
            <FileKey size={22} />
            <b>Public key</b>
            <span>One line you give to the other computer.</span>
            <code>{keyName}.pub</code>
          </div>
        </div>
        <label className="sshp-field">
          <span>Name it <em className="req-mark" aria-hidden="true">*</em></span>
          <input
            className="sshp-input is-mono" value={name} spellCheck={false} maxLength={64} required
            placeholder={DEFAULT_KEY_NAME}
            onChange={(e) => { setName(e.target.value); setError(''); }}
            aria-label="Name of the key" aria-invalid={(tried && !nameOk) || undefined}
          />
        </label>
        {tried && !keyName && <p className="sshp-error" role="alert">Give the key a name before making it.</p>}
        {keyName && !nameOk && <p className="sshp-error" role="alert">Letters, digits, dots, dashes and underscores only, not ending in .pub.</p>}
        <label className="sshp-field">
          <span>Keep them in <em className="req-mark" aria-hidden="true">*</em></span>
          <span className="sshp-folder">
            <input
              className="sshp-input is-mono" value={folder} spellCheck={false} required
              onChange={(e) => { setFolder(e.target.value); setError(''); }}
              aria-label="Folder for the key" aria-invalid={(tried && !folder.trim()) || undefined}
            />
            <button type="button" className="stg-btn" onClick={() => void choose()}>
              <FolderOpen size={14} aria-hidden="true" />Choose
            </button>
          </span>
        </label>
        {tried && !folder.trim() && <p className="sshp-error" role="alert">Choose the folder to keep the key in before making it.</p>}
        <p className="sshp-hint">Name and folder are yours to choose. Saved computers open with this key whatever it is called and wherever it is kept. A key of this name already here is kept and used, never written over.</p>
        {error && <p className="sshp-error" role="alert">{error}</p>}
        <div className="sshp-ft">
          <button type="submit" className="stg-btn is-primary" disabled={busy}>
            <KeyRound size={14} aria-hidden="true" />{busy ? 'Making the key' : 'Make the key'}
          </button>
          <button type="button" className="stg-btn is-ghost" onClick={onClose}>Cancel</button>
        </div>
      </form>
    );
  }

  const [fingerprintLine] = made.fingerprint.split('\n');
  const art = made.picture.split('\n').filter((line) => /^[+|]/.test(line)).join('\n');

  return (
    <div className="sshp-body">
      <p className="sshp-done"><Check size={15} aria-hidden="true" />{made.created ? 'The key is ready. Saved computers open with it.' : `${made.name ?? keyName} is in this folder, so that key was kept and saved computers open with it.`}</p>

      {renaming === null ? (
        <div className="sshp-name">
          <span>Name</span>
          <code>{made.name ?? keyName}</code>
          <button type="button" className="sshp-link" onClick={() => { setRenaming(made.name ?? keyName); setRenameTried(false); setError(''); }}>
            <Pencil size={13} aria-hidden="true" />Rename
          </button>
        </div>
      ) : (
        <form className="sshp-name" noValidate onSubmit={(e) => { e.preventDefault(); setRenameTried(true); if (renameOk) void rename(); }}>
          <span>New name <em className="req-mark" aria-hidden="true">*</em></span>
          <input
            className="sshp-input is-mono" value={renaming} spellCheck={false} maxLength={64} required autoFocus
            onChange={(e) => { setRenaming(e.target.value); setError(''); }}
            aria-label="New name of the key" aria-invalid={(renameTried && !renameOk) || undefined}
          />
          <button type="submit" className="stg-btn is-primary" disabled={busy}>{busy ? 'Renaming' : 'Rename'}</button>
          <button type="button" className="stg-btn is-ghost" onClick={() => setRenaming(null)}>Cancel</button>
        </form>
      )}
      {renaming !== null && renameTried && !renaming.trim() && <p className="sshp-error" role="alert">Type the new name before renaming.</p>}
      {renaming !== null && !!renaming.trim() && !renameOk && <p className="sshp-error" role="alert">Letters, digits, dots, dashes and underscores only, not ending in .pub.</p>}
      {renaming !== null && <p className="sshp-hint">The key stays the same, so the computers that already let it in still do. Only the two file names change.</p>}

      <section className="sshp-public">
        <div className="sshp-public-hd">
          <span>Public key, the line you give to the other computer</span>
          <button type="button" className="stg-btn is-primary" onClick={() => copy('public')} aria-live="polite">
            {copied === 'public' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copied === 'public' ? 'Copied' : 'Copy'}
          </button>
        </div>
        <code className="sshp-public-key">{made.publicKey}</code>
      </section>

      <div className="sshp-grid">
        <section className="sshp-card">
          <h4>Files</h4>
          <div className="sshp-row">
            <LockKeyhole size={16} className="is-private" aria-hidden="true" />
            <div>
              <b>Private key</b>
              <code>{made.privateKeyFile}</code>
              <span>Anyone who has it can sign in as you. Never send it to anyone.</span>
              <span className="sshp-actions">
                <button type="button" className="sshp-link" onClick={() => void togglePrivate()} aria-expanded={privateKey !== null}>
                  {privateKey !== null ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
                  {privateKey !== null ? 'Hide it' : 'Show it'}
                </button>
                {privateKey !== null && (
                  <button type="button" className="sshp-link" onClick={() => copy('private')}>
                    <Copy size={13} aria-hidden="true" />{copied === 'private' ? 'Copied' : 'Copy it'}
                  </button>
                )}
              </span>
              {privateKey !== null && <pre className="sshp-private">{privateKey}</pre>}
            </div>
          </div>
          <div className="sshp-row">
            <FileKey size={16} className="is-public" aria-hidden="true" />
            <div>
              <b>Public key</b>
              <code>{made.publicKeyFile}</code>
            </div>
          </div>
          <button type="button" className="sshp-link" onClick={() => window.spalestudio.fsReveal(made.publicKeyFile)}>
            <FolderOpen size={13} aria-hidden="true" />Show them in the folder
          </button>
        </section>

        <section className="sshp-card">
          <h4>Its picture</h4>
          {art && <pre className="sshp-art" aria-label="The key's picture">{art}</pre>}
          <code className="sshp-fingerprint">{fingerprintLine}</code>
          <span className="sshp-hint">The same key always draws the same picture, so two people can compare it by eye.</span>
        </section>
      </div>

      <section className="sshp-next">
        <h4>Next, on the other computer</h4>
        <ol>
          <li>Copy the public key above.</li>
          <li>
            Add it as a new line at the end of <code>.ssh\authorized_keys</code> in your account's folder there.
            For an administrator account on Windows, the file is <code>C:\ProgramData\ssh\administrators_authorized_keys</code>.
          </li>
          <li>Pick that computer under <b>On another computer</b>: it opens without asking for a password.</li>
        </ol>
      </section>

      {made.report && (
        <details className="sshp-more">
          <summary>Everything ssh-keygen said</summary>
          <pre>{made.report}</pre>
        </details>
      )}
      {error && <p className="sshp-error" role="alert">{error}</p>}
      <div className="sshp-ft">
        <button type="button" className="stg-btn is-primary" onClick={onClose}>Done</button>
      </div>
    </div>
  );
};
