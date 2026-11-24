import React, { useState, useRef, useEffect } from 'react';
import { FolderPlus, X } from 'lucide-react';
import { useT } from '../../../lib/i18n';

export const MkdirModal: React.FC<{
  onCancel: () => void;
  onConfirm: (name: string) => void;
}> = ({ onCancel, onConfirm }) => {
  const t = useT();
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const valid = value.trim().length > 0 && !value.includes('/');

  return (
    <div className="afp-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="afp-modal">
        <div className="afp-modal-head">
          <FolderPlus size={14} />
          <span>{t('android.files.new_folder_title')}</span>
          <button className="afp-modal-close" onClick={onCancel}>
            <X size={13} />
          </button>
        </div>
        <div className="afp-modal-body">
          <input
            ref={inputRef}
            className="afp-modal-input"
            placeholder={t('android.files.new_folder_placeholder')}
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
            {t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
};
