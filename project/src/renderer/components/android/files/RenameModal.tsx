import React, { useState, useRef, useEffect } from 'react';
import { Edit3, X } from 'lucide-react';
import { useT } from '../../../lib/i18n';
import type { AdbFileEntry } from '../../../../shared/types';

export const RenameModal: React.FC<{
  entry: AdbFileEntry;
  onCancel: () => void;
  onConfirm: (newName: string) => void;
}> = ({ entry, onCancel, onConfirm }) => {
  const t = useT();
  const [value, setValue] = useState(entry.name);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const ref = inputRef.current;
    if (!ref) return;
    ref.focus();
    const dot = entry.isDirectory ? -1 : entry.name.lastIndexOf('.');
    if (dot > 0) ref.setSelectionRange(0, dot);
    else ref.select();
  }, []);

  const valid = value.trim().length > 0 && !value.includes('/') && value !== entry.name;

  return (
    <div className="afp-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="afp-modal">
        <div className="afp-modal-head">
          <Edit3 size={14} />
          <span>{t('android.files.rename_title')}</span>
          <button className="afp-modal-close" onClick={onCancel}>
            <X size={13} />
          </button>
        </div>
        <div className="afp-modal-body">
          <input
            ref={inputRef}
            className="afp-modal-input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && valid) onConfirm(value.trim());
              if (e.key === 'Escape') onCancel();
            }}
          />
        </div>
        <div className="afp-modal-foot">
          <button className="afp-btn-ghost" onClick={onCancel}>{t('common.cancel')}</button>
          <button className="afp-btn-primary" onClick={() => onConfirm(value.trim())} disabled={!valid}>
            {t('common.rename')}
          </button>
        </div>
      </div>
    </div>
  );
};
