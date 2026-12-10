// Files sent to an agent from outside the window (`agent.attach` in docs/protocol.md): their sizes, and the name
// each is kept under. The page and the app both read these, so the two never disagree about a limit.

/** The most one file sent to an agent may be. */
export const ATTACH_MOST_BYTES = 20 * 1024 * 1024;
/** How much of a file one message carries: a multiple of 3, so the parts' base64 joins into the file's, and 4 MiB a message is never reached. */
export const ATTACH_PART_BYTES = 2_097_150;

/** How many bytes a piece of base64 holds. */
export const rawBytes = (base64: string): number => Math.floor(base64.length / 4) * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);

/** A name a file can have here and on any computer it is sent to: letters, digits, dot, dash and underscore. */
export function attachmentName(name: string): string {
  const leaf = name.split(/[\\/]/).pop() ?? '';
  let clean = [...leaf].map((c) => (/[A-Za-z0-9._-]/.test(c) ? c : '-')).join('').replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  if (clean.length > 80) clean = clean.slice(clean.length - 80).replace(/^[-.]+/, '');
  if (!clean || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(clean)) clean = `file${clean ? `-${clean}` : ''}`;
  return clean;
}
