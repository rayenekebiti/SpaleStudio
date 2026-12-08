// The commands each agent CLI offers when "/" is typed in its terminal, so every chat face can offer the same
// list. Names, aliases and argument hints follow each CLI's own documentation (Codex: its slash_command.rs).
// One line per command: `name[,alias…] [argument hint] :: what it does [:: stays|args]`.
//   stays  the command works inside the conversation, so a chat face has nothing more to show
//   args   the same, but only when it is given an argument; alone it opens a picker in the terminal
// Every other command answers on the terminal screen.

export interface CliSlashCommand {
  name: string;
  detail: string;
  hint?: string;
  aliases?: string[];
  stays?: 'always' | 'args';
}

function table(text: string): CliSlashCommand[] {
  const rows: CliSlashCommand[] = [];
  for (const line of text.split('\n')) {
    const [head, detail, flag] = line.split(' :: ').map(part => part.trim());
    if (!head || !detail) continue;
    const space = head.indexOf(' ');
    const [name, ...aliases] = (space < 0 ? head : head.slice(0, space)).split(',');
    const hint = space < 0 ? '' : head.slice(space + 1).trim();
    rows.push({
      name, detail,
      ...(hint ? { hint } : {}),
      ...(aliases.length ? { aliases } : {}),
      ...(flag === 'stays' ? { stays: 'always' as const } : flag === 'args' ? { stays: 'args' as const } : {}),
    });
  }
  return rows;
}

const CLAUDE = table(`
access :: List your verification programs
add-dir <path> :: Add a working directory for file access :: args
advisor [model|off] :: Let Claude consult a second model, or turn that off :: args
agents :: How to create and manage subagents
artifacts :: List your artifacts; attach, open or copy a link
auto-mode-setup :: Teach auto mode about your environment
autocompact [auto|<tokens>] :: Set how full the context gets before it is summarized :: args
autofix-pr [prompt] :: Cloud session that watches the PR and pushes fixes :: stays
background,bg [prompt] :: Detach the session to run as a background agent
batch <instruction> :: Run a large change in parallel across worktrees :: stays
branch [name] :: Branch the conversation to try another direction
btw [question] :: Ask a side question that stays out of the history
bug,share [report] :: Report a bug or share the conversation
cd <path> :: Move the session to another working directory :: args
chrome :: Claude in Chrome settings
claude-api [topic] :: Load Claude API reference material :: stays
clear,reset,new [name] :: Start a new conversation with empty context :: stays
code-review,review [level] [--fix] [--comment] [pr#|branch|path] :: Review the diff, a PR, a branch or a path for bugs :: stays
color [color|default] :: Set the prompt bar color for this session :: args
compact [instructions] :: Summarize the conversation to free up context :: stays
config,settings [key=value] :: Open Settings, or set one key directly :: args
context [all] :: Show what is using the context window
copy [N] :: Copy the last response, or the Nth latest
cost :: Session cost and plan usage, the same as /usage
debug [description] :: Turn on debug logging and look into a problem :: stays
deep-research <question> :: Web research across sources, with a cited report :: stays
desktop,app :: Continue this session in the desktop app
diff :: Review the working tree changes
doctor,checkup :: Check the setup and propose fixes :: stays
effort [level|auto|status] :: Set the effort level, or show it :: args
exit,quit :: Exit the CLI
export [filename] :: Export the conversation to a file or the clipboard
fast [on|off] :: Turn fast mode on or off :: stays
feedback [report] :: Send feedback about Claude Code
fewer-permission-prompts :: Add a read-only allowlist to cut permission prompts :: stays
focus [on|off] :: Focus view: the prompt, a summary and the answer
fork [prompt] :: Copy the conversation into a new background session
goal [condition|clear] :: Keep working across turns until a condition is met :: stays
help :: Show help and the available commands
hooks :: View hook configurations
ide :: Manage IDE integrations
import [codex|gemini|cursor] :: Bring configuration over from another coding agent
init :: Write a CLAUDE.md guide for this project :: stays
insights :: Report on your recent sessions on this computer :: stays
install-github-app :: Install the Claude GitHub App for a repository
install-slack-app :: Install the Claude Slack app
keybindings :: Open the keyboard shortcuts file
list-agents,peers :: List subagents, teammates and sessions Claude can message
login :: Sign in to your Anthropic account
logout :: Sign out of your Anthropic account
loop,proactive [interval] [prompt] :: Run a prompt again and again while the session is open :: stays
mcp [reconnect|enable|disable <server>|all] :: Manage MCP server connections :: args
memory :: Edit CLAUDE.md files and manage auto memory
mobile,ios,android :: QR code for the Claude mobile app
model [model] :: Switch the model :: args
output-style [style] :: List output styles or switch to one :: args
passes :: Share a free week of Claude Code
permissions,allowed-tools :: Manage allow, ask and deny rules for tools
plan [description] :: Enter plan mode, optionally with a task :: stays
plugin [subcommand] :: Manage plugins
powerup :: Interactive lessons on Claude Code features
privacy-settings :: View and change privacy settings
radio :: Open Claude FM in your browser
recap :: One-line summary of this session
release-notes :: Browse the changelog
reload-plugins [--force] :: Apply pending plugin changes without a restart :: stays
reload-skills :: Read the skill and command folders again :: stays
remote-control,rc :: Make this session available for Remote Control
remote-env :: Choose the default cloud environment
rename [name] :: Rename this session :: stays
restart,update :: Restart Claude Code and resume this session
resume,continue [session] :: Resume a conversation, or open the session picker
rewind,checkpoint,undo :: Go back to an earlier point in the conversation or code
run :: Launch and drive the project's app to see a change work :: stays
sandbox :: Turn the sandbox on or off
schedule,routines [description] :: Create, list or run cloud scheduled tasks :: stays
scroll-speed :: Adjust the mouse wheel scroll speed
security-review :: Check this branch's changes for security problems :: stays
setup-bedrock :: Configure Amazon Bedrock
setup-vertex :: Configure Google Cloud Vertex AI
ship [level] [pr] :: Commit, push, open a PR, review and watch it :: stays
simplify [target] :: Clean up the changed code and apply the fixes :: stays
skill-doctor :: Show what each skill costs and how often it is used
skills :: List the available skills
stats :: Usage statistics, the same as /usage
status :: Version, model, account and connection status
statusline :: Configure the status line
steward [pr] :: Watch your open PR and push fixes :: stays
stickers :: Order Claude Code stickers
stop :: Stop the background session you are attached to
subtask <task> :: Start a forked subagent on a task in the background :: stays
tasks,bashes :: View and manage background work
team-onboarding :: Write a team onboarding guide from your usage :: stays
teleport,tp :: Pull a cloud session into this terminal
terminal-setup :: Install the Shift+Enter key binding
theme :: Change the color theme
tui [classic|fullscreen] :: Choose the terminal renderer
ultrareview [PR|branch] :: Deep multi-agent review in the cloud
update-config [request] :: Describe a settings change and have it made :: stays
upgrade :: Open the plan upgrade page
usage :: Session cost, plan limits and activity
usage-credits :: Configure usage credits
verify :: Build, run and observe the app to confirm a change :: stays
voice [hold|tap|off] :: Voice dictation
web-setup :: Connect your GitHub account for cloud sessions
workflows :: Watch, pause, resume or save workflows
`);

const CODEX = table(`
agents :: Open the agent command center
app :: Continue this session in the desktop app
approve :: Approve one retry of a recent auto-review denial :: stays
apps :: Manage apps
archive :: Archive this session
cd <path> :: Change the current working directory :: args
clear :: Clear the terminal and start a new chat :: stays
compact :: Summarize the conversation to stay under the context limit :: stays
config :: Configure Codex preferences
copy :: Copy the last response or part of it
daemon :: Manage the local background server
daybreak :: Turn Daybreak on or off
debug-config :: Show config layers and requirement sources
delete :: Permanently delete this session
diff :: Show the git diff, untracked files included
dot :: Open your Dot conversation
experimental :: Toggle experimental features
export :: Export the conversation as Markdown
feedback :: Send logs to the maintainers or save a ZIP
fork :: Fork the current chat
goal [objective|pause|resume|clear] :: Set or view the goal for a long-running task :: args
hooks :: View and manage lifecycle hooks
ide :: Include the selection and open files from your IDE
import :: Import setup, this project and recent chats from Claude Code
init :: Create an AGENTS.md file with instructions for Codex :: stays
keymap :: Remap TUI shortcuts
logout :: Log out of Codex
mcp [verbose|login <name>] :: List MCP tools
memories :: Configure memory use and generation
mention :: Mention a file
model [model] :: Choose the model and reasoning effort :: args
new :: Start a new chat during a conversation :: stays
permissions :: Choose what Codex is allowed to do
pets,pet :: Choose or hide the terminal pet
plan [prompt] :: Switch to Plan mode :: stays
plugins :: Browse plugins
presets :: Run or save reusable prompts and slash commands
ps :: List background terminals
pwd,cwd :: Show the current working directory
quit,exit :: Exit Codex
raw :: Raw scrollback mode, for copy-friendly selection
rc,remote :: Manage remote control for the local background server
recap :: Summarize the current conversation now :: stays
rename [name] :: Rename the current thread :: args
resume :: Resume a saved chat
review :: Review my current changes and find issues
setup-default-sandbox :: Set up the elevated agent sandbox
side,btw [question] :: Start a side conversation
skills :: Use skills to improve how Codex performs specific tasks
status :: Show the session configuration and token usage
statusline :: Configure what appears in the status line
stop,clean :: Stop all background terminals
subagents :: Switch between this session's subagents
theme :: Choose a syntax highlighting theme
title :: Configure what appears in the terminal title
tui :: Choose the TUI mode for the next launch
usage :: View account usage or use a usage limit reset
vim :: Toggle Vim mode for the composer
voice [settings] :: Start or stop voice
warnings :: View retained warnings and diagnostic details
worktree :: Start or continue a conversation in a new worktree
`);

const GEMINI = table(`
about :: Show version information
agents [list|reload|enable|disable|config] :: Manage local and remote subagents
auth :: Change the authentication method
bug [headline] :: File an issue about Gemini CLI
clear :: Clear the conversation context and start a new session :: stays
commands [list|reload] :: Manage custom slash commands loaded from .toml files
compress :: Replace the whole chat context with a summary :: stays
copy :: Copy the last output to the clipboard
directory,dir [add|show] :: Manage workspace directories
docs :: Open the Gemini CLI documentation in the browser
editor :: Choose a supported editor
extensions [list|install|update|enable|disable|…] :: Manage extensions
help,? :: Show help and the available commands
hooks [list|enable|disable|enable-all|disable-all] :: Manage lifecycle hooks
ide [status|install|enable|disable] :: Manage IDE integration
init :: Analyze the folder and write a GEMINI.md context file :: stays
mcp [list|auth|desc|schema|enable|disable|reload] :: Manage configured MCP servers
memory [list|show|refresh] :: Manage the instructional context from GEMINI.md files
model [manage|set] :: Manage the model configuration
permissions [trust] :: Manage folder trust and other permissions
plan [copy] :: Switch to Plan Mode and view the current plan
policies [list] :: Manage policies
privacy :: Show the privacy notice and choose data collection consent
quit,exit [--delete] :: Exit Gemini CLI
restore [tool_call_id] :: Put project files back as they were before a tool ran
resume,chat [list|save|resume|delete|share] :: Browse and resume sessions, and manage checkpoints
rewind :: Go back through the conversation, optionally reverting files
settings :: Open the settings editor
setup-github :: Set up GitHub Actions to triage issues and review PRs
shells,bashes :: Toggle the background shells view
skills [list|enable|disable|reload] :: Manage Agent Skills
stats [session|model|tools] :: Statistics for this session
terminal-setup :: Configure terminal key bindings for multiline input
theme :: Change the visual theme
tools [desc|nodesc] :: List the tools that are available now
upgrade :: Open the Gemini Code Assist upgrade page
vim :: Toggle vim mode
`);

const QWEN = table(`
advisor [focus] :: Independent, read-only review of the conversation so far :: stays
agents [manage|create] :: Manage subagents
approval-mode [plan|default|auto-edit|auto|yolo] :: Change the tool approval mode for this session :: args
arena [start|stop|status|select] :: Manage Arena sessions
auth,connect,login :: Change the authentication method
autofix-pr <PR> :: Watch a PR and fix its CI, review feedback and conflicts :: stays
branch :: Fork the conversation into a new session
btw <question> :: Ask a side question without affecting the main conversation
bug <description> :: Submit an issue about Qwen Code
cd <path> :: Move this session to another working directory :: args
clear,reset,new :: Clear the conversation history and free up context :: stays
commit [focus] :: Create a git commit with an AI-drafted message :: stays
compress,summarize :: Replace the chat history with a summary :: stays
compress-fast :: Compress without AI by dropping old tool outputs :: stays
config [key|key=value] :: Get or set a setting by its dot-path key :: args
context [detail] :: Show what is using the context window
coordinate <task> :: Coordinate read-only workers and one worktree writer :: stays
copy [N|language|latex|mermaid] :: Copy a reply, a code block, LaTeX or Mermaid
curator [run|pin|restore] :: Inspect, pin, archive or restore project auto-skills
delete :: Delete a previous session
diff :: Diff viewer for uncommitted changes and per-turn diffs
directory,dir [add|show] :: Manage workspace directories
docs :: Open the Qwen Code documentation in the browser
doctor [memory|cpu-profile|rollback] :: Run installation and environment diagnostics
dream :: Run auto-memory consolidation now
editor :: Choose a supported editor
effort [low|medium|high|xhigh|max] :: Set the reasoning effort :: args
export [html|md|json|jsonl] :: Export the session history to a file
extensions [list|manage|explore|install] :: Manage extensions
forget <query> :: Remove matching entries from auto-memory :: stays
fork <directive> :: Start a background agent that inherits the conversation :: stays
goal [edit|pause|resume|clear] :: Keep working until a verifier confirms the goal :: args
goal-draft <intention> :: Turn a rough intention into a verifiable goal :: stays
help,? :: Show help for the available commands
history [collapse-on-resume|expand-on-resume|expand-now] :: How history is displayed
hooks [list] :: Manage hooks
ide [status|install|enable|disable] :: Manage IDE integration
import-config [all|claude-code|claude-desktop] :: Import MCP servers from Claude configs
init :: Analyze the folder and create the first context file :: stays
insight :: Programming insights from your chat history :: stays
language [ui|output] :: View or change the language settings
learn <source> :: Create a project skill from a file, folder, URL or text :: stays
logout :: Sign out of the Qwen subscription account
loop <interval> <prompt> :: Run a prompt on a recurring schedule :: stays
lsp :: Show LSP server status
mcp [desc|nodesc|schema] :: List configured MCP servers and tools
memory :: Open the Memory Manager
model [model-id] :: Switch the model for this session :: args
output-style [name|default] :: Choose how responses are written :: args
peers [accept|deny|controllers|revoke] :: Review held peer messages and trusted controllers
permissions :: Manage permission rules
plan [exit|task] :: Switch to plan mode, or leave it :: stays
pr <number|URL> :: Bind a GitHub pull request to this session :: stays
qc-helper <question> :: Answer questions about using and configuring Qwen Code :: stays
quit,exit :: Exit Qwen Code
recap :: One-line recap of this session
reload-plugins :: Reload extension changes from disk :: stays
remember <text> :: Save a durable memory :: stays
rename,tag [name] :: Rename or tag this session :: args
restore [ID] :: Put project files back as they were before a tool call
resume,continue :: Resume a previous session
review [number] [--comment] :: Multi-agent code review :: stays
rewind,rollback :: Go back to an earlier turn
settings :: Open the settings editor
setup-github :: Set up GitHub Actions
simplify [focus] :: Review recent changes and apply safe cleanup edits :: stays
skills :: Browse, search, toggle and launch skills
stats,usage [model|tools|skills|daily|monthly|export] :: Usage statistics dashboard
status,about [paths] :: Show version information
statusline [text] :: Status line presets
summary [path] :: Write a project summary from the conversation :: stays
tasks :: List background tasks
terminal-setup :: Configure terminal key bindings for multiline input
theme :: Change the visual theme
tools [desc] :: List the tools that are available now
trust :: Manage folder trust
upgrade :: Open the Qwen subscription plans
vim :: Toggle vim mode for the input area
voice [hold|tap|off|status] :: Voice dictation
workflows [runId] :: Inspect workflow runs
`);

const OPENCODE = table(`
agents :: Switch agent
btw <question> :: Ask a side question that stays out of the conversation
cd <folder> :: Change working directory :: args
clear :: Clear session :: stays
compact :: Summarize the session to free up context :: stays
connect,login,auth :: Connect a provider or an integration
copy :: Copy last assistant message
debug :: View debug info
diff :: Open diff viewer
editor :: Write the prompt in your external editor
exit,quit,q :: Exit OpenCode
export :: Export session transcript
fork :: Fork session
help :: Show the help dialog
highlights :: Show what is new in this release
init :: Create or update AGENTS.md :: stays
mcps :: Manage MCP servers
models :: Switch model
new :: Start a new session :: stays
open,projects,project :: Open session or project
pair,web :: Pair device
plugins :: Manage plugins
redo :: Restore the work an undo reverted :: stays
reload :: Reload configuration
rename <name> :: Rename session :: args
restart :: Restart service
sessions,resume,continue :: Switch to another session
settings :: Open settings
skills :: Browse and run skills
speed,fast :: Switch model speed
stats :: Usage statistics
status :: View status
terminal :: New terminal
themes :: Switch theme
timeline :: Jump to message
undo :: Revert the last message and the work that followed :: stays
update :: Update OpenCode
usage :: View usage
variants,thinking,effort :: Switch model variant: its reasoning effort
worktrees :: Manage workspaces
`);

const KIMI = table(`
add-dir [path] :: Add a directory to the workspace scope :: args
afk :: Away-from-keyboard mode: tool calls are approved for you
btw <question> :: Ask a quick side question without interrupting
changelog,release-notes :: Show the changelog for recent versions
clear,reset :: Clear the context and start a new conversation :: stays
compact [instructions] :: Compact the context to use fewer tokens :: stays
debug :: Show debug information for the current context
editor [command] :: Set the external editor
export [path] :: Export the session context to a Markdown file
feedback :: Send feedback about Kimi Code CLI
flow: <name> :: Run a flow skill :: stays
fork :: Fork a new session with the whole conversation :: stays
help,h,? :: Help, key bindings, commands and loaded skills
hooks :: Show the configured hooks
import <file|session_id> :: Bring context in from a file or another session :: stays
init :: Analyze the project and write AGENTS.md :: stays
login,setup :: Log in or configure an API platform
logout :: Log out and clear the stored credentials
mcp :: Show connected MCP servers and loaded tools
model :: Switch models and thinking mode
new :: Create a new session and switch to it :: stays
plan [on|off|view|clear] :: Toggle plan mode :: stays
reload :: Reload the configuration file :: stays
sessions,resume :: List this folder's sessions and switch to one
skill: <name> [text] :: Load a skill and send it to the agent :: stays
task :: Browse and manage background tasks
theme [dark|light] :: Switch the terminal color theme :: args
title,rename [text] :: View or set the session title :: args
undo :: Go back to an earlier turn and try again
upgrade :: Install the new Kimi Code
usage,status :: Show API usage and quota
version :: Show the Kimi Code CLI version
vis :: Switch to the Agent Tracing Visualizer
web :: Switch to the Web UI
yolo :: YOLO mode: every tool call is approved
`);

const COPILOT = table(`
add-dir <path> :: Allow file access to a directory and load its skills and agents :: args
agent :: Browse and choose an agent
allow-all,yolo [on|off|show] :: Enable every permission: tools, paths and URLs :: args
app :: Open this session in the GitHub Copilot app
ask,btw [question] :: Ask a quick side question that stays out of the history
autopilot,goal [objective] :: Start or refocus autopilot mode :: stays
changelog,release-notes [version] :: Show the CLI changelog
chronicle <standup|tips|improve|reindex> :: Session history tools and insights
clear,new,reset [prompt] :: Start a new conversation :: stays
collect-debug-logs [file|gist|share] :: Collect debug logs
compact [focus] :: Summarize the conversation to use less context :: stays
context :: Show what is using the context window
copy :: Copy the last response to the clipboard
cwd,cd [path] :: Change or show the working directory :: args
delegate [prompt] :: Hand the change to a remote repo as a pull request :: stays
diagnose [prompt] :: Look through the session log for errors :: stays
diff :: Review the changes in the current directory
downgrade <version> :: Download and restart into a specific CLI version
env :: Show loaded instructions, MCP servers, skills and agents
every [interval] <prompt> :: Schedule a recurring prompt :: stays
exit,quit :: Close the session
experimental [on|off|show] :: Experimental features
extensions,extension [manage|mode] :: Manage CLI extensions
feedback,bug :: Send feedback about the CLI
fleet [prompt] :: Run parts of a task on parallel subagents :: stays
help :: Help for the interactive commands
ide :: Connect to an IDE workspace
init [instructions] :: Set up Copilot custom instructions for the repo :: stays
instructions :: View and toggle custom instruction files
keep-alive,caffeinate [on|off|busy|duration] :: Keep the computer awake while the agent works :: args
limits :: Response limits
list-dirs :: Show the directories file access is allowed for
login :: Log in to Copilot
logout :: Log out of Copilot
lsp [show|test|reload|logs] :: Manage the language server configuration
mcp [list|show|add|edit|delete|enable|disable|auth|reload] :: Manage the MCP server configuration
model,models [model] :: Choose the AI model, or Auto :: args
permissions [default|assisted|allow-all|show] :: Switch permission modes :: args
plan [prompt] :: Write an implementation plan before coding :: stays
plugin [install|update|uninstall|list|marketplace] :: Plugins dashboard
pr [view|create|fix|auto|automerge] :: Manage pull requests for the current branch :: stays
refine <text> :: Rewrite a rough prompt into a clearer one
remote [on|off] :: Remote control status and steering :: args
rename [name] :: Rename this session :: stays
research <topic> :: Deep research with GitHub search and the web :: stays
reset-allowed-tools :: Clear this session's tool approvals
restart :: Restart the CLI and restore the live sessions
resume,continue [session-id] :: Switch to another session
review [prompt] :: Run the code review agent on the changes :: stays
rubber-duck [prompt] :: Second opinion on plans, code or tests :: stays
sandbox [config|status|policy|enable|disable] :: Filesystem and network sandbox restrictions
search,find [query] :: Search the conversation timeline
`);

const DROID = table(`
account :: Open Factory account settings in the browser
archive :: Archive this session
automations :: This computer's scheduled automations
billing :: View and manage billing settings
btw <question> :: Ask a side question that stays out of the transcript
bug [title] :: Create a bug report with session data and logs
clear :: Clear the context, keep the model and autonomy :: stays
commands :: Manage custom slash commands
compress [prompt] :: Move to a new session that starts from a summary :: stays
context :: Show what is using the context window
copy :: Copy prompts, responses, turn ranges or the session ID
cost :: Usage statistics
create-skill :: Make a reusable skill from this session :: stays
cwd,cd <path> :: Change the session's working directory :: args
diagnostics :: Show settings configuration errors
droids :: Manage custom droids
fast [off] :: Fast mode for the current model :: stays
favorite :: Mark this session as a favorite :: stays
fork :: Copy this session into a new one
help :: Show the available slash commands
hooks :: Manage lifecycle hooks
ide :: Configure IDE integrations
install-code-review :: Set up automated code review
install-slack-app :: Connect the Slack integration
language <locale> :: Switch the display language :: args
limits :: Token usage limits and overage preferences
login :: Sign in to Factory
logout :: Sign out of Factory
loop <interval> <prompt> :: Repeat a prompt on an interval :: stays
mcp :: Manage MCP servers
missions :: Enter Mission Mode
model :: Switch the AI model
new :: Start a fresh session with default model and autonomy :: stays
plugins :: Manage plugins and marketplaces
quit,exit :: Exit droid
readiness-fix :: Fix failing agent readiness signals :: stays
readiness-report :: Generate a readiness report :: stays
rename :: Rename this session
review :: Start the code review workflow
rewind-conversation :: Undo recent changes in the session
sessions :: List and resume previous sessions
settings :: Configure application settings
share :: Share the session with your organization
skills :: Manage and invoke skills
stats [period] :: Usage statistics
status :: Show droid status and configuration
statusline :: Configure the status line
terminal-setup :: Configure the Shift+Enter key binding
themes :: Choose a color theme
tree :: Browse this session's fork tree
vim [on|off] :: Vim-style editing in the chat input
`);

const AIDER = table(`
add <files> :: Add files to the chat so aider can edit them :: stays
architect [message] :: Architect mode, with two different models :: stays
ask [question] :: Ask about the code base without editing files :: stays
chat-mode <mode> :: Switch to another chat mode :: stays
clear :: Clear the chat history :: stays
code [request] :: Ask for changes to your code :: stays
commit [message] :: Commit edits made outside the chat :: stays
context [message] :: Context mode, to see the surrounding code :: stays
copy :: Copy the last assistant message to the clipboard
copy-context :: Copy the chat context as Markdown
diff :: Show the changes since the last message
drop [files] :: Remove files from the chat to free up context :: stays
editor,edit :: Write a prompt in an editor
editor-model <model> :: Switch the editor model :: stays
exit,quit :: Exit aider
git <command> :: Run a git command
help [question] :: Ask questions about aider
lint [files] :: Lint and fix the files in the chat :: stays
load <file> :: Load and run commands from a file :: stays
ls :: List the known files and which are in the chat
map :: Print the repository map
map-refresh :: Refresh the repository map now :: stays
model <model> :: Switch the main model :: stays
models <query> :: Search the available models
multiline-mode :: Swap what Enter and Meta+Enter do
ok [text] :: Go ahead and make those changes :: stays
paste [name] :: Paste an image or text from the clipboard into the chat :: stays
read-only [files] :: Add files for reference only :: stays
reasoning-effort <level> :: Set the reasoning effort :: stays
report [title] :: Report a problem as a GitHub issue
reset :: Drop every file and clear the chat history :: stays
run <command> :: Run a shell command, optionally adding its output to the chat
save <file> :: Save commands that rebuild this chat's files
settings :: Print the current settings
test <command> :: Run a command and add its output to the chat when it fails :: stays
think-tokens <budget> :: Set the thinking token budget :: stays
tokens :: Report the tokens the chat context uses
undo :: Undo the last git commit aider made :: stays
voice :: Record and transcribe voice input
weak-model <model> :: Switch the weak model :: stays
web <url> :: Read a web page and send it as a message :: stays
`);

const ANTIGRAVITY = table(`
add-dir <path> :: Add a directory to the active workspace :: args
agents :: Agent Manager: switch custom agents, watch subagents
agy-customizations [request] :: Create, fix or explain rules, skills, plugins, hooks and MCP :: stays
antigravity-guide [question] :: Ask how to use or configure Antigravity :: stays
artifact :: Open the Artifact Review panel
boost <task> :: Multi-agent deep reasoning on one task :: stays
browser <task> :: Give web browsing and UI checks to a browser subagent :: stays
btw <query> :: Ask a side question in the background
changelog :: Release notes
clear,new :: Clear the terminal and reset the conversation :: stays
codesearch,cs,search <query> :: Search code across the workspace
compact [message] :: Summarize the conversation into a checkpoint :: stays
config,settings :: Open the settings editor
context :: Show what is using the context window
copy [n|btw] :: Copy the last response, the n-th latest, or the /btw answer
credits :: Remaining AI credits and purchase links
diff :: Diff viewer for changes, turns and commits
effort [level] :: Set or show the model's reasoning effort :: args
exit,quit :: Close the session
feedback :: Send feedback
fork,branch [project_id] :: Branch the conversation into a parallel session
goal <objective> :: Work on its own until the goal is verified :: stays
grill-me [task] :: Be interviewed one question at a time before work starts :: stays
help :: Commands and shortcuts
hooks :: Browse the active script hooks
keybindings :: Keyboard shortcut editor
learn [instruction] :: Keep this session's corrections as rules or skills :: stays
logout :: Disconnect your profile and remove its tokens
mcp :: MCP server manager
model :: Choose the reasoning model
open <path> :: Open a path in your default editor
permissions :: Tool permissions manager
plan [task] :: Explore the code and draft an implementation plan :: stays
plugin,plugins :: Plugins manager
remote-control [on|off] :: Remote Control for this terminal session :: args
rename <name> :: Rename the session thread :: args
resume,switch,conversation :: Pick and load a previous conversation
rewind,undo :: Go back to an earlier message
schedule <when> <task> :: A timer or cron schedule that wakes the agent :: stays
skills :: Browse the loaded Agent Skills
statusline :: Customize the status bar
swarm <task> :: Named workers and a verifier on a shared board :: stays
tasks :: Task Manager for background shell runs
teamwork <task> :: Collaborative agent teams for long projects :: stays
title [on|off] :: Terminal window title updates :: args
usage,quota :: Show model quota usage
voice :: Talk to the agent, or dictate a prompt
`);

export const CLI_SLASH_COMMANDS: Record<string, readonly CliSlashCommand[]> = {
  claude: CLAUDE,
  codex: CODEX,
  gemini: GEMINI,
  'qwen-coder': QWEN,
  opencode: OPENCODE,
  kimi: KIMI,
  copilot: COPILOT,
  droid: DROID,
  aider: AIDER,
  antigravity: ANTIGRAVITY,
};

// Commands the headless Claude CLI lists that would change a SpaleChat thread behind its back: the chat has its own
// model, effort and plan controls, and a cleared CLI session is one the chat still shows as live.
export const CLAUDE_CHAT_HIDDEN: ReadonlySet<string> = new Set([
  'model', 'effort', 'plan', 'clear', 'config', 'mcp', 'color', 'focus', 'heapdump', 'rename', 'fast', 'advisor',
  'autocompact', 'output-style', 'import', 'agents', 'auto-mode-setup', 'usage-credits', 'extra-usage',
  'design-consent', 'design-revoke', 'reload-plugins', 'workflow-launch-exec', 'tui', 'voice',
]);

// Names the CLI lists for its own plumbing; nobody types them.
export const CLI_SLASH_INTERNAL: ReadonlySet<string> = new Set(['heapdump', 'workflow-launch-exec']);

export function cliSlashCommands(cli: string | null | undefined): readonly CliSlashCommand[] {
  return (cli && Object.prototype.hasOwnProperty.call(CLI_SLASH_COMMANDS, cli) ? CLI_SLASH_COMMANDS[cli] : undefined) ?? [];
}

export function findCliSlashCommand(cli: string | null | undefined, name: string): CliSlashCommand | undefined {
  const wanted = name.toLowerCase();
  return cliSlashCommands(cli).find(command => command.name === wanted || command.aliases?.includes(wanted));
}

/** The command a message is, when it is one command of the agent's CLI and nothing else. */
export function slashCommandName(text: string): string | null {
  const said = text.trim();
  if (/[\r\n]/.test(said)) return null;
  const match = /^\/([^\s/]+(?:\/[^\s/]+)*)(?:\s|$)/u.exec(said);
  return match ? match[1] : null;
}

/** True when a sent command leaves its answer on the terminal screen, where a chat face cannot show it. */
export function slashAnswersInTerminal(cli: string | null | undefined, text: string, alsoKnown: (name: string) => boolean = () => false): boolean {
  const name = slashCommandName(text);
  if (!name) return false;
  const command = findCliSlashCommand(cli, name);
  if (command) return command.stays === 'always' ? false : command.stays === 'args' ? text.trim().length === name.length + 1 : true;
  return !(name.includes(':') || alsoKnown(name.toLowerCase()));
}
