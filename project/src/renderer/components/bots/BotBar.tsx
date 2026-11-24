import React from 'react';
import { Check, X } from 'lucide-react';
import { useBots } from '../../lib/bots/bots';
import { useRightPanelStore } from '../right-panel/right-panel-store';
import './bots.css';


export const useComputerOpen = (): boolean => useRightPanelStore((s) => !s.collapsed && s.current().view === 'browser');
export function toggleComputer(): void {
  const panel = useRightPanelStore.getState();
  if (!panel.collapsed && panel.current().view === 'browser') { panel.setCollapsed(true); return; }
  panel.setView('browser');
  panel.setCollapsed(false);
}

export const HelperStrip: React.FC<{ threadId: string | null }> = ({ threadId }) => {
  const botId = useBots((s) => (threadId ? Object.values(s.bots).find((candidate) => candidate.threadId === threadId)?.id : undefined));
  const helpers = useBots((s) => s.helpers);
  const mine = helpers.filter((helper) => helper.botId === botId).slice(-4);
  if (!botId || mine.length === 0) return null;
  return (
    <ul className="bot-helpers" data-bot-helpers aria-label="Helpers">
      {mine.map((helper) => (
        <li key={helper.id} className={`is-${helper.state}`} title={helper.task}>
          <i aria-hidden="true">{helper.state === 'done' ? <Check size={11} /> : helper.state === 'failed' ? <X size={11} /> : null}</i>
          <span>{helper.task}</span>
          <b>{helper.state === 'running' ? 'Running' : helper.state === 'done' ? 'Completed' : 'Failed'}</b>
        </li>
      ))}
    </ul>
  );
};
