import type { HookAddonSnapshot, HookAddonStatus } from '../../../shared/addons';

const labels: Record<string, string> = { current: 'Installed', missing: 'Not installed', outdated: 'Update available', conflict: 'Needs review', error: 'Could not check', 'provider-missing': 'Agent not installed' };

export function hookAddonPresentation(snapshot: HookAddonSnapshot, row: HookAddonStatus, busy: readonly string[]) {
  const pending = busy.includes(row.id);
  const installable = snapshot.available && snapshot.nodeAvailable && row.cliAvailable
    && (['missing', 'outdated'].includes(row.state) || (row.state === 'conflict' && row.canCompose === true));
  const removable = snapshot.available && ['current', 'outdated'].includes(row.configuration);
  const removeAction = removable && row.configuration !== 'outdated';
  const enableListener = snapshot.nodeAvailable && row.cliAvailable && row.configuration === 'current' && !snapshot.listener.listening;
  const label = pending ? 'Working...' : row.configuration === 'current' && !snapshot.nodeAvailable ? 'Node.js required'
    : row.state === 'current' && !snapshot.listener.listening ? 'Configured' : labels[row.state] || 'Unknown';
  const tone = label === 'Installed' || label === 'Configured' ? 'ok'
    : label === 'Update available' ? 'accent'
      : ['Needs review', 'Could not check', 'Node.js required'].includes(label) ? 'warn' : 'quiet';
  const action = pending ? 'Working...' : removeAction ? 'Remove' : row.state === 'outdated' ? 'Update' : row.canCompose ? 'Connect' : 'Install';
  return { pending, installable, removable: removeAction, uninstallable: removable, enableListener, label, tone, action };
}
