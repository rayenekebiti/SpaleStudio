import React from 'react';
import type { TerminalSession } from '../../../shared/types';
import { AgentSessionGui } from '../terminal/AgentSessionGui';

const historyView: TerminalSession = {
  id: 'agent-history-view', type: 'agent', name: 'Agent Session History',
  cwd: '', shell: '', createdAt: 0, isActive: false,
};
const noAction = () => {};
const noInput = async () => { throw new Error('Saved sessions are read only.'); };

export const AgentHistoryPanel: React.FC = () => (
  <AgentSessionGui session={historyView} historyOnly
    onShowTerminal={noAction} onSend={noInput} onInterrupt={noAction} />
);
