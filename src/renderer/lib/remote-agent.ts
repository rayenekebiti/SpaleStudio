import type { TerminalSession } from '../../shared/types';
import type { ChatModelChoice } from '../../shared/chat-types';
import { agentDisplayName } from '../../shared/agent-clis';
import { agentSessions } from './remote-sessions';
import { useSshLaunchStore } from './ssh-launch';
import { terminalRemote, useTerminalRemoteStore } from '../stores/terminal-remote-store';
import { useAgentLaunchStore } from './agent-launch';
import { useSwarmStore } from '../stores/swarm-store';
import { useCliCapsStore } from '../stores/cli-caps-store';
import { askCliDefaults, cliDefaults } from './cli-defaults';
import { useAgentScreenStore } from './agent-screen';
import { modelKeysAt } from './setting-keys';
import { terminalArchiveId } from './terminal-io';
import { modelInUse } from '../components/terminal/tile-chat-items';
import {
  changeTileModel, openTileModelPicker, pickTileModel, sendTileModel, settleTileModel, swarmAgentIn, tileModelAgent, tileModelChoice,
  tileModelKey, tileModelPlace, tileModelState, tileModelSupported, type TileModelChoice, type TileModelWhere,
} from '../components/terminal/tile-model';
import { accountChoices, pickAccount, useCliAccountsStore, type AccountCli } from '../stores/cli-accounts-store';
import { readCliSlashCommands, slashRowsFor } from './cli-slash-commands';
import { sendToRemote } from './ssh-upload';
import { formatPathsForTerminal } from './dropped-paths';
import { spot, type ProjectFolder } from './remote-files';
import { ATTACH_MOST_BYTES, ATTACH_PART_BYTES, attachmentName, rawBytes } from './attachment-name';

// The chat face of an agent, for a client outside the window (`agent.*` in docs/protocol.md): the chips its tile
// shows (model, effort, account), the "/" list of its composer, and files sent to it. Each answers from the code
// the tile's chat uses (tile-model.tsx, cli-slash-commands.ts, cli-accounts-store.ts), so the answer is what the
// window shows for the same agent.

type Params = Record<string, unknown>;
type Method = (p: Params, conn: number) => Promise<unknown> | unknown;

/** A row of a chip's list. */
export interface AgentChoice { id: string; label: string; detail?: string; isDefault?: true }
export interface AgentModelChoice extends AgentChoice { efforts: AgentChoice[] }
/** An account by name only: what it is called, and whether it is the default for new agents. Never a key or a login. */
export interface AgentAccount { id: string; name: string; kind: 'login' | 'apiKey'; isDefault: boolean }
/** `agent.chips`: what the agent's tile shows in its model, effort and account chips, and what they offer. */
export interface AgentChips {
  cli: string;
  supported: boolean;
  picker: boolean;
  queued: boolean;
  model: string;
  effort: string;
  models: AgentModelChoice[];
  efforts: AgentChoice[];
  account: { chosen: string; accounts: AgentAccount[] } | null;
}
/** `agent.pick`: the chips after the pick; `terminal` when the CLI's own list was opened in its terminal now. */
export interface AgentPicked extends AgentChips { terminal: boolean }
export interface AgentCommandRow { id: string; title: string; name?: string; detail?: string; hint?: string; aliases?: string[]; insert?: string; shows?: 'terminal' | 'picker' }
/** `agent.commands`: the "/" list of the agent's composer, for its CLI. */
export interface AgentCommands { cli: string; rows: AgentCommandRow[] }
/** `agent.attach`: a part arrived (`upload` names the file for its next part), or the whole file was kept. */
export type AgentAttached = { upload: string; received: number } | { path: string; insert: string; there: boolean; name: string; size: number };

const str = (value: unknown, most = 20_000): string => (typeof value === 'string' ? value.slice(0, most) : '');
const sleep = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });

const CAPS_WAIT_MS = 2_500;
const DEFAULTS_WAIT_MS = 2_000;
const DEFAULTS_AGAIN_MS = 60_000;
const waitedAt = new Map<string, number>();
const COMMANDS_WAIT_MS = 4_000;
const SEND_WAIT_MS = 15_000;
const QUEUE_TICK_MS = 1_000;

const ATTACH_OPEN_MOST = 8;
const ATTACH_STALE_MS = 120_000;
const ATTACH_FOLDER = '.spale/web-files';
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

interface Agent { session: TerminalSession; where: TileModelWhere & { archive: string | null | undefined }; key: string; local: boolean }

function agentOf(sessionId: unknown): Agent {
  const session = agentSessions.named(sessionId);
  if (agentSessions.kind(session) !== 'agent') throw new Error('That session is a terminal, not an agent.');
  const remoteCli = useSshLaunchStore.getState().cliBySession[session.id];
  const remote = useTerminalRemoteStore.getState().byId[session.id];
  const launches = useAgentLaunchStore.getState();
  const launch = remote || remoteCli ? launches.there[session.id] : launches.here[session.id];
  const archive = terminalArchiveId(session.id) ?? session.archiveId;
  const where = tileModelAgent(session, { archive, remoteCli, remote, launch, swarmAgent: swarmAgentIn(useSwarmStore.getState().swarms, session.id) });
  // A tile with no archive keeps its picks to itself; a pick made from outside is kept for that agent alone.
  return { session, where, key: tileModelKey(where.cli, archive) || `\u0002remote:${where.cli}:${session.id}`, local: !remote && !remoteCli };
}

/** What the agent's own conversation says it ran on, as far as it has been read. */
function inUseOf(agent: Agent) {
  const messages = agentSessions.messages(agent.session, agent.where.cli);
  return messages ? modelInUse(messages, agent.where.launch?.started) : null;
}

async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([work, sleep(ms).then(() => undefined)]);
}

/** The chips as the tile shows them now, after what they stand on was read again where it is read. */
async function choiceOf(agent: Agent, read = true): Promise<TileModelChoice> {
  const { cli, cwd = '' } = agent.where;
  if (tileModelSupported(cli)) {
    const caps = useCliCapsStore.getState();
    if (!caps.caps[cli]) await within(caps.ensureLoaded(cli, CAPS_WAIT_MS), CAPS_WAIT_MS);
    else caps.ensure(cli);
  }
  const { place, readable } = tileModelPlace(agent.where);
  if (readable) {
    askCliDefaults(cli, cwd, place);
    // The first look waits a moment for what the CLI has saved; a place that does not answer is not waited for again soon.
    const key = `${cli}\u0000${cwd}\u0000${JSON.stringify(place)}`;
    if (Date.now() - (waitedAt.get(key) ?? -Infinity) > DEFAULTS_AGAIN_MS) {
      waitedAt.set(key, Date.now());
      for (let waited = 0; !cliDefaults(cli, cwd, place) && waited < DEFAULTS_WAIT_MS; waited += 100) await sleep(100);
    }
  }
  if (read) await agentSessions.read(agent.session).catch(() => undefined);
  const inUse = inUseOf(agent);
  settleTileModel(agent.key, inUse?.at ?? '');
  return tileModelChoice({
    cli, apart: !!agent.where.apart, caps: useCliCapsStore.getState().caps[cli], defaults: readable ? cliDefaults(cli, cwd, place) : null, inUse,
    screen: useAgentScreenStore.getState().byId[agent.session.id], modelKeys: modelKeysAt(agent.session.id), launch: agent.where.launch,
    override: tileModelState(agent.key).override,
  });
}

const level = (one: { id: string; label: string; detail?: string; isDefault?: boolean }): AgentChoice => ({
  id: one.id, label: one.label, ...(one.detail ? { detail: one.detail } : {}), ...(one.isDefault ? { isDefault: true as const } : {}),
});
const modelRow = (one: ChatModelChoice): AgentModelChoice => ({ ...level(one), efforts: one.efforts.map(level) });

/** The account chip of a tile, by name only: it runs on the account of its archive's scope. */
async function accountOf(cli: string, scope: string | undefined): Promise<AgentChips['account']> {
  if (cli !== 'claude' && cli !== 'codex') return null;
  const store = useCliAccountsStore.getState();
  if (!store.loaded) await store.load().catch(() => undefined);
  const now = useCliAccountsStore.getState();
  return now.loaded ? accountChoices(now, cli as AccountCli, scope) : null;
}

async function chipsOf(agent: Agent, read = true): Promise<AgentChips> {
  const choice = await choiceOf(agent, read);
  return {
    cli: agent.where.cli,
    supported: choice.supported,
    picker: choice.picker,
    queued: tileModelState(agent.key).queue.length > 0,
    model: choice.model,
    effort: choice.effort,
    models: choice.models.map(modelRow),
    efforts: choice.efforts.map(level),
    account: await accountOf(agent.where.cli, agent.where.archive ?? undefined),
  };
}

// A change picked from outside the window waits, as one picked in a chip does, until the agent is free; while the
// agent's tile is open its chips send it, else this does.
const waiting = new Map<string, string>();
let ticker: ReturnType<typeof setInterval> | null = null;

function trySend(agent: Agent): Promise<{ sent: boolean; shown: boolean; error?: string }> {
  const state = agentSessions.state(agent.session);
  if (state !== 'idle') return Promise.resolve({ sent: false, shown: false });
  return new Promise((resolve) => {
    let shown = false;
    const started = sendTileModel(agent.key, agent.where.cli, (text) => agentSessions.command(agent.session, text), () => inUseOf(agent)?.at ?? '', {
      shown: () => { shown = true; },
      sent: () => resolve({ sent: true, shown }),
      failed: (error) => resolve({ sent: false, shown: false, error }),
    });
    if (!started) resolve({ sent: false, shown: false });
  });
}

function tick(): void {
  for (const [key, sessionId] of [...waiting]) {
    if (!tileModelState(key).queue.length) { waiting.delete(key); continue; }
    let agent: Agent;
    try { agent = agentOf(sessionId); } catch { waiting.delete(key); changeTileModel(key, () => ({ queue: [], override: null })); continue; }
    void trySend(agent);
  }
  if (!waiting.size && ticker) { clearInterval(ticker); ticker = null; }
}

function keepSending(agent: Agent): void {
  waiting.set(agent.key, agent.session.id);
  if (!ticker) ticker = setInterval(tick, QUEUE_TICK_MS);
}

// ------------------------------------------------------------------------------------------------- attachments

interface Upload { conn: number; sessionId: string; name: string; parts: number; next: number; data: string[]; bytes: number; at: number }
const uploads = new Map<string, Upload>();

async function keepFile(agent: Agent, folderOf: (value: unknown) => Promise<ProjectFolder>, name: string, data: string): Promise<{ path: string; insert: string; there: boolean }> {
  let folder: ProjectFolder;
  try { folder = await folderOf(agent.session.cwd ?? ''); } catch { throw new Error('Files can be sent only to an agent that works in a project folder SpaleStudio knows.'); }
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const ignore = await spot(folder, `${ATTACH_FOLDER}/.gitignore`);
  const at = await spot(folder, `${ATTACH_FOLDER}/${id}/${attachmentName(name)}`);
  if (at.exists) throw new Error('The file could not be kept: a file of that name is already there.');
  const app = window.spalestudio;
  if (!ignore.exists) {
    // Git leaves these copies alone, as it does SpaleChat's in .spale/chat-files.
    const made = await app.fsWriteFileBase64(ignore.abs, 'Kgo=');
    if (!made?.success) throw new Error(made?.error || 'The file was not written.');
  }
  const written = await app.fsWriteFileBase64(at.abs, data);
  if (!written?.success) throw new Error(written?.error || 'The file was not written.');
  // An agent over ssh gets the file on its own computer, sent there the way the window sends a file dropped on its terminal.
  if (terminalRemote(agent.session.id)) {
    const [there] = await sendToRemote(agent.session.id, [at.abs]);
    if (!there) throw new Error('The file did not reach the other computer.');
    return { path: there, insert: formatPathsForTerminal([there]), there: true };
  }
  return { path: at.abs, insert: formatPathsForTerminal([at.abs]), there: false };
}

function dropStale(): void {
  const now = Date.now();
  for (const [id, upload] of uploads) if (now - upload.at > ATTACH_STALE_MS) uploads.delete(id);
}

export function remoteAgentMethods(helpers: { folder: (value: unknown) => Promise<ProjectFolder> }): Record<string, Method> {
  return {
    'agent.chips': async (p): Promise<AgentChips> => chipsOf(agentOf(p.sessionId)),

    'agent.pick': async (p): Promise<AgentPicked> => {
      const agent = agentOf(p.sessionId);
      const chip = str(p.chip, 20);
      if (agentSessions.state(agent.session) === 'ended') throw new Error('That session has ended.');
      if (chip === 'account') {
        const cli = agent.where.cli;
        const account = await accountOf(cli, agent.where.archive ?? undefined);
        if (!account) throw new Error(`${agentDisplayName(cli)} has no accounts to choose from in SpaleStudio.`);
        const id = str(p.id, 200);
        if (!account.accounts.some((one) => one.id === id)) throw new Error('That account is not in the list agent.chips gives.');
        await pickAccount(useCliAccountsStore.getState(), cli as AccountCli, agent.where.archive ?? undefined, id);
        return { ...(await chipsOf(agent, false)), terminal: false };
      }
      if (chip !== 'model' && chip !== 'effort') throw new Error('chip is "model", "effort" or "account".');
      const choice = await choiceOf(agent);
      if (!choice.supported) throw new Error(`The model of ${agentDisplayName(agent.where.cli)} is not chosen from SpaleStudio.`);
      const answered = inUseOf(agent)?.at ?? '';
      if (choice.picker) changeTileModel(agent.key, (current) => openTileModelPicker(current, agent.where.cli, chip, answered));
      else {
        const id = str(p.id, 200).trim();
        const listed = chip === 'model' ? [choice.model, ...choice.models.map((one) => one.id)] : choice.efforts.map((one) => one.id);
        if (!id || !listed.includes(id)) throw new Error(chip === 'model' ? 'That model is not in the list agent.chips gives.' : 'That level is not in the list agent.chips gives.');
        changeTileModel(agent.key, (current) => pickTileModel(current, agent.where.cli, choice, chip, id, answered));
      }
      let terminal = false;
      if (tileModelState(agent.key).queue.length) {
        const result = await within(trySend(agent), SEND_WAIT_MS);
        if (result?.error) throw new Error(result.error);
        terminal = !!result?.shown;
        if (tileModelState(agent.key).queue.length) keepSending(agent);
      }
      return { ...(await chipsOf(agent, false)), terminal };
    },

    'agent.commands': async (p): Promise<AgentCommands> => {
      const agent = agentOf(p.sessionId);
      const { cli, cwd = '' } = agent.where;
      if (agent.local) await within(readCliSlashCommands(cli, cwd), COMMANDS_WAIT_MS);
      // The rows of the CLI as the tile's composer gets them; `/model` and `/effort` open the chips there, which a
      // client with chips does the same way (tileSlashRows).
      const rows = slashRowsFor([{ cli, cwd, local: agent.local }]);
      return {
        cli,
        rows: rows.map((row) => ({
          id: row.id, title: row.title, ...(row.name ? { name: row.name } : {}), ...(row.detail ? { detail: row.detail } : {}), ...(row.hint ? { hint: row.hint } : {}),
          ...(row.aliases?.length ? { aliases: [...row.aliases] } : {}), ...(row.insert ? { insert: row.insert } : {}), ...(row.shows ? { shows: row.shows } : {}),
        })),
      };
    },

    'agent.attach': async (p, conn): Promise<AgentAttached> => {
      dropStale();
      // An empty file is one empty part. Nothing is cut short here: a part longer than one may be is refused whole.
      if (typeof p.data !== 'string') throw new Error('data is the file in base64.');
      if (p.data.length > ATTACH_PART_BYTES / 3 * 4) throw new Error('A part of a file is at most 2097150 bytes.');
      const data = p.data;
      if (data.length % 4 || !BASE64.test(data)) throw new Error('data is the file in base64.');
      const parts = p.parts === undefined ? 1 : Number(p.parts);
      const part = p.part === undefined ? 0 : Number(p.part);
      const most = Math.ceil(ATTACH_MOST_BYTES / ATTACH_PART_BYTES);
      if (!Number.isInteger(parts) || parts < 1 || parts > most || !Number.isInteger(part) || part < 0 || part >= parts) throw new Error('part and parts number the pieces of one file, from 0.');
      if (rawBytes(data) > ATTACH_PART_BYTES) throw new Error('A part of a file is at most 2097150 bytes.');
      if (part < parts - 1 && (rawBytes(data) !== ATTACH_PART_BYTES)) throw new Error('Every part of a file but its last is 2097150 bytes.');
      let upload: Upload;
      let uploadId = str(p.upload, 64);
      if (part === 0) {
        const agent = agentOf(p.sessionId);
        if (agentSessions.state(agent.session) === 'ended') throw new Error('That session has ended.');
        const name = str(p.name, 300).trim();
        if (!name) throw new Error('Give the file a name.');
        if (uploads.size >= ATTACH_OPEN_MOST) throw new Error('Too many files are on their way at once. Send them one after another.');
        upload = { conn, sessionId: agent.session.id, name, parts, next: 0, data: [], bytes: 0, at: Date.now() };
        uploadId = crypto.randomUUID();
        uploads.set(uploadId, upload);
      } else {
        const found = uploads.get(uploadId);
        if (!found || found.conn !== conn || found.sessionId !== str(p.sessionId, 200)) throw new Error('That file is not on its way any more. Send it again.');
        upload = found;
      }
      if (part !== upload.next || parts !== upload.parts) { uploads.delete(uploadId); throw new Error('The parts of that file came out of order. Send it again.'); }
      upload.data.push(data);
      upload.bytes += rawBytes(data);
      upload.next += 1;
      upload.at = Date.now();
      if (upload.bytes > ATTACH_MOST_BYTES) { uploads.delete(uploadId); throw new Error('Each attachment must be 20 MiB or smaller.'); }
      if (upload.next < upload.parts) return { upload: uploadId, received: upload.next };
      uploads.delete(uploadId);
      const agent = agentOf(upload.sessionId);
      const kept = await keepFile(agent, helpers.folder, upload.name, upload.data.join(''));
      return { ...kept, name: upload.name, size: upload.bytes };
    },
  };
}
