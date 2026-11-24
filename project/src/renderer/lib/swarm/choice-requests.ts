import { mailSignature, mailToken, verifyMailSignature } from './mail-sign';

export interface ChoiceQuestion {
  question: string;
  header: string;
  options: Array<{ label: string; description: string }>;
  multiSelect: boolean;
}
export interface ChoiceRequest {
  id: string;
  agent: string;
  kind: 'question' | 'permission';
  nativeSessionId: string;
  nonce: string;
  timestamp: number;
  expiresAt: number;
  questions: ChoiceQuestion[];
  tool: string;
  detail: string;
  body: string;
  sig: string;
}
export interface PendingChoice extends ChoiceRequest {
  workspaceId: string;
  agentId: string;
  sessionId: string;
}
export interface ChoiceAnswer {
  action: 'answer' | 'allow' | 'allow-session' | 'deny' | 'dismiss';
  answers?: Array<{ selected: number[]; other: string }>;
}
export const CHOICE_ID_RE = /^choice-[0-9]+-[a-f0-9]{16}$/;

export function parseChoiceRequest(raw: unknown, now = Date.now()): ChoiceRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const envelope = raw as Record<string, unknown>;
  if (typeof envelope.id !== 'string' || !CHOICE_ID_RE.test(envelope.id)
    || typeof envelope.agent !== 'string' || !envelope.agent || envelope.agent.length > 160
    || typeof envelope.body !== 'string' || envelope.body.length > 128 * 1024
    || typeof envelope.sig !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.sig)) return null;
  try {
    const p = JSON.parse(envelope.body);
    if (p.kind !== 'question' && p.kind !== 'permission') return null;
    if (typeof p.nativeSessionId !== 'string' || !p.nativeSessionId || p.nativeSessionId.length > 240
      || typeof p.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(p.nonce)
      || !Number.isFinite(p.timestamp) || p.timestamp > now + 5000
      || !Number.isFinite(p.expiresAt) || p.expiresAt <= now || p.expiresAt > p.timestamp + 120_000
      || typeof p.tool !== 'string' || p.tool.length > 200 || typeof p.detail !== 'string' || p.detail.length > 32_000
      || !Array.isArray(p.questions) || p.questions.length > 4) return null;
    if (p.kind === 'question' && p.questions.length === 0) return null;
    for (const q of p.questions) {
      if (!q || typeof q.question !== 'string' || !q.question || q.question.length > 4000
        || typeof q.header !== 'string' || q.header.length > 120 || typeof q.multiSelect !== 'boolean'
        || !Array.isArray(q.options) || q.options.length < 1 || q.options.length > 20) return null;
      for (const o of q.options) if (!o || typeof o.label !== 'string' || !o.label || o.label.length > 500
        || typeof o.description !== 'string' || o.description.length > 4000) return null;
    }
    return { ...p, id: envelope.id, agent: envelope.agent, body: envelope.body, sig: envelope.sig };
  } catch { return null; }
}

export function verifyChoiceRequest(secret: string, request: ChoiceRequest): Promise<boolean> {
  return verifyMailSignature(secret, { id: request.id, from: request.agent, to: '@operator', type: 'choice_request', body: request.body }, request.sig);
}

export function validChoiceAnswer(request: ChoiceRequest, answer: ChoiceAnswer): boolean {
  if (answer.action === 'dismiss') return true;
  if (request.kind === 'permission') return ['allow', 'allow-session', 'deny'].includes(answer.action);
  if (answer.action !== 'answer' || answer.answers?.length !== request.questions.length) return false;
  return request.questions.every((q, i) => {
    const a = answer.answers![i];
    return !!a && typeof a.other === 'string' && a.other.length <= 4000 && Array.isArray(a.selected)
      && a.selected.every((n) => Number.isInteger(n) && n >= 0 && n < q.options.length)
      && new Set(a.selected).size === a.selected.length && (q.multiSelect || a.selected.length + (a.other.trim() ? 1 : 0) === 1)
      && (a.selected.length > 0 || a.other.trim().length > 0);
  });
}

export async function signedChoiceAnswer(secret: string, request: ChoiceRequest, answer: ChoiceAnswer) {
  if (!validChoiceAnswer(request, answer)) throw new Error('Choose an answer for each question.');
  const body = JSON.stringify(answer);
  const token = await mailToken(secret, request.agent);
  const sig = await mailSignature(token, { id: request.id, from: '@operator', to: request.agent, type: 'choice_answer', body });
  return { id: request.id, body, sig };
}
