import React, { useState } from 'react';
import { AddonUninstallDialog } from '../addons/AddonUninstallDialog';
import { readInstalledSkills, type InstalledSkillGroup } from './skills-library';
import { useFileExplorerStore } from '../../stores/file-explorer-store';

export function SkillUninstallDialog({ name, groups, project, initialId, onChanged, onClose }: {
  name: string; groups: readonly InstalledSkillGroup[]; project: string; initialId: string;
  onChanged: () => Promise<void>; onClose: () => void;
}) {
  const [copies] = useState(() => groups.filter(group => group.program !== 'spalestudio').flatMap(group => group.rows.filter(row => row.name === name).map(row => ({ group, row }))));
  return <AddonUninstallDialog title={`Uninstall ${name}`} note="Choose installed CLI copies. The skill in your Studio library, edited or unmanaged copies, and other files are kept. Shared agent folders affect every CLI that reads them."
    targets={copies.map(({ group, row }) => ({ id: row.path, label: group.label, detail: row.path,
      disabledReason: row.uninstallable && row.sha256 ? undefined : 'Modified, unmanaged, or not verified by this build. Review this copy before removing it.' }))}
    initialIds={[initialId]} onClose={onClose} onRemove={async id => {
      const copy = copies.find(copy => copy.row.path === id);
      if (!copy || (copy.group.scope === 'project' && (useFileExplorerStore.getState().rootPath ?? '') !== project)) return { ok: false, error: 'The project changed. Reopen this selection in its original project.' };
      const fresh = await readInstalledSkills(project);
      const row = fresh.ok && fresh.rows.find(row => row.path === id && row.name === name && row.scope === copy.group.scope && row.program === copy.group.program);
      if (!row || !row.uninstallable || row.sha256 !== copy.row.sha256) return { ok: false, error: 'This copy changed after selection. Refresh and review it again.' };
      if (copy.group.scope === 'project' && (useFileExplorerStore.getState().rootPath ?? '') !== project) return { ok: false, error: 'The project changed. Nothing was removed.' };
      let result: { success: boolean; error?: string };
      try { result = await window.spalestudio.skillsInstalledOperation({ action: 'uninstall', name, scope: copy.group.scope, program: copy.group.program, project, expectedSha256: copy.row.sha256 }); }
      catch { result = { success: false, error: 'This native build could not uninstall the selected copy. Update Studio and retry.' }; }
      await onChanged();
      if (result?.success !== true) return { ok: false, error: result?.error || 'Could not uninstall this copy.' };
      const after = await readInstalledSkills(project);
      if (!after.ok || after.rows.some(row => row.path === id)) return { ok: false, error: 'Removal could not be verified. Refresh to check the remaining copies.' };
      return { ok: true };
    }} />;
}
