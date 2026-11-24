const { execFileSync } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const suites = [
  'check-cross-window-observers.cjs',
  'check-cross-window-observers-browser.cjs',
  'check-resource-renderer.ts',
  'check-resource-launch-routes.ts',
  'check-swarm-resource-prerequisite.ts',
  'check-swarm-opencode-hook.ts',
  'check-resource-swarm.ts',
  'check-swarm-sequential.ts',
  'check-swarm-handoff.ts',
  'check-swarm-history.ts',
  'check-swarm-watch-batches.ts',
  'check-swarm-watchers-durable.ts',
  'check-terminal-history.ts',
  'check-terminal-io.ts',
  'check-agent-session-input.ts',
  'check-agent-history-resume.ts',
  'check-agent-gui-model.ts',
  'check-agent-draft-close.cjs',
  'check-agent-draft-close-responder.ts',
  'check-permission-compat.ts',
  'check-permission-consent.ts',
  'check-native-subscriptions.cjs',
  'check-chat-pane-browser.cjs',
  'check-board-fit.ts',
  'check-swarm-board-browser.cjs',
  'check-settings-layer-browser.cjs',
];
for (const suite of suites) {
  process.stdout.write(`\nResource regression: ${suite}\n`);
  const args = suite.endsWith('.ts') ? ['--import', 'tsx', `scripts/${suite}`] : [`scripts/${suite}`];
  try {
    execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true, timeout: 120_000 });
  } catch (error) {
    process.stderr.write(`Resource regression failed: ${suite} (status=${error.status ?? "none"}, signal=${error.signal ?? "none"}, code=${error.code ?? "none"})\n`);
    process.exit(typeof error.status === 'number' && error.status ? error.status : 1);
  }
}
process.stdout.write(`\n${suites.length} resource regression suites passed.\n`);
