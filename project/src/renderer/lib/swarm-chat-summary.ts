export const SWARM_CHAT_SUMMARY_MIME = 'application/x-spalestudio-conversation-summary';
const MAX_SOURCE_CHARS = 20_000;
const MAX_SUMMARY_BYTES = 12_000;
const PARTIAL = '[Partial conversation: only the available recent messages are included.]\n\n';

export interface ConversationSummarySource { sourceLabel: string; text: string }
interface ConversationMessage {
  fromAgentLabel: string;
  toAgentLabel?: string | null;
  content: string;
  historyLarge?: boolean;
}

function cleanText(value: string): string {
  return value.replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}
function label(value: string): string {
  return cleanText(value.slice(0, 240)).replace(/\s+/g, ' ').trim().slice(0, 80) || 'Conversation';
}
function boundedSource(source: ConversationSummarySource): ConversationSummarySource {
  const partial = source.text.length > MAX_SOURCE_CHARS;
  const text = cleanText(source.text.slice(-MAX_SOURCE_CHARS)).trim();
  return { sourceLabel: label(source.sourceLabel), text: partial && text ? PARTIAL + text.slice(-(MAX_SOURCE_CHARS - PARTIAL.length)) : text };
}

export function buildConversationSummarySource(sourceLabel: string, messages: readonly ConversationMessage[]): ConversationSummarySource {
  const parts: string[] = [];
  let remaining = MAX_SOURCE_CHARS, partial = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.historyLarge) partial = true;
    const content = cleanText(message.content.slice(-MAX_SOURCE_CHARS)).trim();
    if (!content) continue;
    const address = label(message.fromAgentLabel) + (message.toAgentLabel ? ' -> ' + label(message.toAgentLabel) : '');
    const part = address + ':\n' + content;
    const separator = parts.length ? 2 : 0;
    if (part.length + separator > remaining) {
      const space = Math.max(0, remaining - separator);
      if (space) parts.unshift(part.slice(-space));
      partial = true;
      break;
    }
    parts.unshift(part);
    remaining -= part.length + separator;
    if (message.content.length > MAX_SOURCE_CHARS) { partial = true; break; }
    if (!remaining) { partial ||= i > 0; break; }
  }
  const text = parts.join('\n\n');
  return { sourceLabel: label(sourceLabel), text: partial && text ? PARTIAL + text.slice(-(MAX_SOURCE_CHARS - PARTIAL.length)) : text };
}

let drag: { token: string; source: ConversationSummarySource } | null = null;
export function beginConversationDrag(dataTransfer: DataTransfer, source: ConversationSummarySource): void {
  drag = null;
  const snapshot = boundedSource(source);
  if (!snapshot.text) return;
  const token = crypto.randomUUID();
  dataTransfer.setData(SWARM_CHAT_SUMMARY_MIME, token);
  dataTransfer.effectAllowed = 'copy';
  drag = { token, source: snapshot };
}
export function endConversationDrag(): void { drag = null; }
export function hasConversationDrag(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes(SWARM_CHAT_SUMMARY_MIME);
}
export function takeConversationDrag(dataTransfer: DataTransfer): ConversationSummarySource | null {
  const snapshot = drag;
  if (!snapshot || dataTransfer.getData(SWARM_CHAT_SUMMARY_MIME) !== snapshot.token) return null;
  drag = null;
  return snapshot.source;
}

export function summaryTextFromResult(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const value = result as Record<string, unknown>;
  if (value.kind === 'handoff' || value.ok === false
    || !(value.ok === true || value.kind === 'summary')
    || typeof value.text !== 'string' || value.text.length > MAX_SUMMARY_BYTES) return null;
  const text = cleanText(value.text).trim();
  if (!text || new TextEncoder().encode(text).byteLength > MAX_SUMMARY_BYTES) return null;
  return text;
}

export type SummaryDropOutcome = 'inserted' | 'busy' | 'stale' | 'error' | 'rejected';
interface SummaryDropPorts {
  current(): string | null;
  summarize(source: ConversationSummarySource): Promise<unknown>;
  insert(text: string): boolean;
}

export class SummaryDropRequest {
  private active = false;
  private generation = 0;
  get busy(): boolean { return this.active; }
  cancel(): void { this.generation++; }
  async run(source: ConversationSummarySource, ports: SummaryDropPorts): Promise<SummaryDropOutcome> {
    if (this.active) return 'busy';
    this.active = true;
    const generation = this.generation;
    try {
      const identity = ports.current();
      if (!identity) return 'stale';
      const snapshot = boundedSource(source);
      if (!snapshot.text) return 'rejected';
      const result = await ports.summarize(snapshot);
      if (generation !== this.generation || ports.current() !== identity) return 'stale';
      const text = summaryTextFromResult(result);
      if (!text) return 'rejected';
      return ports.insert(text) ? 'inserted' : 'rejected';
    } catch {
      return generation !== this.generation ? 'stale' : 'error';
    } finally {
      this.active = false;
    }
  }
}
