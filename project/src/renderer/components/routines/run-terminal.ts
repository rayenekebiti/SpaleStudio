import { AGENT_CLI_BY_ID } from '../../../shared/agent-clis';
import { sessionHasOpenPrompt } from '../../lib/agent-gate';
import { awaitTerminalExecutionIntent, cancelTerminalExecutionIntent, createTerminalExecutionIntent } from '../../lib/resource-client';
import { startTerminalWithAdmission } from '../../lib/resource-command';
import { waitForAgentScreen } from '../../lib/swarm/launcher';
import { emitTerminalInput } from '../../lib/swarm/terminal-feed';
import { applyTerminalRuntimeSnapshots } from '../../lib/terminal-runtime';
import { useTerminalStore } from '../../stores/terminal-store';


const COLS = 120;
const ROWS = 40;

const IDENTIFY_TRIES = 12;
const IDENTIFY_WAIT_MS = 250;

const READY_SCREEN_CAP_MS = 15_000;

const sleep = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });

async function identifiedGeneration(sessionId: string): Promise<string | null> {
  const read = window.spalestudio.terminalRuntimeStates;
  if (!read) return null;
  for (let attempt = 0; attempt < IDENTIFY_TRIES; attempt += 1) {
    try { await applyTerminalRuntimeSnapshots(await read()); } catch { }
    const session = useTerminalStore.getState().sessions.find((s) => s.id === sessionId);
    if (session?.archiveId && session.runtimeState === 'agent') return session.archiveId;
    await sleep(IDENTIFY_WAIT_MS);
  }
  return null;
}

export async function startAgentTile(sessionId: string, cli: string): Promise<string | null> {
  await startTerminalWithAdmission(sessionId, COLS, ROWS);
  const agent = AGENT_CLI_BY_ID[cli];
  const readyMarkers = agent?.readyMarkers;
  await waitForAgentScreen(sessionId, { capMs: readyMarkers ? agent?.spawnGraceMs ?? READY_SCREEN_CAP_MS : undefined, readyMarkers });
  return identifiedGeneration(sessionId);
}

export async function typeAtAgent(sessionId: string, text: string, onSubmit?: () => void): Promise<'written' | 'skipped' | 'unknown'> {
  const intent = createTerminalExecutionIntent('paste', text);
  let submitting = false;
  try {
    const lease = await awaitTerminalExecutionIntent(sessionId, intent);
    if (sessionHasOpenPrompt(sessionId)) return 'skipped';
    if (await window.spalestudio.terminalExecutionPaste(sessionId, lease) !== true) return 'skipped';
    await sleep(text.length >= 1024 ? 2000 : 500);
    if (sessionHasOpenPrompt(sessionId)) return 'skipped';
    submitting = true;
    onSubmit?.();
    if (await window.spalestudio.terminalExecutionSubmit(sessionId, lease) !== true) return 'skipped';
    emitTerminalInput(sessionId, `${text}\r`);
    return 'written';
  } catch (error) {
    console.warn('[routines] the instruction was kept out of the terminal:', error);
    return submitting ? 'unknown' : 'skipped';
  } finally {
    await cancelTerminalExecutionIntent(sessionId, intent).catch(() => {});
  }
}
