const OPEN = '[[spale-context ';
const CLOSE = '[[/spale-context]]';

export function visibleText(text: string): string {
  if (!text.startsWith(OPEN)) return text;
  const end = text.indexOf(CLOSE);
  return end < 0 ? text : text.slice(end + CLOSE.length).replace(/^\s+/, '');
}
