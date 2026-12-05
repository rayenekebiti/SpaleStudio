import { stripAnsi } from '../../../shared/agent-clis';

export const TUI_SCREEN_BYTES = 512;

export function launchFailure(output: string): string | null {
  const text = stripAnsi(output).replace(/\r\n?/g, '\n');
  const line = text.split('\n').find((value) => /^\s*\[SpaleStudio\]\s+(?:ERROR:.*CLI (?:is not installed|not found)|(?:'[^']+'|CLI) exited (?:abnormally|with code -?\d+))/.test(value));
  return line?.trim() ?? null;
}

export function createLaunchScreenTracker(readyMarkers: readonly string[] = []) {
  let bytes = 0;
  let tail = '';
  const markers = readyMarkers.map((s) => s.replace(/\s+/g, '').toLowerCase());
  return (data: string): 'ready' | 'drawing' | 'waiting' => {
    bytes += data.length;
    if (markers.length > 0) {
      tail = (tail + data).slice(-4000);
      const visible = stripAnsi(tail).replace(/\s+/g, '').toLowerCase();
      return markers.some((m) => visible.includes(m)) ? 'ready' : 'waiting';
    }
    return bytes >= TUI_SCREEN_BYTES || data.includes('\x1b[?1049h') || data.includes('\x1b[2J')
      ? 'drawing' : 'waiting';
  };
}
