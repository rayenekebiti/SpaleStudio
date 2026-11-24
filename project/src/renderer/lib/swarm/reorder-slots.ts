export type SlotDropEdge = 'before' | 'after';

export function reorderSlots<T extends { id: string }>(slots: T[], from: string, target: string, edge: SlotDropEdge): T[] {
  const source = slots.find(slot => slot.id === from);
  if (!source || from === target || !slots.some(slot => slot.id === target)) return slots;
  const next = slots.filter(slot => slot.id !== from);
  const index = next.findIndex(slot => slot.id === target) + (edge === 'after' ? 1 : 0);
  next.splice(index, 0, source);
  return next.every((slot, i) => slot === slots[i]) ? slots : next;
}
