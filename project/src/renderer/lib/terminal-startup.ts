import { getAgentCli, idlePatternFor, permissionPatternFor, stripAnsi } from '../../shared/agent-clis';
import { launchFailure } from './swarm/launch-screen';

export function terminalStartupSettled(output: string, cliId?: string): boolean {
  if (cliId === 'opencode' && /\u001b\]7501;state=(?:idle|working|blocked|done)\b/.test(output)) return true;
  const text = stripAnsi(output).split('\n')
    .filter(line => !/^\s*(?:PS\s+)?(?:[A-Za-z]:[\\/]|\\\\).*?>/.test(line))
    .join('\n');
  if (!text.trim()) return false;
  if (launchFailure(text)) return true;
  const idle = cliId === 'codex' ? /^\s*[>\u276f\u203a]\s*$/m.test(text) : idlePatternFor(cliId).test(text);
  if (idle || permissionPatternFor(cliId).test(text)) return true;
  if (cliId === 'codex' && /Update available/i.test(text) && /Skip until (?:the )?next version/i.test(text)) return true;
  if (getAgentCli(cliId)?.readyMarkers?.some(marker => text.toLowerCase().includes(marker.toLowerCase()))) return true;
  if (cliId === 'codex' && /(?:Ask Codex to do anything|Try ["\u201c]|context left|Sign in with ChatGPT|Provide your own API key)/i.test(text)) return true;
  if (cliId === 'claude' && /(?:[\u276f\u203a]\s*(?:$|\n)|(?:auto|manual|plan) mode on|bypass permissions on|Choose the text style|Select login method)/im.test(text)) return true;
  if (cliId === 'opencode' && /(?:Ask anything|ctrl\+p\s*commands|tab\s*agents)/i.test(text)) return true;
  return /(?:^|\n)\s*(?:Error:|error:|Failed to |Please (?:sign|log) in|Sign in to continue)/m.test(text);
}
