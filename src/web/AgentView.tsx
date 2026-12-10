import React, { useState } from 'react';
import { ArrowLeft, X } from 'lucide-react';
import { agentDisplayName } from '../shared/agent-clis';
import { folderOf, leaf, stateWords } from './model';
import { reason } from './link';
import { closeOpen, hasFeature, setTab, useWeb, webCall, type AgentTab } from './store';
import { Conversation } from './Conversation';
import { TerminalView } from './TerminalView';
import { GitView } from './GitView';
import { FilesView } from './FilesView';
import { Confirm } from './Confirm';

const TAB_NAMES: Record<AgentTab, string> = { conversation: 'Conversation', terminal: 'Terminal', git: 'Git', files: 'Files' };

export const AgentView: React.FC<{ id: string; computer: string }> = ({ id, computer }) => {
  const session = useWeb((s) => s.sessions.find((x) => x.id === id) ?? null);
  const workspace = useWeb((s) => (session ? s.workspaces.find((w) => w.id === session.workspaceId) ?? null : null));
  const info = useWeb((s) => s.info);
  const listed = useWeb((s) => s.listed);
  const wanted = useWeb((s) => s.tab);
  const [closing, setClosing] = useState(false);
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeProblem, setCloseProblem] = useState('');

  if (!session) {
    return (
      <section className="web-agent">
        <div className="web-toolbar web-agent-head">
          <button type="button" className="web-icon web-back" aria-label="Back to the agents" onClick={closeOpen}><ArrowLeft size={15} aria-hidden="true" /></button>
          <h2>{listed ? 'This agent is no longer open.' : 'Reading the agents…'}</h2>
        </div>
      </section>
    );
  }

  const folder = folderOf(session, workspace);
  const tabs: AgentTab[] = [
    ...(session.kind === 'agent' ? ['conversation' as const] : []),
    'terminal',
    ...(folder && hasFeature(info, 'git') ? ['git' as const] : []),
    ...(folder && hasFeature(info, 'files') ? ['files' as const] : []),
  ];
  const tab = tabs.includes(wanted) ? wanted : tabs[0];
  const close = async () => {
    setCloseBusy(true); setCloseProblem('');
    try {
      await webCall('session.close', { sessionId: session.id });
      setClosing(false);
      closeOpen();
    } catch (failure) {
      setCloseProblem(reason(failure));
    } finally {
      setCloseBusy(false);
    }
  };
  const running = session.state !== 'ended';

  return (
    <section className="web-agent" aria-label={session.name}>
      <div className="web-toolbar web-agent-head">
        <button type="button" className="web-icon web-back" aria-label="Back to the agents" onClick={closeOpen}><ArrowLeft size={15} aria-hidden="true" /></button>
        <div className="web-agent-title">
          <h2>{session.name}</h2>
          <span className="web-agent-meta">
            <span className={`web-state is-${session.state}`}>{stateWords(session)}</span>
            {session.cliId && <span>{agentDisplayName(session.cliId)}</span>}
            {session.cwd && <span title={session.cwd}>{leaf(session.cwd)}</span>}
          </span>
        </div>
        <span className="web-grow" />
        <button type="button" className="web-button" onClick={() => { setCloseProblem(''); setClosing(true); }}><X size={13} aria-hidden="true" />{session.kind === 'agent' ? 'Close agent' : 'Close terminal'}</button>
      </div>
      <div className="web-tabs" role="tablist" aria-label="Views">
        {tabs.map((name) => (
          <button key={name} type="button" role="tab" id={`web-tab-${name}`} aria-selected={tab === name} aria-controls="web-tab-panel" className={tab === name ? 'is-on' : ''} onClick={() => setTab(name)}>
            {TAB_NAMES[name]}
          </button>
        ))}
      </div>
      <div className="web-tab-panel" id="web-tab-panel" role="tabpanel" aria-labelledby={`web-tab-${tab}`}>
        {tab === 'conversation' && <Conversation session={session} onShowTerminal={() => setTab('terminal')} />}
        {tab === 'terminal' && <TerminalView sessionId={session.id} name={session.name} running={running} computer={computer} />}
        {tab === 'git' && folder && <GitView folder={folder} computer={computer} />}
        {tab === 'files' && folder && <FilesView folder={folder} computer={computer} />}
      </div>
      {closing && (
        <Confirm title={session.kind === 'agent' ? 'Close this agent?' : 'Close this terminal?'} busy={closeBusy} problem={closeProblem}
          body={`${session.name} stops on ${computer || 'that computer'} and its tab closes there.`}
          confirmLabel="Close" onCancel={() => setClosing(false)} onConfirm={() => void close()} />
      )}
    </section>
  );
};
