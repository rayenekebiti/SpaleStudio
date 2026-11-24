export const chatBrowserScope = (threadId: string | null): string => `row:chat:${threadId || 'draft'}`;
export function chatBrowserThread(scope: string): string | null {
  return scope.startsWith('row:chat:') ? scope.slice('row:chat:'.length) || null : null;
}
