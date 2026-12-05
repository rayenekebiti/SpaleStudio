import React from 'react';
import type { PresenceTier } from './decay';
import { PRESENCE_DOT_CAP, dotCount, overflowCount } from './rows';


export interface PresenceCellProps {
  count: number;
  tone: string | null;
  below: boolean;
  tier?: PresenceTier;
  dim?: boolean;
}

export const PresenceCell = React.memo<PresenceCellProps>(({ count, tone, below, tier, dim }) => {
  if (count <= 0 && !below) return <span className="exp-presence" aria-hidden="true" />;
  const dots = dotCount(count);
  const more = overflowCount(count);
  const style = tone ? ({ ['--spres-tone' as string]: tone } as React.CSSProperties) : undefined;
  const label = count > 0
    ? `${count} agent${count === 1 ? '' : 's'} here`
    : 'an agent somewhere below';
  return (
    <span
      className="exp-presence"
      data-muted={dim ? 'true' : undefined}
      data-tier={tier && tier !== 'active' ? tier : undefined}
      style={style}
      title={label}
    >
      {Array.from({ length: dots }, (_, i) => <span key={i} className="spres-dot" />)}
      {count <= 0 && below && <span className="spres-ring" />}
      {more > 0 && <span className="spres-more">{`+${more}`}</span>}
    </span>
  );
});
PresenceCell.displayName = 'PresenceCell';

export { PRESENCE_DOT_CAP };
