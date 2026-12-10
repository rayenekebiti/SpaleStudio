# Rules for agents working on SpaleStudio

The owner's rules for anyone, person or agent, who changes this code. They are few on purpose.

## A change to one agent GUI goes into every agent GUI

"GUI" in this rule does **not** mean the whole interface of the app. It means the **chat face of an agent**: the
place where a person reads an agent's conversation and writes to it, as opposed to that agent's terminal.
SpaleStudio shows an agent this way in several places, and all of them must behave the same.

The places, every time:

| Where the person sees it | Code (under `src/renderer/components/`) |
| --- | --- |
| A tile's chat in a SpaleSpace | `terminal/TileChat.tsx`, questions in `terminal/TileAsk.tsx` |
| "All in chat": the chat tabs and their group room | `terminal/ChatDeck.tsx`, `terminal/GroupChat.tsx` |
| SpaleChat | `chat/ChatPane.tsx` |
| Swarm: an agent's tile (the same tile chat), the message bar, the choice dialog | `swarm/SwarmCommandBar.tsx`, `swarm/SwarmChatPane.tsx`, `swarm/SwarmChoiceDialog.tsx` |
| The separate agent GUI screen | `terminal/AgentSessionGui.tsx` |
| Approvals outside a chat: the notification card and Focus | `notifications/PermissionActions.tsx`, `right-panel/FocusApprovals.tsx` |

What is "the same thing" in those places:

- the composer and what typing `/` offers in it;
- the model, effort, agent and account chips, their lists, and the keyboard in those lists;
- an agent's questions and approvals;
- how messages, tool calls and attachments are drawn.

What the rule does not cover: the terminal itself, the file explorer, Git, settings, the Board, Memory, the
browser panel. A change there is a change there only.

How to follow it:

1. Before finishing, search for every component that shows the same data or the same control, and change them
   together. The shared parts reach several places at once, so fix there first: `terminal/chat-composer.tsx`,
   `terminal/effort-dial.tsx`, `terminal/tile-model.tsx`, `chat/ComposerMenu.tsx`, `chat/slash-menu.tsx`,
   `common/Popover.tsx`.
2. If one place is left out, say so plainly in the final message, with the reason. Leaving it unsaid is the
   mistake this rule exists for.

## A model or effort control shows what the agent is really on

Never a guess, and never the first row of a list. In this order: what was picked here and is still on its way
to the agent; what the agent's last answer says it ran on; what its own command line named for this run; what
the CLI has saved as its own default (`src-tauri/src/clidefaults.rs`); the level its model list marks as the
default. With none of those the control names no level at all.

The command line is read in two places that must stay in step: `launch_of` in `src-tauri/src/terminal_runtime.rs`
for an agent on this computer (from its process), and `launchOfCommand` in `src/renderer/lib/agent-launch.ts` for
a command typed over ssh. Only three things are taken from it: a Codex profile (`codex -p work`), which is where
that agent's saved defaults are then read from, and a model or an effort given for the run.

A change made in the agent's own terminal is told without waiting for its next answer: by the CLI's reply to the
command where its conversation keeps one (Claude Code), and elsewhere by what the CLI saves right after a command
typed in that terminal (`src/renderer/lib/setting-keys.ts`). The saved default is read from where that agent
keeps it: the folder of the account it runs on, or the computer it runs on. A computer that is not saved in the
app is visited the way the ssh typed in that terminal got there (`Terminals::ssh_cli_defaults`).

Such a visit never asks the person anything. Where their own ssh asked for a password or a key's passphrase,
the line typed to that question is kept for that ssh process alone (`src-tauri/src/sshtyped.rs`) and handed to
the app's ssh only for the same question. It stays in memory: it is never written to disk or to a log, never
sent to the interface, and it is dropped when that ssh ends or the other computer refuses it once. A question
with no typed answer ends the visit before anything is tried (`sshupload::answer_askpass`).

These controls stand in two places: the tile chat (`terminal/tile-model.tsx`, which every tile, chat tab and
Swarm tile shows) and SpaleChat (`chat/ChatPane.tsx`). The group room, the Swarm message bar and the Agent
History screen have none; that screen opens `AgentSessionGui` to read saved sessions, never a running one.

## A terminal nobody sees keeps its size

A terminal standing behind its agent's chat among the chat tabs is not fitted to the tabs: its process keeps the
size of its tile (`geometries` in `terminal/TerminalPanel.tsx`), and a view built again for a session starts at
the size it was last fitted to (`fittedSizes`). Resizing a process makes its agent draw its whole screen again, so every
needless resize is seen as tiles jumping. `scripts/check-chat-tabs-terminal-size-browser.cjs` holds this.

## A terminal comes back with what it held

After the app is closed and opened again, a terminal holds what it held: the same agent, the same conversation, in
the folder that agent was started in; or a plain shell, if a shell was left there. This is true for an agent the
person typed by hand as much as for one the app launched: Claude Code left and started again in another folder,
Codex typed into a terminal that was opened with Claude Code.

Hooks are an add-on and may be off, so the conversation is not learned from them alone. For the process the app
sees as a terminal's agent (`terminal_runtime`), the agent's own files say which conversation it holds: Claude
Code's list of running sessions (`src-tauri/src/claude_sessions.rs`), and for a typed Codex its session files,
matched by the folder and start time of that process (`typed_codex` in `src-tauri/src/term.rs`). `witness_runs`
there keeps it for the terminal's archive. A run typed after the launched agent ended takes that archive over
(`session_history::witness_run`); a conversation another terminal holds is never taken, and a run whose
conversation is not known yet is never answered with an earlier run's.

## Before calling a change done

- `npm run check:types`, and `npm run check:i18n` when text a person reads was added: it needs a translation in
  `src/renderer/locales/zh-CN.json`.
- The checks of the parts that were touched: `scripts/check-*.ts` run with `npx tsx`, `scripts/check-*-browser.cjs`
  run with `node` and drive the real components in a headless browser.
- Rust: `cargo test --manifest-path src-tauri/Cargo.toml <module>`.
