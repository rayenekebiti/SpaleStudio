import React from 'react';
import { Trash2, X, AlertTriangle } from 'lucide-react';
import { useT } from '../../../lib/i18n';
import type { AdbFileEntry } from '../../../../shared/types';

export const DeleteConfirmModal: React.FC<{
  targets: AdbFileEntry[];
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ targets, onCancel, onConfirm }) => {
  const t = useT();
  const hasDir = targets.some((x) => x.isDirectory);
  const msg = targets.length === 1
    ? t('android.files.confirm_delete_one', { name: targets[0].name })
    : t('android.files.confirm_delete_many', { count: targets.length });

  return (
    <div className="afp-modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="afp-modal afp-modal-danger">
        <div className="afp-modal-head">
          <Trash2 size={14} />
          <span>{t('android.files.confirm_delete_title')}</span>
          <button className="afp-modal-close" onClick={onCancel}>
            <X size={13} />
          </button>
        </div>
        <div className="afp-modal-body">
          <p className="afp-modal-text">{msg}</p>
          {hasDir && (
            <p className="afp-modal-warn">
              <AlertTriangle size={12} /> {t('android.files.delete_recursive_warning')}
            </p>
          )}
        </div>
        <div className="afp-modal-foot">
          <button className="afp-btn-ghost" onClick={onCancel}>{t('common.cancel')}</button>
          <button className="afp-btn-danger" onClick={onConfirm}>
            <Trash2 size={11} /> {t('common.delete')}
          </button>
        </div>
      </div>
    </div>
  );
};
