import React, { useEffect, useRef, useState } from 'react';
import type { SlotDropEdge } from '../../lib/swarm/reorder-slots';
import { isDomNode } from '../../lib/owner-document';

type DropTarget = { id: string; edge: SlotDropEdge };

export const ReorderableAgentList: React.FC<{
  children: React.ReactNode;
  onMove: (from: string, target: string, edge: SlotDropEdge) => void;
}> = ({ children, onMove }) => {
  const list = useRef<HTMLDivElement>(null);
  const source = useRef<HTMLElement | null>(null);
  const target = useRef<DropTarget | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const frame = useRef(0);
  const blocked = useRef(false);
  const [announcement, setAnnouncement] = useState('');

  const cards = () => Array.from(list.current?.querySelectorAll<HTMLElement>(':scope > .ssw-agent') ?? []);
  const clearTarget = () => {
    cards().forEach(card => card.removeAttribute('data-drop-edge'));
    target.current = null;
  };
  const finish = () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    source.current?.classList.remove('is-dragging');
    source.current = null;
    pointer.current = null;
    list.current?.classList.remove('is-reordering');
    clearTarget();
  };
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && source.current) {
        event.preventDefault();
        event.stopPropagation();
        finish();
      }
    };
    const view = list.current?.ownerDocument.defaultView ?? window;
    view.addEventListener('keydown', cancel, true);
    view.addEventListener('blur', finish);
    return () => {
      view.removeEventListener('keydown', cancel, true);
      view.removeEventListener('blur', finish);
      finish();
    };
  }, []);

  const pointAt = (y: number) => {
    const rows = cards().filter(card => card !== source.current);
    const before = rows.find(card => {
      const rect = card.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    });
    const card = before ?? rows.at(-1);
    clearTarget();
    if (card?.dataset.slotId) {
      const edge = before ? 'before' : 'after';
      card.dataset.dropEdge = edge;
      target.current = { id: card.dataset.slotId, edge };
    }
  };
  const scroll = () => {
    const box = list.current;
    const p = pointer.current;
    if (!box || !p || !source.current) { frame.current = 0; return; }
    const rect = box.getBoundingClientRect();
    if (p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom) {
      const edge = Math.min(40, rect.height / 3);
      const speed = p.y < rect.top + edge ? -Math.ceil((rect.top + edge - p.y) / 4)
        : p.y > rect.bottom - edge ? Math.ceil((p.y - rect.bottom + edge) / 4) : 0;
      if (speed) { box.scrollTop += speed; pointAt(p.y); }
    }
    frame.current = requestAnimationFrame(scroll);
  };
  const focusCard = (id: string) => requestAnimationFrame(() => {
    const head = cards().find(card => card.dataset.slotId === id)?.querySelector<HTMLElement>('.ssw-agent-head');
    head?.focus({ preventScroll: true });
    head?.scrollIntoView({ block: 'nearest' });
  });

  return <>
    <div ref={list} className="ssw-agents"
      onPointerDownCapture={event => {
        blocked.current = !!(event.target as Element).closest('button, input, select, textarea, a, [contenteditable="true"]');
      }}
      onDragStart={event => {
        const head = (event.target as Element).closest<HTMLElement>('.ssw-agent-head[draggable="true"]');
        const card = head?.closest<HTMLElement>('.ssw-agent');
        if (!card?.dataset.slotId || blocked.current) { event.preventDefault(); return; }
        event.stopPropagation();
        source.current = card;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('application/x-spale-agent-slot', card.dataset.slotId);
        const rect = card.getBoundingClientRect();
        event.dataTransfer.setDragImage(card, event.clientX - rect.left, event.clientY - rect.top);
        card.classList.add('is-dragging');
        list.current?.classList.add('is-reordering');
      }}
      onDragEnter={event => { if (source.current) { event.preventDefault(); event.stopPropagation(); } }}
      onDragOver={event => {
        if (!source.current) return;
        event.preventDefault(); event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        pointer.current = { x: event.clientX, y: event.clientY };
        pointAt(event.clientY);
        if (!frame.current) frame.current = requestAnimationFrame(scroll);
      }}
      onDragLeave={event => {
        if (!source.current || (isDomNode(event.relatedTarget) && list.current?.contains(event.relatedTarget))) return;
        pointer.current = null;
        clearTarget();
      }}
      onDrop={event => {
        const id = source.current?.dataset.slotId;
        if (!id) return;
        event.preventDefault(); event.stopPropagation();
        pointAt(event.clientY);
        const drop = target.current;
        finish();
        if (drop) { onMove(id, drop.id, drop.edge); setAnnouncement('Agent order updated.'); focusCard(id); }
      }}
      onDragEnd={finish}
      onKeyDown={event => {
        if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        const head = event.target as HTMLElement;
        if (!head.matches('.ssw-agent-head')) return;
        event.preventDefault(); event.stopPropagation();
        const rows = cards();
        const index = rows.findIndex(card => card.contains(head));
        const next = rows[index + (event.key === 'ArrowUp' ? -1 : 1)];
        const id = rows[index]?.dataset.slotId;
        if (id && next?.dataset.slotId) {
          onMove(id, next.dataset.slotId, event.key === 'ArrowUp' ? 'before' : 'after');
          setAnnouncement(`Agent moved to position ${index + (event.key === 'ArrowUp' ? 0 : 2)} of ${rows.length}.`);
          focusCard(id);
        }
      }}
    >{children}</div>
    <span className="ssw-reorder-status" role="status" aria-live="polite">{announcement}</span>
  </>;
};
