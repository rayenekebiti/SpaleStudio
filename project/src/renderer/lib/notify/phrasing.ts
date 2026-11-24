import type { NotifyKind, NotifyTone } from './types';
import { FOLDER_TRUST_QUESTION } from '../../../shared/agent-prompt';
import type { SwarmAgentStatus, SwarmMessageType, SwarmRole } from '../swarm/types';
import type { PairVerdict } from '../pair/types';
import type { BoardStatus } from '../../../shared/types';


export function toneForRole(role: SwarmRole | undefined): NotifyTone {
  switch (role) {
    case 'coordinator': return 'coordinator';
    case 'builder': return 'builder';
    case 'scout': return 'scout';
    case 'reviewer': return 'reviewer';
    case 'verifier': return 'verifier';
    case 'custom': return 'custom';
    default: return 'neutral';
  }
}


export function swarmStatusPhrase(
  status: SwarmAgentStatus,
  detail?: string,
): { kind: NotifyKind; predicate: string; body?: string } | null {
  switch (status) {
    case 'done':
      return { kind: 'completed', predicate: 'finished', body: detail };
    case 'error':
      return {
        kind: 'error',
        predicate: 'exited with an error',
        body: detail,
      };
    case 'spawning':
    case 'running':
    case 'idle':
    case 'standby':
    default:
      return null;
  }
}

export function swarmStallPhrase(taskTitle?: string): {
  kind: NotifyKind;
  predicate: string;
  body?: string;
} {
  return {
    kind: 'needs-input',
    predicate: 'has stopped making progress',
    body: taskTitle
      ? `It still holds ${taskTitle}. The coordinator has been asked to unblock or reassign it.`
      : 'The coordinator has been asked to unblock or reassign it.',
  };
}

export function swarmMailPhrase(type: SwarmMessageType, content = '', taskTitle?: string): {
  kind: NotifyKind;
  predicate: string;
  body?: string;
} | null {
  switch (type) {
    case 'escalation': {
      const failure = /\b(?:failed|failure|failing|assertionerror|blocked|blocker)\b|(?:test|assert|prover)[\s\S]{0,100}(?:expect|oček|blok|fail)|(?:blok|fail)[\s\S]{0,100}(?:test|assert|prover)/i.test(content);
      return {
        kind: failure ? 'error' : 'needs-input',
        predicate: failure ? 'reported a blocker' : 'needs your input',
        body: [taskTitle ? `Task: ${taskTitle}.` : '', content ? oneLine(plainNotifyText(content), 220) : '',
          failure ? 'Review the reported blocker.' : 'Open the message and answer the request.'].filter(Boolean).join(' '),
      };
    }
    case 'swarm_complete': return { kind: 'completed', predicate: 'reports the swarm finished' };
    case 'worker_done': return { kind: 'completed', predicate: 'finished' };
    case 'message': return { kind: 'info', predicate: 'wrote to you' };
    case 'status': default: return null;
  }
}


export function spaceAskPhrase(ask: {
  kind: 'permission' | 'choice';
  action?: string;
  question?: string;
}): { kind: NotifyKind; predicate: string; body?: string } {
  if (ask.question === FOLDER_TRUST_QUESTION) {
    return { kind: 'needs-input', predicate: 'asks you to trust this folder', body: ask.question };
  }
  if (ask.kind === 'permission') {
    return {
      kind: 'needs-input',
      predicate: ask.action ? `needs permission to ${ask.action}` : 'needs permission to continue',
      body: ask.question,
    };
  }
  return {
    kind: 'needs-input',
    predicate: 'is waiting for your answer',
    body: ask.question,
  };
}

export function spaceFinishedPhrase(cliName?: string): {
  kind: NotifyKind;
  predicate: string;
  body?: string;
} {
  return {
    kind: 'completed',
    predicate: 'finished',
    body: cliName ? `${cliName} is back at its prompt` : undefined,
  };
}

export function spaceExitPhrase(code: number): {
  kind: NotifyKind;
  predicate: string;
  body?: string;
} {
  return {
    kind: 'error',
    predicate: 'stopped unexpectedly',
    body: `The process exited with code ${code}.`,
  };
}


export function pairReviewRequestedPhrase(round: number, fileCount: number): {
  kind: NotifyKind;
  predicate: string;
  body?: string;
} {
  const files = fileCount > 0 ? `${fileCount} file${fileCount === 1 ? '' : 's'}` : undefined;
  return {
    kind: 'info',
    predicate: 'sent its work for review',
    body: files ? `Round ${round} — ${files}.` : `Round ${round}.`,
  };
}

export function pairVerdictPhrase(verdict: PairVerdict): { kind: NotifyKind; predicate: string } {
  return verdict === 'approve'
    ? { kind: 'completed', predicate: 'approved the changes' }
    : { kind: 'completed', predicate: 'requested changes' };
}

export function pairCapPhrase(what?: string): { kind: NotifyKind; predicate: string; body: string } {
  return {
    kind: 'needs-input',
    predicate: 'reached the review cap',
    body: what
      ? `"${oneLine(what, 80)}" went its full rounds of changes without an approval. The pair is waiting for you.`
      : 'The full rounds of changes passed without an approval. The pair is waiting for you.',
  };
}


export function boardMovePhrase(to: BoardStatus): {
  kind: NotifyKind;
  predicate: string;
} | null {
  switch (to) {
    case 'review':
      return { kind: 'needs-input', predicate: 'is ready for review' };
    case 'done':
      return { kind: 'completed', predicate: 'moved to done' };
    case 'todo':
    case 'doing':
    case 'cancelled':
    default:
      return null;
  }
}

export function boardAddedPhrase(): { kind: NotifyKind; predicate: string } {
  return { kind: 'info', predicate: 'added to the board' };
}


export function emulatorCrashPhrase(error: string): {
  kind: NotifyKind;
  predicate: string;
  body?: string;
} {
  return {
    kind: 'error',
    predicate: 'crashed',
    body: error ? oneLine(error, 160) : undefined,
  };
}

export function emulatorReadyPhrase(): { kind: NotifyKind; predicate: string } {
  return { kind: 'completed', predicate: 'finished booting' };
}

export function emulatorGonePhrase(): { kind: NotifyKind; predicate: string } {
  return { kind: 'info', predicate: 'disconnected' };
}

export function emulatorUnauthorizedPhrase(): { kind: NotifyKind; predicate: string; body: string } {
  return {
    kind: 'needs-input',
    predicate: 'is waiting for you to allow debugging',
    body: 'Accept the USB debugging prompt on the device.',
  };
}


export function routineFiredPhrase(): { kind: NotifyKind; predicate: string } {
  return { kind: 'info', predicate: 'fired' };
}

export function routineRanPhrase(
  ran: { kind: 'swarm'; name: string } | { kind: 'space'; cliName: string },
): { kind: NotifyKind; predicate: string } {
  if (ran.kind === 'swarm') {
    return { kind: 'completed', predicate: `sent its prompt to ${ran.name}` };
  }
  return { kind: 'completed', predicate: `started ${ran.cliName} in the background` };
}

export function routineFailedPhrase(reason: string | undefined): { kind: NotifyKind; predicate: string } {
  const folded = foldIntoSentence(reason ?? '');
  return { kind: 'error', predicate: folded ? `did not run — ${folded}` : 'did not run' };
}

export function foldIntoSentence(reason: string): string {
  const flat = oneLine(reason, 140).replace(/[.。]\s*$/, '');
  if (!flat) return '';
  const firstWord = flat.split(' ', 1)[0];
  if (/^[A-Z][a-z]*$/.test(firstWord)) {
    return flat[0].toLowerCase() + flat.slice(1);
  }
  return flat;
}


export function plainNotifyText(text: string): string {
  let t = text.replace(/\r\n?/g, '\n');
  t = t.replace(/^\s*\*\*([^*\n]+)\*\*\s*\n+\s*/, '$1 — ');
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1');
  t = t.replace(/`([^`]*)`/g, '$1');
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  t = t.replace(/^\s*[-*]\s+/gm, '• ');
  return t.split(/\s+/).filter(Boolean).join(' ').trim();
}

export function oneLine(text: string, max: number): string {
  const flat = text.split(/\s+/).filter(Boolean).join(' ');
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1)}…`;
}
