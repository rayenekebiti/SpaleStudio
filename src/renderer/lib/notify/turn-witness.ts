import { stripAnsi } from '../../../shared/agent-clis';

export function createTurnNotificationWitness() {
  let draft = '';
  let armed = false;
  let pasting = false;
  return {
    input(data: string, blocked = false): boolean {
      if (blocked) {
        if (data.includes('\x03') || data === '\x1b') armed = false;
        draft = ''; pasting = false; return false;
      }
      let submitted = false;
      for (const part of data.split(/(\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b)/)) {
        if (part === '\x1b[200~') { pasting = true; continue; }
        if (part === '\x1b[201~') { pasting = false; continue; }
        if (part.startsWith('\x1b')) {
          draft = '';
          if (part === '\x1b') armed = false;
          continue;
        }
        for (const char of stripAnsi(part)) {
          if (char === '\x03') { armed = false; draft = ''; continue; }
          if (char === '\x15' || char === '\x17' || char === '\x0b') { draft = ''; continue; }
          if (char === '\x7f' || char === '\b') { draft = draft.slice(0, -1); continue; }
          if (char === '\r' || char === '\n') {
            if (pasting) { draft += ' '; continue; }
            if (draft.trim() && !draft.trimStart().startsWith('/')) { armed = true; submitted = true; }
            draft = '';
          } else if (char >= ' ') draft = (draft + char).slice(-8192);
        }
      }
      return submitted;
    },
    start() { armed = true; draft = ''; pasting = false; },
    finish(): boolean { const hadTurn = armed; armed = false; return hadTurn; },
    reset() { armed = false; draft = ''; pasting = false; },
  };
}
