export type SkipPermissionsWizard = 'swarm' | 'space';

const key = (wizard: SkipPermissionsWizard) => `spale.skip-permissions.${wizard}`;

export function rememberedSkipPermissions(wizard: SkipPermissionsWizard): boolean {
  try { return localStorage.getItem(key(wizard)) === '1'; } catch { return false; }
}

export type SpaceApproval = 'ask' | 'edits' | 'auto';
export function rememberedSpaceApproval(): SpaceApproval {
  try { const v = localStorage.getItem('spale.space-approval'); return v === 'edits' || v === 'auto' ? v : 'ask'; } catch { return 'ask'; }
}
export function rememberSpaceApproval(value: SpaceApproval): void {
  try { localStorage.setItem('spale.space-approval', value); } catch { }
}

export function rememberSkipPermissions(wizard: SkipPermissionsWizard, on: boolean): void {
  try { localStorage.setItem(key(wizard), on ? '1' : '0'); } catch { }
}
