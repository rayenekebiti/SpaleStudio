import React, { useId } from 'react';
import {
  GLYPH_STROKE,
  TILE,
  TILE_CENTRE,
  TILE_GRADIENT,
  faceStops,
  glyphPath,
  markPalette,
} from '@shared/brand-mark.mjs';
import { useThemeStore } from '../../stores/theme-store';


interface MarkProps {
  size?: number;
  className?: string;
  title?: string;
}

const S_PATH = glyphPath();

const GRAD = {
  x1: TILE_GRADIENT.from.x,
  y1: TILE_GRADIENT.from.y,
  x2: TILE_GRADIENT.to.x,
  y2: TILE_GRADIENT.to.y,
};

function a11y(title?: string) {
  return title
    ? ({ role: 'img' as const, 'aria-label': title })
    : ({ 'aria-hidden': true as const });
}

export const SpaleAppIcon: React.FC<MarkProps> = ({ size = 28, className, title }) => {
  const uid = useId().replace(/:/g, '');
  const face = `spale-face-${uid}`;
  const rim = `spale-rim-${uid}`;
  const contact = `spale-contact-${uid}`;

  const palette = markPalette(useThemeStore((s) => s.resolved));

  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      {...a11y(title)}
    >
      <defs>
        <linearGradient id={face} {...GRAD} gradientUnits="userSpaceOnUse">
          {faceStops(palette).map(([offset, colour]) => (
            <stop key={offset} offset={offset} stopColor={colour} />
          ))}
        </linearGradient>

        <linearGradient id={rim} {...GRAD} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.5" />
          <stop offset="0.5" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="1" stopColor="#000000" stopOpacity="0.18" />
        </linearGradient>

        <filter
          id={contact}
          x="-20%"
          y="-20%"
          width="140%"
          height="140%"
          colorInterpolationFilters="sRGB"
        >
          <feDropShadow dx="0" dy="2" stdDeviation="2" floodColor="#000000" floodOpacity="0.3" />
        </filter>
      </defs>

      <rect
        x={TILE.x}
        y={TILE.y}
        width={TILE.w}
        height={TILE.h}
        rx={TILE.rx}
        fill={`url(#${face})`}
        filter={`url(#${contact})`}
      />
      <rect
        x={TILE.x + 1}
        y={TILE.y + 1}
        width={TILE.w - 2}
        height={TILE.h - 2}
        rx={TILE.rx - 1}
        fill="none"
        stroke={`url(#${rim})`}
        strokeWidth="2"
      />

      <path
        d={S_PATH}
        stroke={palette.ink}
        strokeWidth={GLYPH_STROKE}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};

export const MARK_CENTRE = TILE_CENTRE;

export { setBrandFavicon } from '../../lib/brand-favicon';
