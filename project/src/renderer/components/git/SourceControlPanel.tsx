import React, { useState, useCallback } from 'react';
import {
  GitBranch, History, Diff, FolderGit2, ArrowUp, ArrowDown,
  RefreshCw, Loader,
} from 'lucide-react';
import { useGitStore } from '../../stores/git-store';
import { usePanelLifecycleBlocker } from '../../lib/panel-lifecycle-owners';
import { GitPanel } from './GitPanel';
import { GitHistoryPanel } from './GitHistoryPanel';
import { GitBranchManager } from './GitBranchManager';

type SCTab = 'changes' | 'history' | 'branches';

export const SourceControlPanel: React.FC = () => {
  const [activeTab, setActiveTab] = useState<SCTab>('changes');
  const { repoStatus, repoState, isLoading } = useGitStore();
  usePanelLifecycleBlocker(isLoading?'Wait for this Git operation to finish.':null);

  const changeCount = repoStatus?.files.length ?? 0;
  const hasRepo = repoState === 'active' || repoState === 'empty';

  const handleSwitchTab = useCallback((tab: string) => {
    if (tab === 'changes' || tab === 'history' || tab === 'branches') {
      setActiveTab(tab as SCTab);
    }
  }, []);

  const tabs: { id: SCTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'changes', label: 'Changes', icon: <Diff size={13} />, badge: changeCount > 0 ? changeCount : undefined },
    { id: 'history', label: 'History', icon: <History size={13} /> },
    { id: 'branches', label: 'Branches', icon: <GitBranch size={13} /> },
  ];

  return (
    <div className="scp-root">
      {hasRepo && repoStatus && (
        <div className="scp-status-bar">
          <div className="scp-status-left">
            <FolderGit2 size={13} />
            <span className="scp-repo-name">{repoStatus.name}</span>
            <span className="scp-branch-pill">
              <GitBranch size={11} />
              {repoStatus.currentBranch}
            </span>
          </div>
          <div className="scp-status-right">
            {repoStatus.ahead > 0 && (
              <span className="scp-sync scp-sync--up" title={`${repoStatus.ahead} ahead`}>
                <ArrowUp size={11} />{repoStatus.ahead}
              </span>
            )}
            {repoStatus.behind > 0 && (
              <span className="scp-sync scp-sync--down" title={`${repoStatus.behind} behind`}>
                <ArrowDown size={11} />{repoStatus.behind}
              </span>
            )}
            {isLoading && <Loader size={12} className="scp-spin" />}
          </div>
        </div>
      )}

      <div className="scp-tabs">
        {tabs.map(tab => (
          <button
            key={tab.id}
            className={`scp-tab ${activeTab === tab.id ? 'scp-tab--active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.badge !== undefined && (
              <span className="scp-tab-badge">{tab.badge}</span>
            )}
            {activeTab === tab.id && <span className="scp-tab-indicator" />}
          </button>
        ))}
      </div>

      <div className="scp-content">
        {activeTab === 'changes' && <GitPanel />}
        {activeTab === 'history' && <GitHistoryPanel onSwitchTab={handleSwitchTab} />}
        {activeTab === 'branches' && <GitBranchManager />}
      </div>

      <style>{scpStyles}</style>
    </div>
  );
};

const scpStyles = `
  .scp-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    background: var(--bg-primary);
    font-family: var(--font-sans);
  }


  .scp-status-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 14px;
    border-bottom: 1px solid rgba(255,255,255,0.04);
    flex-shrink: 0;
    background: rgba(255,255,255,0.015);
  }

  .scp-status-left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    color: var(--text-tertiary);
    font-size: 12px;
  }

  .scp-repo-name {
    font-weight: 600;
    color: var(--text-primary);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .scp-branch-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-accent);
    background: rgba(59,130,246,0.08);
    padding: 2px 8px;
    border-radius: 100px;
    white-space: nowrap;
  }

  .scp-status-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .scp-sync {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 10px;
    font-weight: 600;
    padding: 2px 6px;
    border-radius: 100px;
  }
  .scp-sync--up {
    color: #22c55e;
    background: rgba(34,197,94,0.1);
  }
  .scp-sync--down {
    color: #f59e0b;
    background: rgba(245,158,11,0.1);
  }

  @keyframes scp-rotate {
    from { transform: rotate(0deg); }
    to   { transform: rotate(360deg); }
  }
  .scp-spin {
    animation: scp-rotate 0.8s linear infinite;
    color: var(--text-tertiary);
  }


  .scp-tabs {
    display: flex;
    flex-shrink: 0;
    padding: 0 8px;
    gap: 2px;
    border-bottom: 1px solid rgba(255,255,255,0.04);
    background: rgba(255,255,255,0.01);
  }

  .scp-tab {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 10px 14px;
    font-size: 12px;
    font-weight: 500;
    font-family: var(--font-sans);
    color: var(--text-tertiary);
    background: none;
    border: none;
    cursor: pointer;
    transition: color 0.15s, background 0.15s;
    white-space: nowrap;
  }

  .scp-tab:hover {
    color: var(--text-secondary);
    background: rgba(255,255,255,0.02);
  }

  .scp-tab--active {
    color: var(--text-accent);
    font-weight: 600;
  }

  .scp-tab-indicator {
    position: absolute;
    bottom: -1px;
    left: 12px;
    right: 12px;
    height: 2px;
    border-radius: 2px 2px 0 0;
    background: var(--accent-primary, #3b82f6);
    box-shadow: 0 0 8px rgba(59,130,246,0.3);
    animation: scp-indicator-in 0.2s ease-out;
  }

  @keyframes scp-indicator-in {
    from { opacity: 0; transform: scaleX(0.5); }
    to   { opacity: 1; transform: scaleX(1); }
  }

  .scp-tab-badge {
    font-size: 10px;
    font-weight: 700;
    min-width: 17px;
    height: 17px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0 5px;
    border-radius: 100px;
    background: rgba(245,158,11,0.8);
    color: #fff;
    line-height: 1;
  }


  .scp-content {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .scp-content > .panel-container,
  .scp-content > .ghl-panel,
  .scp-content > .gbm-panel,
  .scp-content > .gp2-root,
  .scp-content > .gb2-root {
    background: transparent;
  }

  .scp-content > .panel-container > .panel-header {
    display: none;
  }
`;
