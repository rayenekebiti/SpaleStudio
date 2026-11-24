import { prepareGovernedCommand, type GovernedCommandSession } from '../../../lib/resource-command';
import { prepareAgentCli, buildResourceProfile, resolvedShellCommand } from '../../../lib/resource-provider';
import type { Terminal } from '@xterm/xterm';
import type { TerminalSession } from '../../../../shared/types';
import { AGENT_CLI_BY_ID, agentCliName, stripAnsi } from '../../../../shared/agent-clis';
import { terminalInstances } from '../../../stores/terminal-store';
import { useSettingsStore } from '../../../stores/settings-store';
import { beginTerminalIO, attachTerminalSink, endTerminalIO } from '../../../lib/terminal-io';
import { knownCwd, refreshCwd } from './cwd-tracker';
import { joinPath, basenameOf } from './worktree-validate';
import {
  shellKindOf, chainFor, echoFor, pipeFileInto, doubleQuoteFor, quoteFor, shellPathFor,
  type ShellKind,
} from './shell-quote';
import {
  buildHandoffPrompt, isEmptyContext, sliceHandoff, tailScrollback,
  SHELL_START_FENCE, SHELL_END_FENCE, SCROLLBACK_ROWS,
  type CommandBlock, type HandoffContext,
} from './handoff-format';
import { writeTerminal } from '../../../lib/terminal-input';

export const HANDOFF_AGENTS: Array<{ id: string; name: string; bin: string }> = [
  { id: 'claude', name: 'Claude', bin: 'claude' },
  { id: 'codex', name: 'Codex', bin: 'codex' },
  { id: 'grok-build', name: 'Grok Build', bin: 'grok' },
  { id: 'kimi', name: 'Kimi Code', bin: 'kimi' },
  { id: 'antigravity', name: 'Antigravity', bin: 'agy' },
  { id: 'opencode', name: 'OpenCode', bin: 'opencode' },
  { id: 'cursor', name: 'Cursor', bin: 'cursor-agent' },
  { id: 'droid', name: 'Droid', bin: 'droid' },
  { id: 'copilot', name: 'Copilot', bin: 'copilot' },
];

export function normaliseAgentId(id: string): string {
  if (id === 'grok') return 'grok-build';
  return id;
}

export function agentLabel(id: string): string {
  const norm = normaliseAgentId(id);
  const renamed = agentCliName(norm);
  if (renamed && renamed !== AGENT_CLI_BY_ID[norm]?.name) return renamed;
  return HANDOFF_AGENTS.find((a) => a.id === norm)?.name
    ?? AGENT_CLI_BY_ID[norm]?.name
    ?? id;
}

const PROMPT_SETTLE_MS = 1500;
const INACTIVITY_MS = 60_000;
const HIDDEN_COLS = 500;
const HIDDEN_ROWS = 40;

export interface HandoffEvents {
  signal?: AbortSignal;
  onStatus: (text: string) => void;
  onChunk: (contentSoFar: string) => void;
}

export class HandoffError extends Error {}


async function historyBlocks(sessionId: string): Promise<CommandBlock[]> {
  try {
    const rows = (await window.spalestudio.getHistoryForTerminal(sessionId)) ?? [];
    return rows
      .filter((r) => (r.command ?? '').trim())
      .map((r) => ({ command: r.command.trim(), startedAt: r.timestamp }));
  } catch {
    return [];
  }
}

function scrollbackOf(term: Terminal | undefined): string {
  if (!term) return '';
  const buf = term.buffer.active;
  const from = Math.max(0, buf.length - SCROLLBACK_ROWS);
  const rows: string[] = [];
  for (let i = from; i < buf.length; i++) {
    rows.push(stripAnsi(buf.getLine(i)?.translateToString(true) ?? ''));
  }
  return tailScrollback(rows);
}

async function gitOf(cwd: string): Promise<{ gitBranch?: string; gitDirty?: boolean }> {
  try {
    const info = await window.spalestudio.systemGetInfo(cwd);
    if (info && typeof info === 'object') {
      return {
        gitBranch: info.gitBranch || undefined,
        gitDirty: typeof info.gitDirty === 'boolean' ? info.gitDirty : undefined,
      };
    }
  } catch { }
  return {};
}

export async function captureHandoffContext(session: TerminalSession): Promise<HandoffContext> {
  const cwd = await refreshCwd(session.id, true);
  const term = terminalInstances.get(session.id);
  const [blocks, git] = await Promise.all([historyBlocks(session.id), gitOf(cwd)]);
  const scrollback = scrollbackOf(term);
  const platform = typeof navigator !== 'undefined'
    ? `${navigator.platform || 'unknown'} · ${navigator.userAgent.includes('Windows') ? 'Windows' : navigator.userAgent}`
    : 'unknown';
  return {
    cwd,
    blocks,
    scrollback,
    hasShellIntegration: false,
    system: {
      platform,
      shell: basenameOf(session.shell || '') || 'default',
      ...git,
    },
    capturedAt: new Date(),
  };
}


const INSTRUCTION = (file: string) =>
  `Open ${file} and do exactly what it says. Reply with only the final answer it asks for.`;

export function handoffCommandLine(kind: ShellKind, agentId: string, cmd: string, file: string): string {
  const shown = shellPathFor(kind, file);
  const inline = doubleQuoteFor(kind, INSTRUCTION(shown));
  let run: string;
  switch (normaliseAgentId(agentId)) {
    case 'claude':
      run = pipeFileInto(kind, file, `${cmd} --print`);
      break;
    case 'codex':
      run = pipeFileInto(kind, file, `${cmd} exec --skip-git-repo-check -`);
      break;
    case 'grok-build':
      run = `${cmd} -p ${inline} --output-format plain`;
      break;
    case 'antigravity':
      run = `${cmd} -p ${inline}`;
      break;
    case 'opencode':
      run = `${cmd} run ${inline}`;
      break;
    case 'cursor':
      run = `${cmd} --print --trust ${inline}`;
      break;
    case 'droid':
      run = `${cmd} exec -f ${quoteFor(kind, shown)}`;
      break;
    case 'copilot':
      run = `${cmd} -s -p ${inline}`;
      break;
    case 'kimi':
      run = pipeFileInto(kind, file, `${cmd} --print`);
      break;
    default: throw new HandoffError('This provider has no captured handoff adapter.');
  }
  return chainFor(kind, [echoFor(kind, SHELL_START_FENCE), run, echoFor(kind, SHELL_END_FENCE)]);
}

function commandWord(bin: string): string {
  return bin;
}


function nowStamp(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
}

async function ensureFolder(dir: string, name: string): Promise<string> {
  const path = joinPath(dir, name);
  const st = await window.spalestudio.fsStat(path);
  if (st?.exists) return path;
  const made = await window.spalestudio.fsCreateFolder(dir, name);
  if (!made?.success) throw new HandoffError(made?.error || `Could not create ${path}`);
  return made.path || path;
}

async function promptFolderFor(cwd: string): Promise<string> {
  const st = cwd ? await window.spalestudio.fsStat(cwd).catch(() => null) : null;
  if (st?.exists && st.isDirectory) return ensureFolder(cwd, '.spalecontest');
  const home = (await window.spalestudio.getHomePath()) || '';
  if (!home) throw new HandoffError('Could not find a folder to write the handoff prompt to.');
  return ensureFolder(home, '.spalecontest');
}

export async function generateHandoff(
  session: TerminalSession,
  agentId: string,
  events: HandoffEvents,
): Promise<string> {
  const id = normaliseAgentId(agentId);
  const agent = HANDOFF_AGENTS.find((a) => a.id === id);
  const name = agent?.name ?? agentLabel(id);

  events.onStatus('Capturing session…');
  const ctx = await captureHandoffContext(session);
  if (isEmptyContext(ctx)) throw new HandoffError('This session is still empty. Run a command, then try again.');

  const res = await prepareAgentCli(id);
  if ('error' in res) {
    const hint = AGENT_CLI_BY_ID[id]?.installHint || 'see the CLI\'s documentation';
    throw new HandoffError(`${name} CLI could not be prepared (${res.error}). Install with: ${hint}`);
  }

  events.onStatus('Writing prompt…');
  const folder = await promptFolderFor(ctx.cwd);
  const promptFile = joinPath(folder, `handoff-prompt-${nowStamp()}.md`);
  const written = await window.spalestudio.fsWriteFile(promptFile, buildHandoffPrompt(ctx));
  if (!written?.success) throw new HandoffError(written?.error || 'Could not write the handoff prompt.');

  const paneKind = shellKindOf(session.shell);
  const defaultShell = useSettingsStore.getState().settings.terminal.defaultShell || '';
  const shell = paneKind === 'wsl' ? defaultShell : (session.shell || defaultShell);
  const kind = shellKindOf(shell);
  const hiddenCwd = paneKind === 'wsl' ? folder : ctx.cwd;
  const command = resolvedShellCommand(res, shell);
  const line = handoffCommandLine(kind, id, command, promptFile);

  let hidden: TerminalSession | null = null;
  let prepared: GovernedCommandSession | undefined;
  const cleanup = async () => {
    if (hidden) {
      endTerminalIO(hidden.id);
      await prepared?.close();
      hidden = null;
    }
    try { await window.spalestudio.fsDelete(promptFile); } catch { }
  };

  try {
    events.onStatus(`Starting ${name}…`);
    prepared = await prepareGovernedCommand({
      command: line,
      terminal: {
        cwd: hiddenCwd, name: 'Handoff - ' + name, shell: shell || undefined, background: true,
        resourceProfile: buildResourceProfile(id, res, hiddenCwd, 'handoff'),
      },
      provider: id, owner: 'handoff:' + session.id, priority: 'background', signal: events.signal,
      onQueued: reason => events.onStatus('Queued: ' + reason),
    });
    hidden = prepared.session;
    if (!hidden?.id) throw new HandoffError('Could not start a hidden terminal for the handoff.');
    const hid = hidden.id;

    const result = await new Promise<string>((resolve, reject) => {
      let raw = '';
      let settled = false;
      let commandStarted = false;
      const abort = () => finish(() => reject(new DOMException('Handoff cancelled', 'AbortError')));
      let watchdog: ReturnType<typeof setTimeout> | null = null;
      let lastContent = '';
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (watchdog) clearTimeout(watchdog);
        events.signal?.removeEventListener('abort', abort);
        fn();
      };
      const arm = () => {
        if (watchdog) clearTimeout(watchdog);
        watchdog = setTimeout(() => finish(() => reject(new HandoffError(
          `${name} is not responding. Check your API key and network connection.`,
        ))), INACTIVITY_MS);
      };

      const sink = {
        write: (data: string) => {
          if (settled) return;
          if (data.includes('\x1b[6n')) {
            writeTerminal(hid, `\x1b[${HIDDEN_ROWS};1R`);
          }
          if (commandStarted) arm();
          raw += data;
          if (raw.length > 4 * 1024 * 1024) { finish(() => reject(new HandoffError('Handoff output exceeded its preview budget. Check its terminal archive for captured output.'))); return; }
          const state = sliceHandoff(stripAnsi(raw));
          if (state.stage === 'streaming' && state.content !== lastContent) {
            lastContent = state.content;
            events.onChunk(state.content);
          } else if (state.stage === 'awaiting_content_start') {
            events.onStatus(`${name} is thinking…`);
          }
          if (state.stage === 'done') {
            const text = state.content || state.fallback;
            finish(() => (text
              ? resolve(text)
              : reject(new HandoffError(`${name} finished without producing a handoff.`))));
          }
        },
      };
      const epoch = beginTerminalIO(hid);
      attachTerminalSink(hid, sink as unknown as Terminal, epoch);
      events.signal?.addEventListener('abort', abort, { once: true });
      if (events.signal?.aborted) { abort(); return; }
      void prepared!.start(line, { cols: HIDDEN_COLS, rows: HIDDEN_ROWS, settleMs: PROMPT_SETTLE_MS })
        .then(() => { if (!settled) { commandStarted = true; events.onStatus('Running ' + name + '...'); arm(); } })
        .catch(error => finish(() => reject(error)));

    });

    return result;
  } finally {
    await cleanup();
  }
}

export function cwdForDisplay(session: TerminalSession): string {
  return knownCwd(session.id);
}
