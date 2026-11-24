import { AGENT_CLIS } from '../../shared/agent-clis';
import { useToastStore } from '../stores/toast-store';
import type { AgentSecretAnswer, AgentSecretRequest, AgentSecretSnapshot } from '../../shared/agent-secret-types';

export interface AgentSecretView extends AgentSecretSnapshot { busy: boolean; error: string }

let view: AgentSecretView = { requests: [], saved: [], busy: false, error: '' };
const listeners = new Set<() => void>();
let reading: Promise<void> | null = null;
let readAgain = false;

const READ_FAILED = 'The request could not be read. Try again.';

function set(patch: Partial<AgentSecretView>) {
  view = { ...view, ...patch };
  listeners.forEach(fn => fn());
}

export const agentSecretSubscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const agentSecretView = () => view;

export function clearAgentSecretError() {
  if (view.error) set({ error: '' });
}

function sameFirstCard(next: AgentSecretRequest[]) {
  return next[0]?.id === view.requests[0]?.id;
}

export function loadAgentSecrets(): Promise<void> {
  if (!window.spalestudio.agentSecretPending) return Promise.resolve();
  if (reading) { readAgain = true; return reading; }
  reading = (async () => {
    do {
      readAgain = false;
      try {
        const snapshot = await window.spalestudio.agentSecretPending!();
        if (!snapshot || !Array.isArray(snapshot.requests) || !Array.isArray(snapshot.saved)) continue;
        const over = !sameFirstCard(snapshot.requests) || view.error === READ_FAILED;
        set({ requests: snapshot.requests, saved: snapshot.saved, ...(over ? { error: '' } : {}) });
      } catch {
        set({ error: READ_FAILED });
      }
    } while (readAgain);
  })().finally(() => { reading = null; });
  return reading;
}

export async function answerAgentSecret(id: string, answer: AgentSecretAnswer): Promise<boolean> {
  if (view.busy || !window.spalestudio.agentSecretAnswer) return false;
  set({ busy: true, error: '' });
  try {
    const result = await window.spalestudio.agentSecretAnswer(id, answer);
    if (!result?.ok) { set({ error: result?.error || 'That answer did not go through. Try again.' }); return false; }
    if (result.kept === false) useToastStore.getState().addToast('info', 'The agent has it, but it could not be saved for next time.');
    return true;
  } catch {
    set({ error: 'That answer did not go through. Try again.' });
    return false;
  } finally {
    set({ busy: false });
    await loadAgentSecrets();
  }
}

export async function forgetAgentSecret(name: string): Promise<void> {
  if (view.busy || !window.spalestudio.agentSecretForget) return;
  const result = await window.spalestudio.agentSecretForget(name).catch(() => null);
  if (!result?.ok) set({ error: result?.error || 'That key could not be removed.' });
  await loadAgentSecrets();
}

export function askerName(request: Pick<AgentSecretRequest, 'agent' | 'cli'>): string {
  const product = AGENT_CLIS.find(cli => cli.id === request.cli)?.name ?? request.cli;
  const agent = request.agent.trim();
  if (!agent) return product || 'An agent';
  return product && product.toLowerCase() !== agent.toLowerCase() ? `${agent} (${product})` : agent;
}
