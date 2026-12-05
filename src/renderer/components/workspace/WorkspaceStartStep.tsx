import React from 'react';
import { Check, ChevronRight, Terminal } from 'lucide-react';
import { SpaleAppIcon } from '../common/SpaleLogo';
import { KindMark } from '../layout/home-marks';
import { SshMark } from '../layout/open-marks';
import { useSshComputers } from '../../stores/ssh-computers-store';
import { computerAddress } from '../../lib/ssh-computers';



interface WorkspaceStartStepProps {
  onPickSpace: () => void;
  onPickSwarm: () => void;
  onQuickTerminal: () => void;
  quickTerminalKeys?: string;
  onSshTerminal?: (computerId: string) => void;
  onSshSetup?: () => void;
}

const QUICK_COMPUTERS = 3;

const HUE_SPACE = 268;
const HUE_SWARM = 208;

const GRID_DOTS = ['var(--role-coordinator)', 'var(--role-builder)', 'var(--role-scout)', 'var(--role-reviewer)'];

const GridPreview: React.FC = () => (
  <span className="stg-start-preview is-grid" aria-hidden>
    {GRID_DOTS.map((dot, i) => (
      <span key={i} className="stg-start-tile">
        <i className="stg-start-tile-hd"><b style={{ background: dot }} /><em /></i>
        <i className="stg-start-tile-ln" style={{ width: `${62 - i * 9}%` }} />
        <i className="stg-start-tile-ln" style={{ width: `${34 + i * 7}%` }} />
      </span>
    ))}
  </span>
);

const SwarmPreview: React.FC = () => (
  <span className="stg-start-preview is-swarm" aria-hidden>
    <i className="stg-start-goal"><b /><em /></i>
    <i className="stg-start-fan" />
    <span className="stg-start-roles">
      <i style={{ color: 'var(--role-coordinator)' }} />
      <i style={{ color: 'var(--role-builder)' }} />
      <i style={{ color: 'var(--role-scout)' }} />
    </span>
    <i className="stg-start-board"><b /><b /><b /></i>
  </span>
);

export const WorkspaceStartStep: React.FC<WorkspaceStartStepProps> = ({ onPickSpace, onPickSwarm, onQuickTerminal, quickTerminalKeys, onSshTerminal, onSshSetup }) => {
  const computers = useSshComputers();
  return (
  <div className="stg-start">
    <div className="stg-start-cards">

      <button
        type="button"
        className="stg-start-card is-recommended"
        style={{ '--card-hue': HUE_SPACE } as React.CSSProperties}
        onClick={onPickSpace}
      >
        <span className="stg-start-edge" aria-hidden />
        <span className="stg-start-top">
          <span className="stg-start-mark is-logo"><SpaleAppIcon size={40} /></span>
          <span className="stg-start-tag is-recommended"><Check size={11} strokeWidth={2.8} />Recommended</span>
        </span>
        <span className="stg-start-name">SpaleSpace</span>
        <span className="stg-start-line">A grid of shells, with an agent in each.</span>
        <GridPreview />
        <ul className="stg-start-facts">
          <li>Pick the layout: one shell, or up to twenty-four</li>
          <li>Put a CLI in any of them, or leave it a plain terminal</li>
          <li>They start together and stay side by side</li>
        </ul>
        <span className="stg-start-go">Continue<ChevronRight size={14} strokeWidth={2.2} /></span>
      </button>

      <button
        type="button"
        className="stg-start-card"
        style={{ '--card-hue': HUE_SWARM } as React.CSSProperties}
        onClick={onPickSwarm}
      >
        <span className="stg-start-edge" aria-hidden />
        <span className="stg-start-top">
          <span className="stg-start-mark"><KindMark kind="swarm" size={22} /></span>
          <span className="stg-start-tag is-advanced">Advanced</span>
        </span>
        <span className="stg-start-name">SpaleSwarm</span>
        <span className="stg-start-line">One goal, handed to every agent.</span>
        <SwarmPreview />
        <ul className="stg-start-facts">
          <li>Write the goal once; every agent gets it as its first message</li>
          <li>Roles: a coordinator, builders, scouts, a reviewer</li>
          <li>They talk on one bus and report to one board</li>
        </ul>
        <span className="stg-start-go">Choose your agents<ChevronRight size={14} strokeWidth={2.2} /></span>
      </button>

    </div>

    <div className="stg-start-quick">
      <span>Skip the setup</span>
      <button type="button" className="stg-start-single" onClick={onQuickTerminal}>
        <Terminal size={14} strokeWidth={1.9} />
        Start in a terminal
        {quickTerminalKeys && <kbd>{quickTerminalKeys}</kbd>}
      </button>
    </div>

    {(onSshTerminal || onSshSetup) && (
      <div className="stg-start-quick stg-start-ssh">
        <span>Or work on another computer, over ssh</span>
        <div className="stg-start-ssh-row">
          {onSshTerminal && computers.slice(0, QUICK_COMPUTERS).map((computer) => (
            <button key={computer.id} type="button" className="stg-start-single" onClick={() => onSshTerminal(computer.id)} title={`Open a shell on ${computerAddress(computer)}`}>
              <SshMark size={15} />
              On {computer.name}
            </button>
          ))}
          {onSshSetup && (
            <button type="button" className="stg-start-single is-quiet" onClick={onSshSetup}>
              {computers.length === 0 && <SshMark size={15} />}
              {computers.length === 0 ? 'Add a computer' : computers.length > QUICK_COMPUTERS ? 'More computers and agents' : 'Agents on a computer'}
            </button>
          )}
        </div>
      </div>
    )}
  </div>
  );
};

export default WorkspaceStartStep;
