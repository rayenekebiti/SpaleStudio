const enc = new TextEncoder();

async function hmacHex(key: string, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(text));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function newMailSecret(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function mailToken(secret: string, label: string): Promise<string> {
  return hmacHex(secret, `agent\n${label}`);
}

export interface SignedMailFields {
  id: string;
  from: string;
  to: string;
  type: string;
  body: string;
}

export function mailSigningText(m: SignedMailFields): string {
  return [m.id, m.from, m.to, m.type, m.body].join('\n');
}

export function mailSignature(token: string, m: SignedMailFields): Promise<string> {
  return hmacHex(token, mailSigningText(m));
}

function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyMailSignature(secret: string, m: SignedMailFields, sig: string | undefined): Promise<boolean> {
  if (!sig || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const token = await mailToken(secret, m.from);
  const expect = await mailSignature(token, m);
  return sameHex(expect, sig);
}
