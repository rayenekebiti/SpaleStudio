import React from 'react';
import { ListX } from 'lucide-react';
import './SidebarBulkActionButton.css';

export function SidebarBulkActionButton({ label, onClick, disabled = false }: {
  label: string; onClick: () => void; disabled?: boolean;
}) {
  return <button type="button" className="sb-head-btn sb-bulk-action" title={label}
    aria-label={label} disabled={disabled} onClick={onClick}><ListX size={14} aria-hidden="true" /></button>;
}
