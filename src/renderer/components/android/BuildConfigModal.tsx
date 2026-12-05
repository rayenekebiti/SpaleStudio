import React, { useState, useEffect, useCallback } from 'react';
import {
  X, Package, ChevronDown, FolderOpen, Key, Settings2,
  HardDrive, Zap, Save, Play, Trash2, FileCode, Shield,
  Folder, Wrench, ToggleLeft, AlertCircle, CheckCircle,
  Layers, Archive, Hammer,
} from 'lucide-react';
import {
  useAndroidStore,
  type BuildConfig,
  type BuildPreset,
  type ModuleInfo,
  type BuildVariantInfo,
} from '../../stores/android-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { pickFolder } from '../common/FolderPicker';



const BUILTIN_PRESETS: BuildPreset[] = [
  {
    id: 'fast-debug',
    name: 'Fast Debug Build',
    config: { outputType: 'apk', buildVariant: 'debug', signingMode: 'debug', cleanBefore: false, useGradleDaemon: true, parallelBuild: true, verboseLogs: false },
  },
  {
    id: 'release-signed',
    name: 'Release Signed APK',
    config: { outputType: 'apk', buildVariant: 'release', signingMode: 'release', cleanBefore: true, useGradleDaemon: true, parallelBuild: true },
  },
  {
    id: 'aab-store',
    name: 'AAB Store Build',
    config: { outputType: 'aab', buildVariant: 'release', signingMode: 'release', cleanBefore: true, useGradleDaemon: true, parallelBuild: true },
  },
];


const Section: React.FC<{
  icon: React.ReactNode;
  label: string;
  badge?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}> = ({ icon, label, badge, defaultOpen = false, children }) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className={`bm-section ${open ? 'open' : ''}`}>
      <div className="bm-section-header" onClick={() => setOpen(!open)}>
        <div className="bm-section-icon">{icon}</div>
        <span className="bm-section-label">{label}</span>
        {badge && <span className="bm-section-badge">{badge}</span>}
        <ChevronDown size={14} className="bm-section-chevron" />
      </div>
      {open && <div className="bm-section-content">{children}</div>}
    </div>
  );
};


const Toggle: React.FC<{
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}> = ({ label, hint, checked, onChange }) => (
  <div className="bm-toggle-row">
    <div className="bm-toggle-info">
      <span className="bm-toggle-label">{label}</span>
      {hint && <span className="bm-toggle-hint">{hint}</span>}
    </div>
    <label className="bm-toggle">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <div className="bm-toggle-track" />
      <div className="bm-toggle-thumb" />
    </label>
  </div>
);


export const BuildConfigModal: React.FC = () => {
  const {
    showBuildModal, setShowBuildModal,
    buildConfig, updateBuildConfig, resetBuildConfig,
    modules, buildVariants,
    detectModules, detectBuildVariants,
    buildPresets, loadPreset, savePreset, deletePreset,
    startAdvancedBuild, projectInfo,
  } = useAndroidStore();

  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [showPresets, setShowPresets] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [showSavePreset, setShowSavePreset] = useState(false);

  useEffect(() => {
    if (showBuildModal) {
      const currentRoot = useFileExplorerStore.getState().rootPath;
      if (currentRoot) {
        updateBuildConfig({ projectRoot: currentRoot });
      } else if (!buildConfig.projectRoot) {
        resetBuildConfig('');
      }
      const projectRoot = currentRoot || buildConfig.projectRoot;
      if (projectRoot) {
        detectModules(projectRoot);
        detectBuildVariants(projectRoot, buildConfig.module || 'app');
      }
    }
  }, [showBuildModal]);

  useEffect(() => {
    if (showBuildModal && buildConfig.projectRoot) {
      detectModules(buildConfig.projectRoot);
      detectBuildVariants(buildConfig.projectRoot, buildConfig.module || 'app');
    }
  }, [buildConfig.projectRoot]);

  useEffect(() => {
    if (showBuildModal && buildConfig.projectRoot && buildConfig.module) {
      detectBuildVariants(buildConfig.projectRoot, buildConfig.module);
    }
  }, [buildConfig.module]);

  useEffect(() => {
    if (!showBuildModal) return;
    const errors: string[] = [];
    if (!buildConfig.projectRoot) errors.push('No project path set — use Browse to select your Android project folder');
    if (buildConfig.signingMode === 'release' && buildConfig.keystorePath && !buildConfig.keystoreAlias) {
      errors.push('Keystore alias required for release signing');
    }
    setValidationErrors(errors);
  }, [showBuildModal, buildConfig]);

  const handleBuild = useCallback(async () => {
    if (!buildConfig.projectRoot) {
      setValidationErrors(['No project path set — use Browse to select your Android project folder']);
      return;
    }

    const result = await window.spalestudio.androidValidateBuildConfig(buildConfig);
    if (!result.valid) {
      setValidationErrors(result.errors);
      return;
    }

    startAdvancedBuild();
  }, [buildConfig]);

  const handleSelectKeystore = useCallback(async () => {
    const file = await window.spalestudio.androidSelectFile();
    if (file) updateBuildConfig({ keystorePath: file });
  }, []);

  const handleSelectOutputDir = useCallback(async () => {
    const dir = await pickFolder({ title: 'Where the build output goes', startIn: buildConfig.outputDir || null, key: 'androidOutputDir' });
    if (dir) updateBuildConfig({ outputDir: dir });
  }, []);

  if (!showBuildModal) return null;

  const allPresets = [...BUILTIN_PRESETS, ...buildPresets];

  return (
    <div className="build-modal-overlay" onClick={e => { if (e.target === e.currentTarget) setShowBuildModal(false); }}>
      <div className="build-modal">
        <div className="build-modal-header">
          <div className="build-modal-header-icon">
            <Hammer size={20} />
          </div>
          <div className="build-modal-header-text">
            <div className="build-modal-title">Build Configuration</div>
            <div className="build-modal-subtitle">
              {projectInfo?.packageName || 'Configure your build settings'}
            </div>
          </div>
          <button className="build-modal-close" onClick={() => setShowBuildModal(false)}>
            <X size={16} />
          </button>
        </div>

        <div className="build-modal-body">
          <Section icon={<FolderOpen size={15} />} label="Project" badge={buildConfig.module} defaultOpen>
            <div className="bm-field">
              <span className="bm-label">Project Path</span>
              <div className="bm-field-row">
                <input
                  className="bm-input mono"
                  type="text"
                  value={buildConfig.projectRoot || ''}
                  onChange={e => updateBuildConfig({ projectRoot: e.target.value })}
                  placeholder="Select Android project folder"
                />
                <button className="bm-browse-btn" onClick={async () => {
                  const dir = await pickFolder({ title: 'Open an Android project', confirmLabel: 'Open', startIn: buildConfig.projectRoot || null, key: 'openFolder' });
                  if (dir) {
                    updateBuildConfig({ projectRoot: dir });
                    detectModules(dir);
                    detectBuildVariants(dir, buildConfig.module || 'app');
                  }
                }}>
                  <FolderOpen size={12} /> Browse
                </button>
              </div>
            </div>

            {modules.length > 0 && (
              <div className="bm-field">
                <span className="bm-label">Module</span>
                <select
                  className="bm-select"
                  value={buildConfig.module}
                  onChange={e => updateBuildConfig({ module: e.target.value })}
                >
                  {modules.map((m: ModuleInfo) => (
                    <option key={m.name} value={m.name}>
                      {m.name} {m.isApp ? '(Application)' : m.hasAndroid ? '(Library)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="bm-field">
              <span className="bm-label">Output Type</span>
              <div className="bm-segmented">
                <button
                  className={`bm-segmented-btn ${buildConfig.outputType === 'apk' ? 'active' : ''}`}
                  onClick={() => updateBuildConfig({ outputType: 'apk' })}
                >
                  <Package size={13} /> APK
                </button>
                <button
                  className={`bm-segmented-btn ${buildConfig.outputType === 'aab' ? 'active' : ''}`}
                  onClick={() => updateBuildConfig({ outputType: 'aab' })}
                >
                  <Archive size={13} /> AAB
                </button>
              </div>
            </div>
          </Section>

          <Section icon={<Layers size={15} />} label="Build Variant" badge={buildConfig.buildVariant}>
            <div className="bm-field">
              <span className="bm-label">Variant</span>
              {buildVariants.length > 0 ? (
                <select
                  className="bm-select"
                  value={buildConfig.buildVariant}
                  onChange={e => updateBuildConfig({ buildVariant: e.target.value })}
                >
                  {buildVariants.map((v: BuildVariantInfo) => (
                    <option key={v.name} value={v.name}>
                      {v.name} {v.flavor ? `(${v.flavor} + ${v.buildType})` : `(${v.buildType})`}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="bm-segmented">
                  <button
                    className={`bm-segmented-btn ${buildConfig.buildVariant === 'debug' ? 'active' : ''}`}
                    onClick={() => updateBuildConfig({ buildVariant: 'debug', signingMode: 'debug' })}
                  >
                    <span className="bm-seg-dot" /> Debug
                  </button>
                  <button
                    className={`bm-segmented-btn ${buildConfig.buildVariant === 'release' ? 'active' : ''}`}
                    onClick={() => updateBuildConfig({ buildVariant: 'release', signingMode: 'release' })}
                  >
                    <span className="bm-seg-dot" /> Release
                  </button>
                </div>
              )}
            </div>
          </Section>

          <Section icon={<Key size={15} />} label="Signing" badge={buildConfig.signingMode}>
            <div className="bm-field">
              <span className="bm-label">Signing Mode</span>
              <div className="bm-segmented">
                <button
                  className={`bm-segmented-btn ${buildConfig.signingMode === 'debug' ? 'active' : ''}`}
                  onClick={() => updateBuildConfig({ signingMode: 'debug' })}
                >
                  <Shield size={13} /> Debug
                </button>
                <button
                  className={`bm-segmented-btn ${buildConfig.signingMode === 'release' ? 'active' : ''}`}
                  onClick={() => updateBuildConfig({ signingMode: 'release' })}
                >
                  <Key size={13} /> Release
                </button>
              </div>
            </div>

            {buildConfig.signingMode === 'release' && (
              <>
                <div className="bm-field">
                  <span className="bm-label">Keystore Path</span>
                  <div className="bm-field-row">
                    <input
                      className="bm-input mono"
                      type="text"
                      value={buildConfig.keystorePath || ''}
                      onChange={e => updateBuildConfig({ keystorePath: e.target.value })}
                      placeholder="path/to/keystore.jks"
                    />
                    <button className="bm-browse-btn" onClick={handleSelectKeystore}>
                      <FolderOpen size={12} /> Browse
                    </button>
                  </div>
                </div>
                <div className="bm-field">
                  <span className="bm-label">Key Alias</span>
                  <input
                    className="bm-input"
                    type="text"
                    value={buildConfig.keystoreAlias || ''}
                    onChange={e => updateBuildConfig({ keystoreAlias: e.target.value })}
                    placeholder="key0"
                  />
                </div>
                <div className="bm-field">
                  <span className="bm-label">Keystore Password</span>
                  <input
                    className="bm-input"
                    type="password"
                    value={buildConfig.keystorePassword || ''}
                    onChange={e => updateBuildConfig({ keystorePassword: e.target.value })}
                    placeholder="Enter keystore password"
                  />
                </div>
                <div className="bm-field">
                  <span className="bm-label">Key Password</span>
                  <input
                    className="bm-input"
                    type="password"
                    value={buildConfig.keyPassword || ''}
                    onChange={e => updateBuildConfig({ keyPassword: e.target.value })}
                    placeholder="Enter key password (or same as keystore)"
                  />
                </div>
              </>
            )}
          </Section>

          <Section icon={<HardDrive size={15} />} label="Output" badge={buildConfig.outputDir ? 'Custom' : 'Default'}>
            <div className="bm-field">
              <span className="bm-label">Output Folder</span>
              <div className="bm-field-row">
                <input
                  className="bm-input mono"
                  type="text"
                  value={buildConfig.outputDir || ''}
                  onChange={e => updateBuildConfig({ outputDir: e.target.value })}
                  placeholder="Default project output"
                />
                <button className="bm-browse-btn" onClick={handleSelectOutputDir}>
                  <FolderOpen size={12} /> Browse
                </button>
              </div>
            </div>

            <Toggle
              label="Open folder after build"
              hint="Reveal output in file explorer"
              checked={buildConfig.openFolderAfterBuild}
              onChange={v => updateBuildConfig({ openFolderAfterBuild: v })}
            />
            <Toggle
              label="Auto-install after build"
              hint="Install APK to connected device"
              checked={buildConfig.autoInstall}
              onChange={v => updateBuildConfig({ autoInstall: v })}
            />
            <Toggle
              label="Rename output automatically"
              hint="Use custom naming template"
              checked={buildConfig.renameOutput}
              onChange={v => updateBuildConfig({ renameOutput: v })}
            />
            {buildConfig.renameOutput && (
              <div className="bm-field">
                <span className="bm-label">Name Template</span>
                <input
                  className="bm-input mono"
                  type="text"
                  value={buildConfig.outputNameTemplate || ''}
                  onChange={e => updateBuildConfig({ outputNameTemplate: e.target.value })}
                  placeholder="{module}-{variant}-{date}"
                />
                <span className="bm-toggle-hint">
                  Variables: {'{module}'}, {'{variant}'}, {'{type}'}, {'{date}'}, {'{time}'}, {'{timestamp}'}
                </span>
              </div>
            )}
          </Section>

          <Section icon={<Settings2 size={15} />} label="Advanced">
            <Toggle
              label="Clean project before build"
              hint="Run gradle clean first"
              checked={buildConfig.cleanBefore}
              onChange={v => updateBuildConfig({ cleanBefore: v })}
            />
            <Toggle
              label="Rebuild from scratch"
              hint="Force rerun all tasks"
              checked={buildConfig.rebuildFromScratch}
              onChange={v => updateBuildConfig({ rebuildFromScratch: v })}
            />
            <Toggle
              label="Use Gradle Daemon"
              hint="Faster builds with background daemon"
              checked={buildConfig.useGradleDaemon}
              onChange={v => updateBuildConfig({ useGradleDaemon: v })}
            />
            <Toggle
              label="Parallel build"
              hint="Build modules in parallel"
              checked={buildConfig.parallelBuild}
              onChange={v => updateBuildConfig({ parallelBuild: v })}
            />
            <Toggle
              label="Verbose logs"
              hint="Show detailed build output"
              checked={buildConfig.verboseLogs}
              onChange={v => updateBuildConfig({ verboseLogs: v })}
            />
          </Section>

          {validationErrors.length > 0 && (
            <div className="bm-errors">
              {validationErrors.map((err, i) => (
                <div key={i} className="bm-error-item">
                  <AlertCircle size={13} /> {err}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="build-modal-footer">
          <div className="bm-footer-left">
            <div className="bm-presets-dropdown">
              <button className="bm-btn bm-btn-ghost" onClick={() => setShowPresets(!showPresets)}>
                <Zap size={13} /> Presets <ChevronDown size={11} />
              </button>
              {showPresets && (
                <div className="bm-presets-menu">
                  {allPresets.map(preset => (
                    <div key={preset.id} className="bm-preset-item" style={{ display: 'flex' }}>
                      <button
                        className="bm-preset-item"
                        onClick={() => { loadPreset(preset); setShowPresets(false); }}
                        style={{ flex: 1, padding: '6px 8px' }}
                      >
                        <Zap size={11} className="preset-icon" />
                        <span className="preset-name">{preset.name}</span>
                      </button>
                      {!preset.id.startsWith('fast-') && !preset.id.startsWith('release-') && !preset.id.startsWith('aab-') && (
                        <button
                          className="bm-btn bm-btn-ghost"
                          style={{ padding: '4px 6px' }}
                          onClick={() => deletePreset(preset.id)}
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  ))}
                  <div className="bm-presets-divider" />
                  {showSavePreset ? (
                    <div className="bm-save-preset-row">
                      <input
                        className="bm-input"
                        placeholder="Preset name..."
                        value={newPresetName}
                        onChange={e => setNewPresetName(e.target.value)}
                        autoFocus
                        onKeyDown={e => {
                          if (e.key === 'Enter' && newPresetName.trim()) {
                            savePreset(newPresetName.trim());
                            setNewPresetName('');
                            setShowSavePreset(false);
                            setShowPresets(false);
                          }
                        }}
                      />
                      <button
                        className="bm-btn bm-btn-secondary"
                        onClick={() => {
                          if (newPresetName.trim()) {
                            savePreset(newPresetName.trim());
                            setNewPresetName('');
                            setShowSavePreset(false);
                            setShowPresets(false);
                          }
                        }}
                      >
                        <Save size={11} />
                      </button>
                    </div>
                  ) : (
                    <button className="bm-preset-item" onClick={() => setShowSavePreset(true)}>
                      <Save size={11} className="preset-icon" />
                      <span className="preset-name">Save Current as Preset</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="bm-footer-spacer" />

          <button className="bm-btn bm-btn-ghost" onClick={() => setShowBuildModal(false)}>
            Cancel
          </button>
          <button
            className="bm-btn bm-btn-primary"
            onClick={handleBuild}
            disabled={validationErrors.length > 0}
          >
            <Play size={14} /> Build Now
          </button>
        </div>
      </div>
    </div>
  );
};

