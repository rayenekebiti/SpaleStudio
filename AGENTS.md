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
| The web page of the web link (SpaleStudio in a browser) | `src/web/Conversation.tsx` (outside `src/renderer/components/`) |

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

The web page draws a conversation with the window's own parts (`chat/ChatTranscript.tsx`,
`terminal/chat-composer.tsx`, `chat/HeldMessages.tsx`, `notifications/PromptAnswers.tsx`), so a change to those
reaches it by itself. It knows an agent only through the protocol: what the protocol does not carry (the model,
effort, agent and account chips, the `/` list, attachments) is not on the page, and its own code maps protocol
items to chat items (`src/web/model.ts`) and draws the question card's header. A change to a message's shape or
to a question goes there too. Run `npm run check:web-client` after a change to any part it shares.

## A model or effort control shows what the agent is really on

Never a guess, and never the first row of a list. In this order: what was picked here and is still on its way
to the agent; what the agent's last answer says it ran on; what the agent shows on its own screen; what its own
command line named for this run; what the CLI has saved as its own default (`src-tauri/src/clidefaults.rs`); the
level its model list marks as the default. With none of those the control names no level at all.

The agent's own screen is read in `src/renderer/lib/agent-screen.ts`, from the terminal the person already sees:
which CLI started there (the mark each CLI sends when it starts and when it leaves), and the model and effort its
own frame shows (Codex's status line under its input, Claude Code's header and effort hint, the line under
OpenCode's input). It is the CLI's own word after its profile, settings and command line were applied, and it
needs no visit to the computer the agent is on, so it also serves an agent reached with a one-time code, an
agent a second hop away, and an agent started by an alias nobody can read. Only the frame is read, never the
conversation, and each pattern there names the CLI version and screen it was taken from: a new pattern needs a
real capture, not a guess. Claude Code names its model once, at its start: after keys that open its model list
went to its terminal (`modelKeysAt` in `src/renderer/lib/setting-keys.ts`) that word is no longer taken.

The last answer counts only when the agent's process now running gave it. For an agent on this computer the
native side says when that process started (`started` in its launch, `terminal_runtime.rs`), and each row of its
conversation says when the CLI wrote it (`time`, `src-tauri/src/provider_history.rs`). An answer written before
the start was another run's: a conversation continued with `codex resume -m other` shows `other`, not the model
of its last answer. A row with no time counts unless a row after it was written before the start. When the start
is not known, every answer counts.

The command line is read in two places that must stay in step: `command_agent` and `launch_of` in
`src-tauri/src/terminal_runtime.rs` (an agent's own process on this computer, and the command given to an ssh
itself, `ssh lab-pc -t codex -p work`), and `agentOfCommand` in `src/renderer/lib/agent-launch.ts` (a command typed
over ssh). Both walk the same table of command lines, `scripts/agent-command-cases.json`; a case added there is
checked on both sides. They read a line as people type it: a chain (`cd proj && codex -p work`, PowerShell and cmd
forms too), where the last agent of the line counts; words before the program (`A=b`, `env`, `sudo`, `command`,
`exec`, `nohup`, `time`, `nice`, `winpty`); and the package runners (`npx`, `bunx`, `pnpm dlx`, `pnpm exec`,
`yarn dlx`) with the real package names of the CLIs. Only three things are taken from it: a Codex profile
(`codex -p work`), which is where that agent's saved defaults are then read from, and a model or an effort given
for the run.

Over ssh a command is read at the prompts `src/renderer/lib/terminal-remote.ts` knows. At any other prompt it is
read only when the terminal's own ssh is connected, no agent is known to run there, and the line was begun after
text that looks like a shell's prompt: what was typed after the place the cursor stood at the first key of the
line is the command (`menu/cwd-tracker.ts`). Output, a program's question (ending in `?` or `:`), a REPL (`>>>`,
`>`, `In [1]:`) and an agent's own input line are never read as commands. That prompt shown again ends the agent;
a clock or a Git mark in it may have changed.

An agent that is not where its terminal's ssh went has no saved default anyone can read. The first prompt read
under an ssh shows where it went (`stores/terminal-remote-store.ts`); a later prompt that shows another host or
user, or names neither where the first named them (an unknown prompt included), means the person went on from
there (another `ssh`, `su`, a container): such a prompt cannot show the agent is where the ssh went. So does a
command started through `sudo`, or with `HOME`, `CODEX_HOME` or another folder of saved settings set for it. Then
the controls show only what was picked here, what the agent's own screen says and what its command line named,
and nothing is read over ssh. Back at a prompt like the first one, reading starts again.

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

The native side notices ssh's question itself, from what the terminal shows (`sshtyped::Shown`), so an Enter
pressed before the interface saw the question still counts. A password question counts only when it names the
host or address that ssh was started for, a passphrase question only when its key file is on this computer. When
the terminal's ssh is not known yet, the line waits on the terminal for a few seconds and is wiped unless the
next look at its processes shows that ssh. Every visit made the way a terminal's ssh got there goes through one
place, `visit_as_typed` in `src-tauri/src/term.rs`: reading the saved defaults and sending a file from the chat
(`Terminals::ssh_upload`). A new visit of that kind goes through it too, and never builds its own ssh.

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

## Everything outside the window speaks one protocol

SpaleStudio's own window calls the native side directly (`window.spalestudio.*`). Everything else (the phone,
another SpaleStudio linked over ssh, the web page) speaks the one protocol written down in `docs/protocol.md`,
answered in `src/renderer/lib/remote-control.ts`. A new client never gets a second way in: the web link
(`src-tauri/src/web_link.rs`) only carries protocol messages between a page and the control channel
(`terminal_host.rs`), and answers nothing itself.

- A method added, changed or removed is written into `docs/protocol.md` in the same change, with its limits, and
  a feature name is added to `app.info` when a client has to know whether it is there.
- A method that takes a `folder` works only in a folder SpaleStudio knows as a project
  (`requireProjectFolder` in `remote-control.ts`, the rule itself in `src/renderer/lib/remote-files.ts`), and a
  path under it never leaves it.
- The web link listens on loopback only and lets a page in only by its key. Neither becomes an option: from
  another device the page is reached through ssh.

## SpaleStudio with no window is still the whole app

There is no separate server program. SpaleStudio started with `--server`, or with "Keep running as a server" on
in Settings > System (the tray, start at sign-in, start with no window and stay running when the window is
closed, moved together: `src/renderer/lib/server-switch.ts`), runs with its window hidden and answers the
protocol from that hidden page. `src-tauri/src/tray.rs` decides whether it starts hidden and whether closing the
window keeps it running; both need the tray icon, the one way back to the window.

- The page must keep its pace while hidden: every window built on the app's own data folder passes
  `BROWSER_ARGS` (`src-tauri/src/main.rs`), and WebView2 refuses a window that asks for other switches. A new
  `WebviewWindowBuilder` passes them too; a test counts them.
- Only the installed program registers itself (`system::installed_program()`): start at sign-in, App Paths, the
  "Open SpaleStudio" task, the attach launcher, Claude Code's hook entries, the notification identity. A build in
  a `target` folder or a copy under another name never changes what the installed one set up. Something new that
  SpaleStudio writes about itself outside its own data folder gets the same guard.
- To try a build beside the installed app: another identifier, a program name that is not `SpaleStudio.exe`, and
  `APPDATA`, `LOCALAPPDATA`, `USERPROFILE` and `HOME` pointed at a scratch folder.

## A test ends only what it started

A test that ends processes ends only its own: ones it started and holds, or ones its probe wrote the ids of. A
walk by parent id is not proof, because a process id is used again and a stranger whose parent ended long ago
looks like a child; a real child is never older than its parent (the tree probe in `term.rs` checks this link by
link). The same holds for files and registry values: a test works in a scratch folder, never in the person's own.

## Before calling a change done

- `npm run check:types`, and `npm run check:i18n` when text a person reads was added: it needs a translation in
  `src/renderer/locales/zh-CN.json`.
- The checks of the parts that were touched: `scripts/check-*.ts` run with `npx tsx`, `scripts/check-*-browser.cjs`
  run with `node` and drive the real components in a headless browser.
- Rust: `cargo test --manifest-path src-tauri/Cargo.toml <module>`.
