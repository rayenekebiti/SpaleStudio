const ROUTING = new Set(['bridge', 'reply_to', 'text', 'attachments', 'files']);

export function agentBusWords(raw: string): string {
  let words = raw.trim();
  let files = 0;
  for (let depth = 0; depth < 3 && words.startsWith('{'); depth++) {
    let envelope: unknown;
    try { envelope = JSON.parse(words); } catch { break; }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) break;
    const fields = envelope as Record<string, unknown>;
    if (typeof fields.text !== 'string' || Object.keys(fields).some(key => !ROUTING.has(key))) break;
    for (const list of [fields.attachments, fields.files]) if (Array.isArray(list)) files += list.length;
    words = fields.text.trim();
  }
  words = words.replace(/\s+/g, ' ');
  if (files) words += ` (${files} ${files === 1 ? 'file' : 'files'} attached)`;
  return words;
}
