import React, { useEffect, useState } from 'react';
import { Puzzle, Upload, Trash2, CheckCircle2, FileUp, AlertCircle } from 'lucide-react';
import { useExtensionsStore, ensureExtensionsSubscription } from '../../stores/extensions-store';
import { getExtensionManifest } from '../../extensions/registry';
import { resolveFilePath } from '../../lib/dropped-paths';
import type { ExtensionCatalogEntry } from '../../../shared/extension-types';


export const ExtensionsManagerPanel: React.FC = () => {
  const { available, installed, busy, error, refresh, installFromFile, installFromPath, uninstall } =
    useExtensionsStore();
  const [dragOver, setDragOver] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const installedEntries = available.filter((e) => !!installed[e.id]);

  useEffect(() => {
    ensureExtensionsSubscription();
    void refresh();
  }, [refresh]);

  const handleChooseFile = async () => {
    setNotice(null);
    const res = await installFromFile();
    if (!res.ok && res.error && res.error !== 'cancelled') setNotice(res.error);
    else if (res.ok && res.installedId) setNotice(`Installed "${res.installedId}".`);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    setNotice(null);
    const file = e.dataTransfer.files?.[0];
    const path = file ? resolveFilePath(file) : '';
    if (!path) {
      setNotice('Could not read the dropped file path — use “Choose file” instead.');
      return;
    }
    const res = await installFromPath(path);
    if (!res.ok && res.error) setNotice(res.error);
    else if (res.ok && res.installedId) setNotice(`Installed "${res.installedId}".`);
  };

  const handleRemove = async (id: string, name: string) => {
    const ok = await window.spalestudio.showConfirmDialog(
      'Remove extension',
      `Remove the "${name}" extension? It disappears from the sidebar. Your saved settings and credentials for it are kept.`,
      'Remove',
    );
    if (!ok) return;
    setNotice(null);
    const res = await uninstall(id);
    if (!res.ok && res.error) setNotice(res.error);
  };

  const renderCard = (entry: ExtensionCatalogEntry) => {
    const rec = installed[entry.id];
    const isInstalled = !!rec;
    const manifest = getExtensionManifest(entry.id);
    const Icon = manifest?.icon ?? Puzzle;
    const iconColor = manifest?.iconColor ?? entry.iconColor;

    return (
      <div
        key={entry.id}
        style={{
          display: 'flex',
          gap: 'var(--space-3)',
          padding: 'var(--space-3)',
          border: '1px solid var(--border)',
          borderRadius: 10,
          background: 'var(--bg-secondary)',
          alignItems: 'flex-start',
        }}
      >
        <div style={{ flexShrink: 0, marginTop: 2 }}>
          <Icon size={28} style={{ color: iconColor ?? 'var(--text-secondary)' }} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{entry.name}</span>
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>v{entry.version}</span>
            {isInstalled && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--success)' }}>
                <CheckCircle2 size={13} /> Installed
              </span>
            )}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{entry.description}</div>
          {entry.publisher && (
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 4 }}>by {entry.publisher}</div>
          )}
          {entry.requires && entry.requires.length > 0 && (
            <ul style={{ margin: '6px 0 0', paddingLeft: 16, fontSize: 11, color: 'var(--text-tertiary)' }}>
              {entry.requires.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          )}
        </div>
        <div style={{ flexShrink: 0 }}>
          {isInstalled ? (
            <button
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => handleRemove(entry.id, entry.name)}
              title="Remove this extension"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <Trash2 size={14} /> Remove
            </button>
          ) : (
            <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>Install the .spaleextension file →</span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="extensions-manager-panel" style={{ padding: 'var(--space-4)', overflow: 'auto', height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
        <Puzzle size={20} />
        <h2 style={{ margin: 0, fontSize: 18, color: 'var(--text-primary)' }}>Extensions</h2>
      </div>
      <p style={{ margin: '0 0 var(--space-3)', fontSize: 13, color: 'var(--text-secondary)' }}>
        Install a <code>.spaleextension</code> file and it appears in the sidebar.
      </p>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 'var(--space-2)',
          border: `1px dashed ${dragOver ? 'var(--accent-primary)' : 'var(--border-secondary)'}`,
          borderRadius: 10,
          padding: 'var(--space-3)',
          fontSize: 12.5,
          color: 'var(--text-secondary)',
          background: dragOver ? 'var(--bg-hover)' : 'transparent',
          transition: 'border-color 120ms, background 120ms',
          marginBottom: 'var(--space-3)',
        }}
      >
        <FileUp size={15} style={{ flexShrink: 0, color: 'var(--text-tertiary)' }} />
        <span>
          Drop a <code>.spaleextension</code> file here, or{' '}
          <button
            disabled={busy}
            onClick={handleChooseFile}
            style={{
              padding: 0,
              border: 'none',
              background: 'none',
              font: 'inherit',
              color: 'var(--text-accent)',
              cursor: busy ? 'default' : 'pointer',
              textDecoration: 'underline',
              textUnderlineOffset: 2,
            }}
          >
            pick one
          </button>
        </span>
      </div>

      {notice && (
        <div
          style={{
            display: 'flex', alignItems: 'center', gap: 8,
            padding: 'var(--space-2) var(--space-3)', marginBottom: 'var(--space-3)',
            borderRadius: 8, fontSize: 12,
            background: 'var(--bg-secondary)', color: 'var(--text-secondary)',
            border: '1px solid var(--border)',
          }}
        >
          <AlertCircle size={14} /> {notice}
        </div>
      )}
      {error && !notice && (
        <div style={{ color: 'var(--danger, #ef4444)', fontSize: 12, marginBottom: 'var(--space-3)' }}>{error}</div>
      )}

      <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-tertiary)', margin: '0 0 var(--space-2)' }}>
        Installed
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        {installedEntries.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
            Nothing installed yet.
          </div>
        ) : (
          installedEntries.map(renderCard)
        )}
      </div>
    </div>
  );
};
