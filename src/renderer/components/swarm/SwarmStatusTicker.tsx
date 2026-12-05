import React from 'react';

export const SwarmStatusTicker: React.FC<{ text: string }> = ({ text }) => (
  <span className="ssv-tally-note" role="status" title={text}>
    <span className="ssv-status-viewport" tabIndex={0}>
      <span key={text} className="ssv-status-track" style={{ '--ssv-status-duration': `${Math.max(16, text.length / 5)}s` } as React.CSSProperties}>
        <span className="ssv-status-copy">{text}</span>
        <span className="ssv-status-copy" aria-hidden="true">{text}</span>
      </span>
    </span>
  </span>
);
