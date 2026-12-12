import React, { useEffect, useState } from 'react';
import { ArrowLeft, Play } from 'lucide-react';
import { reason } from './link';
import { closeOpen, openAgent, useWeb, webCall } from './store';

// Starts an agent or a terminal on that computer (create.options, then session.create), in a project or a folder it
// knows. It opens there the way a new tab opens there: in the workspace on its screen.

interface CreateOptions { folders: string[]; clis: Array<{ id: string; name: string }>; shells: Array<{ id: string; label: string; default?: boolean }> }

export const NewAgent: React.FC<{ workspaceId: string | null; computer: string }> = ({ workspaceId, computer }) => {
  const workspace = useWeb((s) => (workspaceId ? s.workspaces.find((w) => w.id === workspaceId) ?? null : null));
  const [options, setOptions] = useState<CreateOptions | null>(null);
  const [problem, setProblem] = useState('');
  const [kind, setKind] = useState<'agent' | 'terminal'>('agent');
  const [cli, setCli] = useState('');
  const [shell, setShell] = useState('');
  const [folder, setFolder] = useState(workspace?.path ?? '');
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    let live = true;
    webCall<CreateOptions>('create.options').then((answer) => {
      if (!live) return;
      setOptions(answer);
      setCli((now) => now || answer?.clis?.[0]?.id || '');
      setShell((now) => now || answer?.shells?.find((s) => s.default)?.id || answer?.shells?.[0]?.id || '');
      setFolder((now) => now || answer?.folders?.[0] || '');
    }, (failure) => { if (live) setProblem(reason(failure)); });
    return () => { live = false; };
  }, []);

  const start = async () => {
    if (starting) return;
    if (kind === 'agent' && !cli) { setProblem('Pick an agent.'); return; }
    setStarting(true); setProblem('');
    try {
      const answer = await webCall<{ sessionId: string }>('session.create', {
        kind, cwd: folder.trim(),
        ...(kind === 'agent' ? { cli } : shell ? { shell } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(kind === 'agent' && prompt.trim() ? { prompt: prompt.trim() } : {}),
      });
      if (answer?.sessionId) openAgent(answer.sessionId, kind === 'agent' ? 'conversation' : 'terminal');
    } catch (failure) {
      setProblem(reason(failure));
    } finally {
      setStarting(false);
    }
  };

  const folders = [...new Set([workspace?.path, ...(options?.folders ?? [])].filter((path): path is string => !!path))];
  return (
    <section className="web-new" aria-label="New agent">
      <div className="web-toolbar web-agent-head">
        <button type="button" className="web-icon web-back" aria-label="Back to the agents" onClick={closeOpen}><ArrowLeft size={15} aria-hidden="true" /></button>
        <h2>{workspace ? `New in ${workspace.name}` : 'New agent'}</h2>
      </div>
      <form className="web-form" onSubmit={(event) => { event.preventDefault(); void start(); }}>
        <div className="web-segment" role="radiogroup" aria-label="What to start">
          <button type="button" role="radio" aria-checked={kind === 'agent'} className={kind === 'agent' ? 'is-on' : ''} onClick={() => setKind('agent')}>Agent</button>
          <button type="button" role="radio" aria-checked={kind === 'terminal'} className={kind === 'terminal' ? 'is-on' : ''} onClick={() => setKind('terminal')}>Terminal</button>
        </div>
        {kind === 'agent' ? (
          <label className="web-field"><span>Agent</span>
            <select className="web-input" value={cli} onChange={(event) => setCli(event.target.value)} disabled={!options}>
              {(options?.clis ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        ) : (
          <label className="web-field"><span>Shell</span>
            <select className="web-input" value={shell} onChange={(event) => setShell(event.target.value)} disabled={!options}>
              {(options?.shells ?? []).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
        )}
        <label className="web-field"><span>Folder</span>
          <input className="web-input" list="web-new-folders" value={folder} onChange={(event) => setFolder(event.target.value)}
            placeholder={`A folder on ${computer || 'that computer'}`} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
          <datalist id="web-new-folders">{folders.map((path) => <option key={path} value={path} />)}</datalist>
        </label>
        <label className="web-field"><span>Name</span>
          <input className="web-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="Optional" maxLength={80} />
        </label>
        {kind === 'agent' && (
          <label className="web-field"><span>First message</span>
            <textarea className="web-input" rows={4} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Optional: what the agent starts on" />
          </label>
        )}
        {problem && <p className="web-problem" role="alert">{problem}</p>}
        <div className="web-row">
          <button type="submit" className="web-button is-primary" disabled={starting || !options}><Play size={13} aria-hidden="true" />{starting ? 'Starting…' : 'Start'}</button>
          <span className="web-quiet">{`It opens in SpaleStudio on ${computer || 'that computer'} too.`}</span>
        </div>
      </form>
    </section>
  );
};
