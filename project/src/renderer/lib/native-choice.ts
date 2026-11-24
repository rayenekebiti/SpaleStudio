export interface NativeChoiceScreen {
  indices: number[];
  selected?: number;
  hiddenCount: number;
}
export function parseNativeChoiceScreen(screen: string | null | undefined): NativeChoiceScreen | null {
  if (!screen || screen.length > 32_768) return null;
  const lines = screen.split(/\r?\n/);
  let title = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:Select|Choose|Pick)\s+(?:a\s+|an\s+|your\s+)?(?:model|theme|option|effort|reasoning|permission mode|output style)\b/i.test(lines[i])) title = i;
  }
  if (title < 0) return null;
  const dialog = lines.slice(title).join('\n');
  if (!/Enter\s+to\s+(?:set\s+default|confirm|select)\b[^]*\bEsc(?:ape)?\s+to\s+cancel[\s─━│┆┊└┘╰╯┴┬┼]*$/i.test(dialog)) return null;
  const indices: number[] = [];
  let selected: number | undefined, hiddenCount = 0;
  for (const line of lines.slice(title + 1)) {
    const option = /^\s*([>❯›]?)\s*(\d{1,4})[.)]\s+\S/.exec(line);
    if (option) {
      const index = Number(option[2]);
      if (index < 1 || indices.includes(index)) return null;
      indices.push(index);
      if (option[1]) selected = index;
    }
    const hidden = /^\s*(?:…|\.\.\.)?\s*\+(\d+)\s+(?:models|options|items)\b/i.exec(line);
    if (hidden) hiddenCount = Number(hidden[1]);
  }
  return indices.length >= 2 || (indices.length === 1 && hiddenCount > 0)
    ? { indices, selected, hiddenCount } : null;
}
export function isNativeChoiceInput(data: string): boolean {
  return data.length === 1 || /^\x1b(?:\[(?:1;[2-8])?[ABCDHF]|O[ABCDHF]|\[Z)$/.test(data);
}
