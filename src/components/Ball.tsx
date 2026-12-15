import { useId } from 'react';
import { getBallColor } from '@/lib/table-spec';
import type { BallStyleId, BallType } from '@/types/tangent';

interface BallProps {
  ballType: BallType;
  radius: number;
  /** Known to be a solid or a stripe, number unsure: drawn in its colour with a blank number disc */
  groupOnly?: boolean;
  ballStyle?: BallStyleId;
  counterRotateDeg?: number;
  isDragging?: boolean;
  isSelected?: boolean;
  showShadow?: boolean;
}

const SNOOKER_TYPES = new Set(['red', 'yellow', 'green', 'brown', 'blue', 'pink', 'black']);

const IVORY_BASE = '#FAF7EF';
const NUMBER_DISC_WHITE = '#FCFBF7';

export default function Ball({
  ballType,
  radius,
  groupOnly = false,
  ballStyle = 'classic',
  counterRotateDeg = 0,
  isDragging = false,
  isSelected = false,
  showShadow = true,
}: BallProps) {
  const uid = useId();
  const clipId = `ball-clip-${uid}`;
  const shadeId = `ball-shade-${uid}`;
  const specId = `ball-spec-${uid}`;

  const normalizedType = String(ballType);
  const ballNum = parseInt(normalizedType, 10);
  const isCue = normalizedType === 'cue';
  const isSnookerBall = SNOOKER_TYPES.has(normalizedType);
  const isStripe = !isCue && !isSnookerBall && !Number.isNaN(ballNum) && ballNum >= 9 && ballNum <= 15;
  const isDoubleDigit = normalizedType.length > 1;
  const needsUnderline = normalizedType === '6' || normalizedType === '9';

  const isMinimal = ballStyle === 'minimal';
  const fillColor = isCue && isMinimal ? '#FFFFFF' : getBallColor(ballType, ballStyle);

  const numberDiscRadius = radius * (isMinimal ? 0.5 : 0.44);
  const stripeHalfHeight = radius * 0.62;
  const fontSize = radius * (isDoubleDigit ? 0.54 : 0.66);
  const rimStroke = Math.max(0.8, radius * (isMinimal ? 0.08 : 0.055));

  return (
    <g transform={counterRotateDeg ? `rotate(${counterRotateDeg})` : undefined}>
      <defs>
        <clipPath id={clipId}>
          <circle cx="0" cy="0" r={radius} />
        </clipPath>

        {!isMinimal && (
          <>
            <radialGradient id={shadeId} cx="34%" cy="30%" r="72%" fx="30%" fy="26%">
              <stop offset="0%" stopColor="rgba(255, 255, 255, 0.25)" />
              <stop offset="42%" stopColor="rgba(255, 255, 255, 0.02)" />
              <stop offset="76%" stopColor="rgba(0, 0, 0, 0.16)" />
              <stop offset="100%" stopColor="rgba(0, 0, 0, 0.46)" />
            </radialGradient>

            <radialGradient id={specId} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="rgba(255, 255, 255, 0.74)" />
              <stop offset="55%" stopColor="rgba(255, 255, 255, 0.22)" />
              <stop offset="100%" stopColor="rgba(255, 255, 255, 0)" />
            </radialGradient>
          </>
        )}
      </defs>

      {showShadow && (
        <circle
          cx={isDragging ? radius * 0.14 : radius * 0.07}
          cy={isDragging ? radius * 0.19 : radius * 0.1}
          r={radius * (isDragging ? 1.04 : 0.98)}
          fill={isMinimal ? 'rgba(0, 0, 0, 0.24)' : 'rgba(0, 0, 0, 0.42)'}
        />
      )}

      {(isDragging || isSelected) && (
        <circle
          cx="0"
          cy="0"
          r={radius + Math.max(2.5, radius * 0.17)}
          fill="none"
          stroke={isDragging ? 'rgba(255, 255, 255, 0.9)' : '#38bdf8'}
          strokeWidth={Math.max(1.6, radius * 0.1)}
        />
      )}

      <g clipPath={`url(#${clipId})`}>
        {isStripe ? (
          <>
            <circle cx="0" cy="0" r={radius} fill={isMinimal ? '#FFFFFF' : IVORY_BASE} />
            <rect
              x={-radius}
              y={-stripeHalfHeight}
              width={radius * 2}
              height={stripeHalfHeight * 2}
              fill={fillColor}
            />
          </>
        ) : (
          <circle cx="0" cy="0" r={radius} fill={fillColor} />
        )}

        {/* Cue ball markings */}
        {isCue && ballStyle === 'tv-pro' && (
          <>
            <circle cx={0} cy={0} r={radius * 0.11} fill="#D61F1F" opacity={0.95} />
            <circle cx={-radius * 0.56} cy={-radius * 0.34} r={radius * 0.095} fill="#D61F1F" opacity={0.85} />
            <circle cx={radius * 0.56} cy={-radius * 0.34} r={radius * 0.095} fill="#D61F1F" opacity={0.85} />
            <circle cx={0} cy={radius * 0.64} r={radius * 0.095} fill="#D61F1F" opacity={0.85} />
          </>
        )}
        {isCue && ballStyle !== 'tv-pro' && (
          <circle
            cx={-radius * 0.28}
            cy={radius * 0.24}
            r={radius * 0.115}
            fill="#C81D25"
            opacity={0.92}
          />
        )}

        {/* Pool numbered balls (Snooker balls are unnumbered pure solids) */}
        {!isCue && !isSnookerBall && (
          <>
            <circle
              cx="0"
              cy="0"
              r={numberDiscRadius}
              fill={NUMBER_DISC_WHITE}
              stroke="rgba(0, 0, 0, 0.15)"
              strokeWidth={radius * 0.025}
            />
            {!groupOnly && <text
              x="0"
              y={needsUnderline ? -radius * 0.06 : 0}
              dy="0.03em"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={fontSize}
              fontWeight="800"
              letterSpacing={isDoubleDigit ? '-0.055em' : '0'}
              fontFamily="Barlow, -apple-system, BlinkMacSystemFont, sans-serif"
              fill="#111113"
              style={{
                pointerEvents: 'none',
                userSelect: 'none',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {normalizedType}
            </text>}
            {needsUnderline && !groupOnly && (
              <line
                x1={-radius * 0.15}
                y1={radius * 0.3}
                x2={radius * 0.15}
                y2={radius * 0.3}
                stroke="#111113"
                strokeWidth={Math.max(0.8, radius * 0.06)}
                strokeLinecap="round"
                style={{ pointerEvents: 'none' }}
              />
            )}
          </>
        )}

        {!isMinimal && (
          <>
            <circle cx="0" cy="0" r={radius} fill={`url(#${shadeId})`} style={{ pointerEvents: 'none' }} />
            <ellipse
              cx={-radius * 0.31}
              cy={-radius * 0.33}
              rx={radius * 0.29}
              ry={radius * 0.17}
              transform={`rotate(-35 ${-radius * 0.31} ${-radius * 0.33})`}
              fill={`url(#${specId})`}
              style={{ pointerEvents: 'none' }}
            />
          </>
        )}
      </g>

      <circle
        cx="0"
        cy="0"
        r={radius - rimStroke / 2}
        fill="none"
        stroke={isMinimal ? 'rgba(0, 0, 0, 0.72)' : 'rgba(0, 0, 0, 0.45)'}
        strokeWidth={rimStroke}
        style={{ pointerEvents: 'none' }}
      />
    </g>
  );
}
