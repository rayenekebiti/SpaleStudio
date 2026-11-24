import React, { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { CHAT_MODE_LABEL } from '../../../shared/chat-types';
import { chatCapable, useChatStore } from '../../stores/chat-store';
import { useToastStore } from '../../stores/toast-store';
import { removeBot, updateBot, useBots } from '../../lib/bots/bots';
import { ABOUT_MAX, JOB_MAX, NAME_MAX, type Bot } from '../../lib/bots/bot-model';
import { CREW, budById, type BudId } from '../routines/buds';
import { BudPicture } from '../routines/BudPicture';
import { BudMemory, BudRoutines } from './BudSections';
import { AUTO_DETAIL, BUD_APPROVALS, BUD_MODES, BUD_MODE_WORD, modeOf, type BudApprovals } from './bud-approvals';
import './bots.css';


const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const BotSheetHost: React.FC = () => {
  const sheet = useBots((s) => s.sheet);
  const bot = useBots((s) => (sheet ? s.bots[sheet.id] : undefined));
  return sheet && bot ? <BotSheet key={sheet.id} bot={bot} /> : null;
};

const BotSheet: React.FC<{ bot: Bot }> = ({ bot }) => {
  const providers = useChatStore((s) => s.providers);
  const capable = useMemo(() => providers.filter(chatCapable), [providers]);
  useEffect(() => { void useChatStore.getState().loadProviders().catch(() => { }); }, []);

  const [bud, setBud] = useState<BudId>(bot.bud);
  const [name, setName] = useState(bot.name);
  const [job, setJob] = useState(bot.job);
  const [about, setAbout] = useState(bot.about);
  const [approvals, setApprovals] = useState<BudApprovals>(bot.auto && bot.mode === 'ask' ? 'auto' : bot.mode === 'readOnly' ? 'ask' : bot.mode);
  const mode = modeOf(approvals);
  const autoNotes = useBots((s) => s.autoNotes[bot.id]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const character = budById(bud);
  const chosen = capable.find((p) => p.provider === bot.provider) ?? capable[0];
  const modes = BUD_MODES.filter((candidate) => !chosen || chosen.modes.includes(candidate));
  const close = () => useBots.getState().openSheet(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy]);

  const save = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const kept = modes.includes(mode) ? mode : modes[0] ?? 'ask';
      await updateBot(bot.id, { name: name.trim() || character.name, bud, job, about: about.trim() || character.line, mode: kept, auto: approvals === 'auto' && kept === 'ask' });
      close();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (busy) return;
    const sure = await window.spalestudio.showConfirmDialog('Delete Bud', `Delete ${bot.name}? Its conversation, its memory and its job are deleted with it. This cannot be undone.`, 'Delete');
    if (!sure) return;
    setBusy(true);
    const gone = await removeBot(bot.id).catch(() => false);
    setBusy(false);
    if (!gone) useToastStore.getState().addToast('error', `${bot.name}'s conversation could not be deleted, so ${bot.name} is still here.`);
  };

  return (
    <div className="modal-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) close(); }}>
      <div className="modal bot-sheet" role="dialog" aria-modal="true" aria-label={`${bot.name}: settings and memory`} data-bot-sheet>
        <div className="modal-header">
          <span className="modal-title">{bot.name}</span>
          <button type="button" className="bot-sheet-x" aria-label="Close" onClick={close} disabled={busy}><X size={15} /></button>
        </div>
        <form className="modal-body bot-sheet-body" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className="bot-sheet-who">
            <span className="bot-sheet-face" style={{ ['--bot-tone' as string]: character.tone }} aria-hidden="true"><BudPicture bud={bud} moving /></span>
            <div className="bot-sheet-crew" role="radiogroup" aria-label="Which Bud">
              {CREW.map((member) => (
                <button key={member.id} type="button" role="radio" aria-checked={member.id === bud} aria-label={`${member.name}, ${member.role}`} title={`${member.name} · ${member.role}`}
                  className={member.id === bud ? 'is-on' : undefined} onClick={() => setBud(member.id)}><BudPicture bud={member.id} /></button>
              ))}
            </div>
          </div>

          <label className="bot-field">
            <span>Name</span>
            <input value={name} maxLength={NAME_MAX} placeholder={character.name} onChange={(event) => setName(event.target.value)} spellCheck={false} />
          </label>
          <label className="bot-field">
            <span>Its job</span>
            <textarea value={job} maxLength={JOB_MAX} rows={4} placeholder={character.brief} onChange={(event) => setJob(event.target.value)} />
            <small>In your own words. {bot.name} is told when this changes.</small>
          </label>
          <label className="bot-field">
            <span>How other Buds see it</span>
            <input value={about} maxLength={ABOUT_MAX} placeholder={character.line} onChange={(event) => setAbout(event.target.value)} />
          </label>

          <div className="bot-field">
            <span>Before it changes something</span>
            <div className="bot-modes" role="radiogroup" aria-label="Approvals">
              {BUD_APPROVALS.filter((candidate) => modes.includes(modeOf(candidate))).map((candidate) => (
                <button key={candidate} type="button" role="radio" aria-checked={candidate === approvals} className={candidate === approvals ? 'is-on' : undefined}
                  title={candidate === 'auto' ? AUTO_DETAIL : CHAT_MODE_LABEL[candidate]?.detail} onClick={() => setApprovals(candidate)}>{BUD_MODE_WORD[candidate]}</button>
              ))}
            </div>
            <small>{approvals === 'auto' ? AUTO_DETAIL : CHAT_MODE_LABEL[mode]?.detail}. The same holds when a routine runs and when another Bud asks it something.</small>
            {approvals === 'auto' && autoNotes && autoNotes.length > 0 && (
              <ul className="bot-auto-notes" data-bot-auto-notes aria-label="What Auto did with its last requests">
                {autoNotes.slice(-4).reverse().map((entry) => (
                  <li key={`${entry.at}:${entry.summary}`} className={`is-${entry.verdict}`}><b>{entry.verdict === 'allowed' ? 'Passed' : 'Left for you'}</b><span>{entry.summary}</span><small>{entry.why}</small></li>
                ))}
              </ul>
            )}
          </div>

          <BudRoutines bot={bot} />
          <BudMemory bot={bot} />
          {error && <p className="bot-sheet-error" role="alert">{error}</p>}
        </form>
        <div className="modal-footer bot-sheet-foot">
          <button type="button" className="btn btn-ghost bot-sheet-delete" onClick={() => { void remove(); }} disabled={busy}>Delete Bud</button>
          <span className="bot-sheet-gap" />
          <button type="button" className="btn btn-secondary" onClick={close} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={() => { void save(); }} disabled={busy}>Save</button>
        </div>
      </div>
    </div>
  );
};
