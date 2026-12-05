import React, { useCallback, useEffect, useState } from 'react';
import { FolderOpen, Loader, Pencil } from 'lucide-react';
import { useSuppressNativeOverlay } from '../browser/browser-store';
import { useAgentsStore } from '../../stores/agents-store';
import { useToastStore } from '../../stores/toast-store';
import { AgentMark, AGENT_MARKS, DEFAULT_AGENT_MARK } from '../agents/AgentAvatar';
import { pickFolder } from '../common/FolderPicker';
import type { Agent } from '../../../shared/types';


export interface AgentProfileModalProps {
  agent: Agent | null;
  onClose: () => void;
  onSaved?: (agent: Agent) => void;
}

export const AgentProfileModal: React.FC<AgentProfileModalProps> = ({ agent, onClose, onSaved }) => {
  const { updateAgent } = useAgentsStore();
  const { addToast } = useToastStore();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [prompt, setPrompt] = useState('');
  const [mark, setMark] = useState<string>(DEFAULT_AGENT_MARK);
  const [cwd, setCwd] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!agent) return;
    setName(agent.name || '');
    setDescription(agent.description || '');
    setPrompt(agent.systemPrompt || '');
    setMark(agent.avatar || DEFAULT_AGENT_MARK);
    setCwd(agent.lastCwd || '');
    setSaving(false);
  }, [agent]);

  const browse = useCallback(async () => {
    const dir = await pickFolder({ title: 'Working directory', startIn: cwd || undefined, key: 'terminalCwd' });
    if (dir) setCwd(dir);
  }, [cwd]);

  const save = useCallback(async () => {
    if (!agent || !name.trim() || saving) return;
    setSaving(true);
    try {
      await updateAgent(agent.id, {
        name: name.trim(),
        description: description.trim(),
        systemPrompt: prompt.trim(),
        avatar: mark,
        lastCwd: cwd || agent.lastCwd || undefined,
      } as Partial<Agent>);
      const updated: Agent = {
        ...agent,
        name: name.trim(),
        description: description.trim(),
        systemPrompt: prompt.trim(),
        avatar: mark,
        lastCwd: cwd || agent.lastCwd,
        updatedAt: new Date().toISOString(),
      };
      onSaved?.(updated);
      addToast('success', `Agent "${updated.name}" updated`);
      onClose();
    } catch (err) {
      console.error('[SpaleStudio] could not save the agent profile:', err);
      addToast('error', `Failed to update agent: ${(err as Error)?.message || 'Unknown error'}`);
    } finally {
      setSaving(false);
    }
  }, [agent, name, description, prompt, mark, cwd, saving, updateAgent, onSaved, onClose, addToast]);

  const onKey = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Enter' || e.shiftKey) return;
    if ((e.target as HTMLElement).tagName === 'TEXTAREA') return;
    if (name.trim()) void save();
  }, [name, save, onClose]);

  useSuppressNativeOverlay(!!agent);
  if (!agent) return null;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="ntd-modal animate-scale-in" onClick={(e) => e.stopPropagation()} onKeyDown={onKey} role="dialog" aria-label="Edit agent">
        <div className="ntd-header">
          <div className="ntd-edit-title"><Pencil size={14} /> Edit agent</div>
        </div>

        <div className="ntd-body">
          <div className="ntd-section">
            <div className="ntd-section-label">Name</div>
            <div className="ntd-agent-name-row">
              <div className="ntd-avatar-selected"><AgentMark mark={mark} size={22} /></div>
              <input
                className="ntd-input" value={name} autoFocus
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Frontend Helper, Debug Bot…"
                aria-label="Name"
              />
            </div>
          </div>

          <div className="ntd-section">
            <div className="ntd-section-label">Mark</div>
            <div className="ntd-avatar-grid">
              {AGENT_MARKS.map((m) => (
                <button
                  key={m} type="button"
                  className={`ntd-avatar-btn ${mark === m ? 'active' : ''}`}
                  onClick={() => setMark(m)}
                  title={m} aria-label={`Mark: ${m}`} aria-pressed={mark === m}
                >
                  <AgentMark mark={m} size={20} />
                </button>
              ))}
            </div>
          </div>

          <div className="ntd-section">
            <div className="ntd-section-label">Description <span className="ntd-optional">optional</span></div>
            <input
              className="ntd-input" value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What does this agent do?"
              aria-label="Description"
            />
          </div>

          <div className="ntd-section">
            <div className="ntd-section-label">System prompt <span className="ntd-optional">optional</span></div>
            <textarea
              className="ntd-input ntd-textarea" value={prompt} rows={4}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="You are a helpful assistant specialised in…"
              aria-label="System prompt"
            />
          </div>

          <div className="ntd-section">
            <div className="ntd-section-label">Working directory</div>
            <div className="ntd-path-input-row">
              <input
                className="ntd-input ntd-input-mono" value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                placeholder="Where this agent starts…"
                aria-label="Working directory"
              />
              <button type="button" className="ntd-browse-btn" onClick={() => void browse()}>
                <FolderOpen size={14} /> Browse
              </button>
            </div>
          </div>
        </div>

        <div className="ntd-footer">
          <button type="button" className="ntd-btn ntd-btn-cancel" onClick={onClose}>Cancel</button>
          <button
            type="button" className="ntd-btn ntd-btn-create"
            onClick={() => void save()} disabled={!name.trim() || saving}
          >
            {saving ? <Loader size={14} className="agent-spinner" /> : <Pencil size={14} />}
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  );
};
