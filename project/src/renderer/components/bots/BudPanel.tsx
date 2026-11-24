import React from 'react';
import { CalendarClock, FolderOpen, MonitorDot, NotebookPen, Pencil, ShieldCheck, Trash2, UserRound, X } from 'lucide-react';
import { CHAT_MODE_LABEL } from '../../../shared/chat-types';
import { chatProviderLabel, useChatStore } from '../../stores/chat-store';
import { useToastStore } from '../../stores/toast-store';
import { removeBot, useBots } from '../../lib/bots/bots';
import { APPROVAL_WORD, approvalOf, type Bot } from '../../lib/bots/bot-model';
import { budById } from '../routines/buds';
import { BudPicture } from '../routines/BudPicture';
import { toggleComputer, useComputerOpen } from './BotBar';
import { BudMemory, BudRoutines } from './BudSections';
import { FitText } from './BudsHome';


export type BudPanelTab = 'routines' | 'memory' | 'about';
const AUTO_DETAIL = 'It still asks before every change. A request that plainly fits what you asked for is passed for you';
const folderName = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

export const BudPanel: React.FC<{ bot: Bot; working: boolean; tab: BudPanelTab; onTab: (tab: BudPanelTab) => void; onClose: () => void }> = ({ bot, working, tab, onTab, onClose }) => {
  const character = budById(bot.bud);
  const providers = useChatStore((s) => s.providers);
  const mode = useChatStore((s) => s.threads[bot.threadId]?.mode ?? bot.mode);
  const approval = approvalOf({ mode, auto: bot.auto });
  const computerOpen = useComputerOpen();
  const edit = () => useBots.getState().openSheet({ mode: 'edit', id: bot.id });
  const remove = async () => {
    const sure = await window.spalestudio.showConfirmDialog('Delete Bud', `Delete ${bot.name}? Its conversation, its memory and its job are deleted with it. This cannot be undone.`, 'Delete');
    if (!sure) return;
    const gone = await removeBot(bot.id).catch(() => false);
    if (!gone) useToastStore.getState().addToast('error', `${bot.name}'s conversation could not be deleted, so ${bot.name} is still here.`);
  };
  const tabs: ReadonlyArray<readonly [BudPanelTab, string, number | null]> = [['routines', 'Routines', bot.routines.length], ['memory', 'Memory', bot.notes.length], ['about', 'About', null]];
  return (
    <aside className="bm-panel" data-bud-panel={bot.name} aria-label={`${bot.name}: routines, memory and settings`}>
      <div className="bm-profile bud-id" data-bud={bot.bud}>
        <button type="button" className="bm-profile-x" aria-label="Close" title="Close" onClick={onClose}><X size={15} aria-hidden="true" /></button>
        <span className="bm-profile-art" aria-hidden="true"><i /><BudPicture bud={bot.bud} moving={working} /></span>
        <FitText tag="h2" className="bm-profile-name" text={bot.name} min={18} />
        <span className="bm-profile-role">{character.role}</span>
        <p className="bm-profile-line">{bot.about || character.line}</p>
      </div>
      <button type="button" className={`bm-computer${computerOpen ? ' is-on' : ''}`} aria-pressed={computerOpen} onClick={toggleComputer}
        title={computerOpen ? `Close ${bot.name}'s computer` : `${bot.name}'s computer: its browser and its folder, beside this conversation. Watch, or take over.`}>
        <MonitorDot size={15} aria-hidden="true" /><span><b>{bot.name}'s computer</b><small>{computerOpen ? 'Open beside the conversation' : 'Its browser and its folder'}</small></span>
      </button>
      <div className="bm-tabs" role="tablist" aria-label={`${bot.name}`}>
        {tabs.map(([id, label, count]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} data-bud-tab={id} className={tab === id ? 'is-on' : undefined} onClick={() => onTab(id)}>{label}{count !== null && count > 0 && <b>{count}</b>}</button>
        ))}
      </div>
      <div className="bm-panel-body" role="tabpanel">
        {tab === 'routines' && <BudRoutines bot={bot} />}
        {tab === 'memory' && <BudMemory bot={bot} />}
        {tab === 'about' && (
          <div className="bm-about" data-bud-about>
            <dl>
              <div><dt><UserRound size={12} aria-hidden="true" />Its job</dt><dd className="is-text">{bot.job || character.brief}</dd></div>
              <div><dt><ShieldCheck size={12} aria-hidden="true" />Before it changes something</dt>
                <dd><b>{APPROVAL_WORD[approval] ?? approval}</b><small>{approval === 'auto' ? AUTO_DETAIL : CHAT_MODE_LABEL[mode]?.detail}. The same holds when a routine runs and when another Bud asks it something.</small></dd></div>
              <div><dt><CalendarClock size={12} aria-hidden="true" />Runs on</dt><dd>{chatProviderLabel(providers, bot.provider)}</dd></div>
              <div><dt><FolderOpen size={12} aria-hidden="true" />Works in</dt><dd title={bot.cwd}>{folderName(bot.cwd)}</dd></div>
              <div><dt><NotebookPen size={12} aria-hidden="true" />With you since</dt><dd>{new Date(bot.createdAt).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}</dd></div>
            </dl>
            <div className="bm-about-acts">
              <button type="button" className="bm-btn bm-btn--go" onClick={edit}><Pencil size={13} aria-hidden="true" />Edit {bot.name}</button>
              <button type="button" className="bm-btn bm-btn--quiet" onClick={() => { void remove(); }}><Trash2 size={13} aria-hidden="true" />Delete</button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
