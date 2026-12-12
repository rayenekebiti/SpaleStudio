import type { SpaleNotification } from '../../renderer/stores/notification-store';
import { reason } from '../link';
import { webCall } from '../store';

// Stands in for src/renderer/lib/permission-consent.ts in the web page's build (see WEB_STAND_INS in
// vite.renderer.config.ts). The app's answer buttons (PromptAnswers) send a choice into the agent's terminal on this
// computer; on the page the same buttons send it over the link (session.answer), which checks on the other computer
// that the question on screen is still the one answered.

export type PermissionNotification = Pick<SpaleNotification, 'id' | 'sessionId' | 'prompt' | 'promptId' | 'promptError' | 'target'>;

const GONE = /no longer on screen|still changing|not asking anything/i;

export async function answerPromptOption(n: PermissionNotification, index: number): Promise<'sent' | 'stale' | 'failed'> {
  const label = n.prompt?.options[index]?.label;
  if (!n.sessionId || !label) return 'failed';
  try {
    await webCall('session.answer', { sessionId: n.sessionId, answer: label });
    return 'sent';
  } catch (failure) {
    return GONE.test(reason(failure)) ? 'stale' : 'failed';
  }
}
