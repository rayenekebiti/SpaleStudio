const OPEN = '[[spale-context ';
const CLOSE = '[[/spale-context]]';

export function withContext(text: string, block: string, stamp: string): string {
  return `${OPEN}${stamp}]]\n${block.trim()}\n${CLOSE}\n\n${text}`;
}

export function visibleText(text: string): string {
  if (!text.startsWith(OPEN)) return text;
  const end = text.indexOf(CLOSE);
  return end < 0 ? text : text.slice(end + CLOSE.length).replace(/^\s+/, '');
}

export function contextStampOf(text: string): string | null {
  const found = /^\[\[spale-context ([a-z0-9]{1,16})\]\]/.exec(text);
  return found ? found[1] : null;
}

type Transform = (threadId: string, text: string) => string;
const transforms = new Set<Transform>();

export function addOutgoingTransform(transform: Transform): () => void {
  transforms.add(transform);
  return () => { transforms.delete(transform); };
}

export function outgoingText(threadId: string, text: string): string {
  let out = text;
  for (const transform of transforms) out = transform(threadId, out);
  return out;
}
