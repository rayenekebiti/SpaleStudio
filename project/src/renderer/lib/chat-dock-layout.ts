import type { IJsonModel } from 'flexlayout-react';

export const LEGACY_CHAT_TAB = 'dock_spale_chat';
export function isChatDockTab(id: unknown, component: unknown): boolean {
  return id === LEGACY_CHAT_TAB || component === 'spale-chat';
}

export function withoutChatDockTabs(json: IJsonModel): IJsonModel {
  const visit = (value: any): any => {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(visit);
    const result = { ...value };
    if (Array.isArray(value.children)) {
      const children = value.children.filter((child: any) => !(child?.type === 'tab' && isChatDockTab(child.id, child.component)));
      result.children = children.map(visit);
      if (typeof value.selected === 'number' && children.length !== value.children.length) {
        const selected = children.indexOf(value.children[value.selected]);
        result.selected = selected >= 0 ? selected : Math.min(value.selected, children.length - 1);
      }
    }
    if (value.layout) result.layout = visit(value.layout);
    if (Array.isArray(value.borders)) result.borders = value.borders.map(visit);
    if (value.popouts && typeof value.popouts === 'object') result.popouts = Object.fromEntries(Object.entries(value.popouts).map(([key,entry]) => [key,visit(entry)]));
    return result;
  };
  return visit(json);
}
