import { Actions, type Model, type TabNode } from 'flexlayout-react';

export function retireEmulatorDockTabs(model: Model): string[] {
  const ids: string[] = [];
  model.visitNodes(node => {
    if (node.getType() === 'tab' && (node as TabNode).getComponent() === 'android-preview') ids.push(node.getId());
  });
  for (const id of ids) model.doAction(Actions.deleteTab(id));
  return ids;
}
