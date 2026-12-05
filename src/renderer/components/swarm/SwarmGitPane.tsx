import React, { useEffect, useState } from 'react';
import type { SwarmRecord } from '../../lib/swarm/types';
import { GitTab } from '../right-panel/GitTab';
import { useRightPanelStyles } from '../right-panel/right-panel-styles';
import { subscribeGitEvents } from '../../lib/swarm/git-feed';
import { SwarmBranches } from './SwarmBranches';


export interface SwarmGitPaneProps {
  swarm: SwarmRecord;
}

export const SwarmGitPane: React.FC<SwarmGitPaneProps> = ({ swarm }) => {
  useRightPanelStyles();
  const root = swarm.rootPath?.trim() || null;
  const [beat, setBeat] = useState(0);

  useEffect(() => subscribeGitEvents(root, () => setBeat((n) => n + 1)), [root]);

  return (
    <div className="ssd-pane ssd-pane-git">
      {root && <SwarmBranches swarm={swarm} beat={beat} />}
      <GitTab
        workspaceRootPath={root}
        workspaceKey={`swarm:${swarm.workspaceId}`}
        active
        watch={beat}
      />
    </div>
  );
};
