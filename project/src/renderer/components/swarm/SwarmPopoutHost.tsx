import React from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftToLine } from 'lucide-react';
import { attachSwarm, useSwarmPopoutStore } from '../../lib/swarm-popout';
import { OwnerDocumentContext } from '../../lib/owner-document';
import { PanelLifecycleOwner } from '../../lib/panel-lifecycle-owners';
import { SwarmPanel } from '../panels/SwarmPanel';

export const SwarmPopoutHost: React.FC = () => {
  const popout = useSwarmPopoutStore(s => s.popout);
  if (!popout) return null;
  return createPortal(
    <OwnerDocumentContext.Provider value={popout.container.ownerDocument}>
      <div className="dock-panel-frame swarm-popout-frame">
        <div className="dock-panel-frame-header">
          <span className="dock-panel-frame-title">SpaleSwarm</span>
          <div className="dock-panel-frame-actions">
            <button
              type="button"
              className="dock-panel-frame-btn"
              onClick={() => attachSwarm()}
              title="Attach back to SpaleStudio"
              aria-label="Attach SpaleSwarm back to SpaleStudio"
            >
              <ArrowLeftToLine size={14} />
            </button>
          </div>
        </div>
        <div className="dock-panel-frame-body">
          <PanelLifecycleOwner id="dock_spale_swarm">
            <SwarmPanel popout={{ rowKey: popout.rowKey, scope: popout.scope }} />
          </PanelLifecycleOwner>
        </div>
      </div>
    </OwnerDocumentContext.Provider>,
    popout.container,
  );
};
