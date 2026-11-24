export interface ClosePrompt {
  title: string;
  body: string;
  confirmLabel: string;
}

export function swarmClosePrompt(live: number): ClosePrompt | null {
  if (live <= 0) return null;
  return {
    title: 'Close swarm',
    body: `Stop ${live} ${live === 1 ? 'agent' : 'agents'} and close this swarm? Their terminals end. The swarm is kept, and opening it again starts from what it saved.`,
    confirmLabel: 'Stop and close',
  };
}

export function terminalClosePrompt(name: string, busy: boolean | null): ClosePrompt | null {
  if (busy === false) return null;
  const what = name.trim() || 'This terminal';
  return {
    title: 'Close terminal',
    body: busy === true
      ? `Something is still running in ${what}. Closing the terminal ends it.`
      : `${what} may still have something running in it. Closing the terminal ends it.`,
    confirmLabel: 'Close',
  };
}

export function spaceClosePrompt(name: string, terminals: number, agents: number): ClosePrompt | null {
  if (terminals <= 0) return null;
  const what = name.trim() || 'this SpaleSpace';
  const one = terminals === 1;
  const held = agents > 0
    ? `${terminals} ${one ? 'shell' : 'shells'}, ${agents} of them ${agents === 1 ? 'an agent' : 'agents'}`
    : `${terminals} ${one ? 'shell' : 'shells'}`;
  return {
    title: 'Close SpaleSpace',
    body: `Close ${what}? It holds ${held}, and ${one ? 'it ends' : 'all of them end'}. The saved SpaleSpace is kept — opening it again starts from what it saved.`,
    confirmLabel: 'Close and stop',
  };
}

export function closeViewLabel(label: string, what?: string): string {
  if (what === 'space-setup') return 'Stop setting up this SpaleSpace';
  if (what === 'right-panel') return 'Hide right panel';
  return `Close ${label.trim() || 'this'}`;
}
