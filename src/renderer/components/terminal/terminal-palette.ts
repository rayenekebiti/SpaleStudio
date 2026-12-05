import { useMemo } from 'react';
import { TERMINAL_THEMES, TERMINAL_THEME_FOR_APP } from '../../../shared/constants';
import { THEMES, type TerminalThemeColors } from '../../../shared/types';
import { useSettingsStore } from '../../stores/settings-store';
import { useThemeStore } from '../../stores/theme-store';

export function terminalPalette(theme: string, chosen: string | undefined): TerminalThemeColors {
  const name = theme === 'dark' ? chosen : (TERMINAL_THEME_FOR_APP[theme] ?? 'spale-dark');
  return TERMINAL_THEMES[name ?? ''] || TERMINAL_THEMES['spale-dark'];
}

export function useTerminalPalette(): TerminalThemeColors {
  const { settings } = useSettingsStore();
  const { resolved: theme } = useThemeStore();
  const chosen = settings.terminal.terminalTheme;
  return useMemo(() => terminalPalette(theme, chosen), [theme, chosen]);
}

export const ANSI_RGB = 0x1000000;
const NAMED: Array<keyof TerminalThemeColors> = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
];
const CUBE = [0, 95, 135, 175, 215, 255];
const hex = (r: number, g: number, b: number) => '#' + [r, g, b].map(part => part.toString(16).padStart(2, '0')).join('');

export function ansiColor(palette: TerminalThemeColors, value: number | undefined): string | undefined {
  if (value === undefined || value < 0) return undefined;
  if (value >= ANSI_RGB) {
    const rgb = value - ANSI_RGB;
    return hex((rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff);
  }
  if (value < 16) return palette[NAMED[value]];
  if (value < 232) {
    const index = value - 16;
    return hex(CUBE[Math.floor(index / 36) % 6], CUBE[Math.floor(index / 6) % 6], CUBE[index % 6]);
  }
  const grey = Math.min(255, 8 + (value - 232) * 10);
  return hex(grey, grey, grey);
}

function invertLightColour(colour: string): string {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(colour);
  if (!match) return colour;
  const value = Number.parseInt(match[1], 16);
  const r = 255 - ((value >> 16) & 255), g = 255 - ((value >> 8) & 255), b = 255 - (value & 255);
  const channel = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return hex(channel(-.574*r + 1.43*g + .144*b),
    channel(.426*r + .43*g + .144*b), channel(.426*r + 1.43*g - .856*b)) + (match[2] ?? '');
}

export function terminalPresentation(theme: string, chosen: string | undefined, cliId?: string) {
  const palette = terminalPalette(theme, chosen);
  const invert = (cliId === 'codex' || cliId === 'claude')
    && THEMES.some(item => item.id === theme && item.kind === 'light');
  return {
    palette: invert ? Object.fromEntries(Object.entries(palette).map(([key, colour]) => [key, invertLightColour(colour)])) as unknown as TerminalThemeColors : palette,
    filter: invert ? 'invert(1) hue-rotate(180deg)' : undefined,
  };
}
