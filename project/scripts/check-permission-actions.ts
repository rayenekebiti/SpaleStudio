import './node-flexlayout.cjs';
import './node-mock-window.cjs';
import { answerPermission } from '../src/renderer/lib/permission-consent';
import { permissionWitnesses } from '../src/renderer/lib/permission-witness';
import { useNotificationStore, type SpaleNotification } from '../src/renderer/stores/notification-store';
import { useTerminalStore, terminalInstances } from '../src/renderer/stores/terminal-store';
import { parseAgentPrompt } from '../src/shared/agent-prompt';
import type { TerminalSession } from '../src/shared/types';

export async function checkPermissionActions(): Promise<string> {
  if (!(window as unknown as { __resourcePreview?: boolean }).__resourcePreview) throw new Error('Requires an isolated mock bridge');
  const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
  const sessionId = 'permission-check-only';
  const text = 'Allow this command?\n1. No, cancel\n2. Yes, run it\n3. Yes, and do not ask again';
  const prompt = parseAgentPrompt(text)!;
  const session = { id: sessionId, isActive: true, pid: 42, cliId: 'codex', name: 'Mock Codex' } as TerminalSession;
  const lines = text.split('\n');
  const frame = { rows: lines.length, buffer: { active: { baseY: 0, getLine: (row: number) => ({ translateToString: () => lines[row] ?? '' }) } } };
  useTerminalStore.setState({ sessions: [session] });
  terminalInstances.set(sessionId, frame as never);
  const writes: string[] = [];
  let resolveWrite!: () => void;
  let rejectWrite!: (error: Error) => void;
  window.spalestudio.terminalWrite = (_id, keys) => {
    writes.push(keys);
    return new Promise<void>((resolve, reject) => { resolveWrite = resolve; rejectWrite = reject; });
  };
  const offer = (id: string): SpaleNotification => {
    const promptId = permissionWitnesses.observe(sessionId, 42, 'codex', prompt);
    const n: SpaleNotification = { id, sessionId, prompt, promptId, type: 'permission-request', title: 'Codex needs permission', timestamp: Date.now() };
    useNotificationStore.setState(state => ({ notifications: [...state.notifications, n], history: [...state.history, n] }));
    return n;
  };
  useNotificationStore.setState({ notifications: [], history: [] });
  let n = offer('response-fails');
  const failed = answerPermission(n, 'accept');
  check(writes.length === 1 && writes[0] === '2\r', 'Only the parsed one-time choice is written');
  check(useNotificationStore.getState().notifications.some(item => item.id === n.id), 'Keep request while native acknowledgement is pending');
  check(await answerPermission(n, 'accept') === 'stale' && writes.length === 1, 'Double click cannot write twice');
  rejectWrite(new Error('Mock IPC rejected'));
  check(await failed === 'failed', 'IPC failure is reported');
  check(useNotificationStore.getState().notifications.some(item => item.id === n.id && item.prompt && item.promptError), 'Failed request and error remain in the live card');
  check(useNotificationStore.getState().history.some(item => item.id === n.id && item.promptError), 'Failure survives reopening notification history');
  check(await answerPermission(n, 'accept') === 'stale' && writes.length === 1, 'An uncertain answer is never retried');

  n = offer('response-succeeds');
  const sent = answerPermission(n, 'decline');
  check(writes[1] === '1\r', 'Decline uses the parsed denial even when it is first');
  const newer = offer('newer-request');
  resolveWrite();
  check(await sent === 'sent', 'Successful acknowledgement completes the response');
  check(!useNotificationStore.getState().notifications.some(item => item.id === n.id), 'Acknowledged request is removed');
  check(useNotificationStore.getState().notifications.some(item => item.id === newer.id && item.prompt), 'Later request survives an earlier write acknowledgement');

  permissionWitnesses.output(sessionId);
  check(await answerPermission(newer, 'accept') === 'stale' && writes.length === 2, 'Unsettled output invalidates an offered action');
  permissionWitnesses.observe(sessionId, 42, 'codex', prompt);
  useTerminalStore.setState({ sessions: [{ ...session, pid: 99 }] });
  check(await answerPermission(newer, 'accept') === 'stale' && writes.length === 2, 'Reused session with a different process cannot receive old keys');
  terminalInstances.delete(sessionId);
  useTerminalStore.setState({ sessions: [] });
  permissionWitnesses.clear();
  useNotificationStore.setState({ notifications: [], history: [] });
  return 'PASS explicit consent: parsed one-time/denial keys, awaited native write, double-click guard, failure retention without retry, later prompt preservation, output/PID invalidation';
}

if (/check-permission-actions\.ts$/.test(process.argv[1] ?? '')) {
  checkPermissionActions().then(
    line => { console.log(line); process.exit(0); },
    error => { console.error('FAIL', error); process.exit(1); },
  );
}
