import { PROTECTED_HELPERS } from '../swarm/helper-protected';
import { rawReadyScript, rawReviewScript } from './helper-raw';

export function readyScript(): string {
  return PROTECTED_HELPERS['pair/readyScript'] ?? rawReadyScript();
}

export function reviewScript(): string {
  return PROTECTED_HELPERS['pair/reviewScript'] ?? rawReviewScript();
}
