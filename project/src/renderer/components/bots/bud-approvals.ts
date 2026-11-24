import type { ChatPermissionMode } from '../../../shared/chat-types';

export const BUD_MODES: readonly ChatPermissionMode[] = ['ask', 'acceptEdits', 'fullAccess'];
export type BudApprovals = 'ask' | 'auto' | 'acceptEdits' | 'fullAccess';
export const BUD_APPROVALS: readonly BudApprovals[] = ['ask', 'auto', 'acceptEdits', 'fullAccess'];
export const BUD_MODE_WORD: Record<BudApprovals, string> = { ask: 'Ask', auto: 'Auto', acceptEdits: 'Ask, except for edits', fullAccess: 'Never ask' };
export const AUTO_DETAIL = 'It still asks before every change. A request that plainly fits what you asked for is passed for you; anything that deletes, forces, installs, reaches the network or leaves its folder always waits for you';
export const modeOf = (approvals: BudApprovals): ChatPermissionMode => (approvals === 'auto' ? 'ask' : approvals);
