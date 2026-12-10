import React, { useEffect, useRef } from 'react';
import { Plus, RotateCw } from 'lucide-react';
import { agentDisplayName } from '../shared/agent-clis';
import { tr } from '../renderer/lib/i18n-runtime';
import { leaf, projectGroups, stateWords } from './model';
import { linkWasBroken, openAgent, openNew, tryAgain, useWeb } from './store';
import { AgentView } from './AgentView';
import { NewAgent } from './NewAgent';

export const WebApp: React.FC = () => {
  const link = useWeb((s) => s.link);
  const info = useWeb((s) => s.info);
  const open = useWeb((s) => s.open);
  const seen = useRef(false);
  if (link.phase === 'ready') seen.current = true;
  const computer = link.computer || info?.computer || '';
  useEffect(() => { document.title = computer ? tr('SpaleStudio on {0}', computer) : 'SpaleStudio'; }, [computer]);

  if (link.phase === 'no-key') {
    return (
      <div className="web-gate" role="main">
        <h1>SpaleStudio</h1>
        {linkWasBroken() && <p className="web-gate-problem" role="alert">This link is not complete. Copy it again.</p>}
        <p>Open this page with the link from Settings in SpaleStudio on the computer you want to reach.</p>
      </div>
    );
  }
  if (link.phase === 'refused') {
    return (
      <div className="web-gate" role="main">
        <h1>SpaleStudio</h1>
        <p className="web-gate-problem" role="alert">{link.problem}</p>
        <p>Open the link from Settings in SpaleStudio again, or try once more.</p>
        <button type="button" className="web-button" onClick={tryAgain}><RotateCw size={13} aria-hidden="true" />Try again</button>
      </div>
    );
  }
  if (!seen.current) {
    return (
      <div className="web-gate" role="main">
        <h1>SpaleStudio</h1>
        <p role="status">{link.phase === 'lost' ? link.problem : 'Connecting to SpaleStudio…'}</p>
      </div>
    );
  }

  return (
    <div className={`web${open ? ' web--open' : ''}`}>
      <header className="web-bar">
        <strong>{computer ? `SpaleStudio on ${computer}` : 'SpaleStudio'}</strong>
        {info?.version && <span className="web-bar-quiet">{info.version}</span>}
      </header>
      {link.phase !== 'ready' && <p className="web-lost" role="status">{link.problem || 'Connection lost. Trying again.'}</p>}
      <div className="web-body">
        <aside className="web-side"><SessionList computer={computer} /></aside>
        <main className="web-main">
          {open?.kind === 'agent' && <AgentView key={open.id} id={open.id} computer={computer} />}
          {open?.kind === 'new' && <NewAgent key={open.workspaceId ?? ''} workspaceId={open.workspaceId} computer={computer} />}
          {!open && <p className="web-quiet web-pick">Pick an agent, or start a new one in a project.</p>}
        </main>
      </div>
    </div>
  );
};

const SessionList: React.FC<{ computer: string }> = ({ computer }) => {
  const workspaces = useWeb((s) => s.workspaces);
  const sessions = useWeb((s) => s.sessions);
  const listed = useWeb((s) => s.listed);
  const listError = useWeb((s) => s.listError);
  const open = useWeb((s) => s.open);
  const groups = projectGroups(workspaces, sessions);
  return (
    <nav className="web-projects" aria-label="Agents">
      <div className="web-side-head">
        <h2>Agents</h2>
        <button type="button" className="web-button" onClick={() => openNew(null)}><Plus size={13} aria-hidden="true" />New agent</button>
      </div>
      {!listed && <p className="web-quiet">{listError || 'Reading the agents…'}</p>}
      {listed && listError && <p className="web-problem" role="alert">{listError}</p>}
      {listed && !groups.length && <p className="web-quiet">{computer ? `No agent is open on ${computer}.` : 'No agent is open.'}</p>}
      {groups.map(({ workspace, sessions: own }) => (
        <section key={workspace.id} className="web-project" aria-label={workspace.name}>
          <header className="web-project-head">
            <span className="web-project-name" title={workspace.path ?? undefined}>{workspace.name}</span>
            {workspace.path && leaf(workspace.path) !== workspace.name && <span className="web-project-path">{leaf(workspace.path)}</span>}
            <span className="web-grow" />
            <button type="button" className="web-icon" aria-label={`New agent in ${workspace.name}`} title={`New agent in ${workspace.name}`} onClick={() => openNew(workspace.id)}>
              <Plus size={14} aria-hidden="true" />
            </button>
          </header>
          {!own.length && <p className="web-quiet web-project-empty">No agent here yet.</p>}
          <ul className="web-sessions">
            {own.map((session) => {
              const on = open?.kind === 'agent' && open.id === session.id;
              return (
                <li key={session.id}>
                  <button type="button" className={`web-session${on ? ' is-on' : ''}`} aria-current={on || undefined} onClick={() => openAgent(session.id)}>
                    <span className="web-session-top">
                      <strong>{session.name}</strong>
                      <span className={`web-state is-${session.state}`}>{stateWords(session)}</span>
                    </span>
                    <span className="web-session-meta">{[session.cliId ? agentDisplayName(session.cliId) : session.kind === 'terminal' ? 'Terminal' : '', session.cwd ? leaf(session.cwd) : ''].filter(Boolean).join(' · ')}</span>
                    {session.state === 'asking' && session.question && <span className="web-session-ask">{session.question}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </nav>
  );
};
