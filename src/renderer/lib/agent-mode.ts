import { getAgentCli } from '../../shared/agent-clis';
import type { TerminalSession } from '../../shared/types';
import { recentOutput } from './terminal-io';
import { writeTerminal } from './terminal-input';

export type AgentMode = 'on' | 'off' | 'unknown' | 'unsupported';

const REDRAW_MS = 350;

const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

function lastMatchIndex(text: string, re: RegExp): number {
  const scan = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = scan.exec(text)) !== null) {
    last = m.index;
    if (m.index === scan.lastIndex) scan.lastIndex++;
  }
  return last;
}

export function readAgentMode(sessionId: string, cliId?: string): AgentMode {
  const spec = getAgentCli(cliId)?.autoMode;
  if (!spec) return 'unsupported';
  const text = recentOutput(sessionId);
  if (!text) return 'unknown';

  const lastOn = lastMatchIndex(text, spec.onRe);
  const lastOff = lastMatchIndex(text, spec.offRe);
  if (lastOn === -1 && lastOff === -1) return 'unknown';
  return lastOn > lastOff ? 'on' : 'off';
}

export async function setAgentMode(
  sessionId: string,
  cliId: string | undefined,
  want: 'on' | 'off',
): Promise<AgentMode> {
  const spec = getAgentCli(cliId)?.autoMode;
  if (!spec) return 'unsupported';

  for (let press = 0; press < spec.maxCycles; press++) {
    const now = readAgentMode(sessionId, cliId);
    if (now === want) return now;
    if (now === 'unknown' && press > 0) return 'unknown';
    await writeTerminal(sessionId, spec.cycleKeys);
    await wait(REDRAW_MS);
  }

  return readAgentMode(sessionId, cliId) === want ? want : 'unknown';
}

export function supportsAgentMode(cliId?: string): boolean {
  return !!getAgentCli(cliId)?.autoMode;
}

/**
 * Whether a tile's agent runs in an automatic mode: bypass, or, for a CLI whose modes are cycled with keys
 * (Claude Code), also auto or accept edits, which the tile keeps as `permission` (`lib/agent-mode-memory.ts`).
 */
export function tileAutoOn(session: Pick<TerminalSession, 'cliId' | 'autoAccept' | 'permission'>): boolean {
  return !!session.autoAccept || (supportsAgentMode(session.cliId) && (session.permission === 'auto' || session.permission === 'edits'));
}
