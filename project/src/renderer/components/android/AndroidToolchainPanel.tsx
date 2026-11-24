import React, { useEffect } from 'react';
import { CheckCircle, XCircle, AlertTriangle, RefreshCw, Wrench, Loader } from 'lucide-react';
import { useAndroidStore } from '../../stores/android-store';

export const AndroidToolchainPanel: React.FC = () => {
  const { toolchain, isDetectingToolchain, detectToolchain } = useAndroidStore();

  useEffect(() => {
    if (!toolchain) detectToolchain();
  }, []);

  if (!toolchain) {
    return (
      <div className="android-toolchain-tab" style={{ padding: '24px' }}>
        <div className="android-empty-state">
          {isDetectingToolchain ? (
            <><Loader size={32} className="android-spin" /><h3>Detecting Android toolchain...</h3></>
          ) : (
            <><Wrench size={32} style={{ opacity: 0.3 }} /><h3>Android Toolchain</h3>
              <button className="android-btn primary" onClick={detectToolchain}>
                <RefreshCw size={14} /> Detect Toolchain
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  const items = [
    { ...toolchain.sdk, instructions: 'Install Android Studio or download the command-line tools from developer.android.com. Set ANDROID_HOME environment variable.' },
    { ...toolchain.jdk, instructions: 'Install JDK 17+ from adoptium.net or use sdkman. Set JAVA_HOME environment variable.' },
    { ...toolchain.gradle, instructions: 'Most Android projects include a Gradle wrapper (gradlew). For global install: brew install gradle (macOS), scoop install gradle (Windows).' },
    { ...toolchain.adb, instructions: 'ADB is included in Android SDK Platform Tools. Install via SDK Manager or download standalone from developer.android.com.' },
    { ...toolchain.emulator, instructions: 'Install via Android Studio SDK Manager → SDK Tools → Android Emulator.' },
  ];

  return (
    <div className="android-toolchain-tab" style={{ padding: '16px', overflow: 'auto' }}>
      <div className="android-section">
        <div className="android-section-header">
          Android Toolchain Status
          <button className="android-toolbar-btn" onClick={detectToolchain} disabled={isDetectingToolchain} title="Refresh">
            <RefreshCw size={14} className={isDetectingToolchain ? 'android-spin' : ''} />
          </button>
        </div>

        <div className={`android-toolchain-badge ${toolchain.ready ? 'ready' : 'not-ready'}`}>
          {toolchain.ready ? (
            <><CheckCircle size={16} /> Ready — all required tools are installed</>
          ) : (
            <><AlertTriangle size={16} /> Some required tools are missing — see details below</>
          )}
        </div>

        <div className="android-toolchain-list">
          {items.map((item: any) => (
            <div key={item.id} className={`android-toolchain-item ${item.installed ? 'installed' : 'missing'}`}>
              <div className="android-toolchain-icon">
                {item.installed ? <CheckCircle size={16} /> : <XCircle size={16} />}
              </div>
              <div className="android-toolchain-info">
                <div className="android-toolchain-name">{item.name}</div>
                {item.installed ? (
                  <>
                    {item.version && <div className="android-toolchain-version">Version: {item.version}</div>}
                    {item.path && <div className="android-toolchain-path">{item.path}</div>}
                  </>
                ) : (
                  <div className="android-toolchain-error">
                    <div>{item.error || 'Not found'}</div>
                    <div className="android-toolchain-instructions">{item.instructions}</div>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
