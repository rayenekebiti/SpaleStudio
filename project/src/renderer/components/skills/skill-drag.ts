import { terminalInstances, useTerminalStore } from '../../stores/terminal-store';
import { useToastStore } from '../../stores/toast-store';
import { pasteIntoTarget } from '../../lib/terminal-context-transfer';
import { SKILL_DRAG_MIME, type Skill } from '../right-panel/skills-data';


const scopes = new Map<string, Map<string, Skill>>();

export function registerSkills(scope: string, skills: Skill[]): void {
  const map = new Map<string, Skill>();
  for (const s of skills) map.set(s.id, s);
  scopes.set(scope, map);
}

export function forgetSkills(scope: string): void {
  scopes.delete(scope);
}

function lookup(id: string): Skill | undefined {
  for (const map of scopes.values()) {
    const hit = map.get(id);
    if (hit) return hit;
  }
  return undefined;
}

let hooksInstalled = false;
let overTile: HTMLElement | null = null;

function tileUnder(target: EventTarget | null): HTMLElement | null {
  const el = target as HTMLElement | null;
  return el?.closest?.('.terminal-panel') as HTMLElement | null;
}

function sessionIdOf(tile: HTMLElement): string | null {
  for (const [id, term] of terminalInstances) {
    if (term.element && tile.contains(term.element)) return id;
  }
  return null;
}

function clearOver(): void {
  overTile?.classList.remove('rp-skill-over');
  overTile = null;
}

export function installSkillDropHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  document.addEventListener('dragover', (e) => {
    const types = Array.from(e.dataTransfer?.types ?? []);
    if (!types.includes(SKILL_DRAG_MIME)) return;
    const tile = tileUnder(e.target);
    if (tile !== overTile) { clearOver(); if (tile) { overTile = tile; tile.classList.add('rp-skill-over'); } }
    if (!tile) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }, true);
  document.addEventListener('drop', (e) => {
    const types = Array.from(e.dataTransfer?.types ?? []);
    if (!types.includes(SKILL_DRAG_MIME)) return;
    const tile = tileUnder(e.target);
    clearOver();
    if (!tile) return;
    e.preventDefault();
    e.stopPropagation();
    const id = e.dataTransfer?.getData(SKILL_DRAG_MIME) ?? '';
    const skill = lookup(id);
    const sessionId = sessionIdOf(tile);
    const toast = useToastStore.getState().addToast;
    if (!skill || !sessionId) { toast('error', 'Could not tell which terminal that was.'); return; }
    pasteIntoTarget(sessionId, skill.content);
    const name = useTerminalStore.getState().sessions.find((s) => s.id === sessionId)?.name ?? 'the terminal';
    toast('success', `${skill.title} pasted into ${name} — press Enter to send`);
  }, true);
  document.addEventListener('dragend', clearOver, true);
}

export function pasteSkillIntoActiveTerminal(content: string): string | null {
  const { sessions, activeId } = useTerminalStore.getState();
  const target = sessions.find((s) => s.id === activeId) ?? sessions[0];
  if (!target) return null;
  pasteIntoTarget(target.id, content);
  return target.name ?? 'the terminal';
}
