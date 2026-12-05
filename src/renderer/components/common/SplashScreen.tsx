import React, { useEffect, useId, useState } from 'react';
import {
  GLYPH,
  GLYPH_STROKE,
  TILE,
  TILE_CENTRE,
  TILE_GRADIENT,
  faceStops,
  glyphPath,
  markPalette,
} from '@shared/brand-mark.mjs';
import { useThemeStore } from '../../stores/theme-store';

interface SplashScreenProps {
  label?: string;
  leaving?: boolean;
}

const S_PATH = glyphPath();

const GRAD = {
  x1: TILE_GRADIENT.from.x,
  y1: TILE_GRADIENT.from.y,
  x2: TILE_GRADIENT.to.x,
  y2: TILE_GRADIENT.to.y,
};

const GLYPH_LENGTH = Math.ceil(
  GLYPH.reduce((total, p) => {
    if (p.kind === 'segment') {
      return total + Math.hypot(p.to[0] - p.from[0], p.to[1] - p.from[1]);
    }
    return total + ((Math.abs(p.span[1] - p.span[0]) * Math.PI) / 180) * p.r;
  }, 0),
);

export const SplashScreen: React.FC<SplashScreenProps> = ({ label, leaving }) => {
  const [slow, setSlow] = useState(false);
  const palette = markPalette(useThemeStore((s) => s.resolved));

  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(t);
  }, []);

  const uid = useId().replace(/:/g, '');
  const face = `splash-face-${uid}`;
  const rim = `splash-rim-${uid}`;
  const contact = `splash-contact-${uid}`;
  const gleam = `splash-gleam-${uid}`;
  const clip = `splash-clip-${uid}`;

  return (
    <div className={`splash${leaving ? ' splash--leaving' : ''}`} role="status" aria-live="polite">
      <div className="splash-stage">
        <div className="splash-markwrap">
          <div
            className="splash-glow"
            aria-hidden="true"
            style={{
              ['--splash-brass-a' as string]: palette.face[1],
              ['--splash-brass-b' as string]: palette.face[2],
            }}
          />

          <div className="splash-markrise">
            <svg
              className="splash-mark"
              viewBox="0 0 100 100"
              width="104"
              height="104"
              fill="none"
              aria-hidden="true"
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

                <linearGradient id={gleam} x1="0" y1="0" x2="40" y2="0" gradientUnits="userSpaceOnUse">
                  <stop offset="0" stopColor="#ffffff" stopOpacity="0" />
                  <stop offset="0.3" stopColor="#ffffff" stopOpacity="0" />
                  <stop offset="0.5" stopColor="#ffffff" stopOpacity="0.5" />
                  <stop offset="0.7" stopColor="#ffffff" stopOpacity="0" />
                  <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
                </linearGradient>

                <clipPath id={clip}>
                  <rect x={TILE.x} y={TILE.y} width={TILE.w} height={TILE.h} rx={TILE.rx} />
                </clipPath>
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
                className="splash-s"
                d={S_PATH}
                stroke={palette.ink}
                strokeWidth={GLYPH_STROKE}
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ ['--splash-glyph' as string]: `${GLYPH_LENGTH}px` }}
              />

              <g clipPath={`url(#${clip})`}>
                <g transform={`rotate(18 ${TILE_CENTRE.x} ${TILE_CENTRE.y})`}>
                  <rect
                    className="splash-sweep"
                    x="0"
                    y="-45"
                    width="40"
                    height="185"
                    fill={`url(#${gleam})`}
                  />
                </g>
              </g>
            </svg>
          </div>
        </div>

        <div className="splash-word">SpaleStudio</div>

        <div className="splash-rail" aria-hidden="true">
          <span className="splash-rail-run" />
        </div>

        <div className="splash-label">
          {label ?? (slow ? 'still working…' : 'starting…')}
        </div>
      </div>
    </div>
  );
};

export default SplashScreen;
