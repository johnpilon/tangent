import type { CueSpeed } from '@/types/tangent';
import {
  describeSpeedFine,
  getSpeedColor,
  SPEED_LABELS,
} from '@/lib/geometry';

interface SpeedSliderProps {
  speedFine: number;
  onChange: (speed: CueSpeed, speedFine: number) => void;
  compact?: boolean;
  /** Just the colour track, for single-row layouts */
  trackOnly?: boolean;
}

const DETENT_COLORS: Record<CueSpeed, string> = {
  1: '#38bdf8',
  2: '#34d399',
  3: '#fbbf24',
  4: '#f97316',
  5: '#f43f5e',
};

/**
 * Continuous fine shot-speed slider (1.0 - 5.0) with:
 * - Full-spectrum visual power gradient (Cyan -> Emerald -> Gold -> Orange -> Crimson)
 * - Gentle magnetic detent snap near calibrated integer levels (1, 2, 3, 4, 5)
 * - 1-tap calibrated detent chips underneath for instant level snapping
 */
export default function SpeedSlider({
  speedFine,
  onChange,
  compact = false,
  trackOnly = false,
}: SpeedSliderProps) {
  const clamped = Math.max(1, Math.min(5, speedFine));
  const pct = ((clamped - 1) / 4) * 100;
  const activeColor = getSpeedColor(clamped);
  const nearestInt = Math.max(1, Math.min(5, Math.round(clamped))) as CueSpeed;
  const isAtExactDetent = Math.abs(clamped - nearestInt) < 0.04;

  const handleRangeChange = (raw: number) => {
    // Gentle magnetic snap when passing right over a calibrated integer speed
    const nearest = Math.round(raw);
    const snapped = Math.abs(raw - nearest) <= 0.075 ? nearest : Math.round(raw * 20) / 20;
    const finalFine = Math.max(1, Math.min(5, snapped));
    const finalInt = Math.max(1, Math.min(5, Math.round(finalFine))) as CueSpeed;
    onChange(finalInt, Number(finalFine.toFixed(2)));
  };

  return (
    <div className={`w-full select-none ${compact ? 'space-y-1' : 'space-y-1.5'}`}>
      {/* Live Color-Coded Speed Readout */}
      <div className={`${trackOnly ? 'hidden' : 'flex'} items-center justify-between text-[11px] leading-none`}>
        {!compact && <span className="text-zinc-400">Shot Speed</span>}
        <span
          className="font-bold tabular-nums flex items-center gap-1.5"
          style={{ color: activeColor }}
        >
          <span
            className="w-2 h-2 rounded-full inline-block flex-shrink-0"
            style={{
              backgroundColor: activeColor,
              boxShadow: `0 0 8px ${activeColor}`,
            }}
          />
          <span>{clamped.toFixed(1)}</span>
          <span className="text-zinc-300 font-medium">
            {describeSpeedFine(clamped)}
          </span>
        </span>
        {compact && (
          <span className="text-[9.5px] text-zinc-500 hidden sm:inline">
            Slide or tap 1–5
          </span>
        )}
      </div>

      {/* Glowing 5-Color Spectrum Slider Track */}
      <div className={`relative flex items-center ${trackOnly ? 'h-10' : 'h-6'}`}>
        {/* Background full-spectrum power gradient bar */}
        <div
          className="w-full h-2 rounded-full relative overflow-hidden border border-white/15 shadow-inner"
          style={{
            background:
              'linear-gradient(90deg, #38bdf8 0%, #34d399 25%, #fbbf24 50%, #f97316 75%, #f43f5e 100%)',
          }}
        >
          {/* Dimmed right-side unfilled veil so power fill pops immediately */}
          <div
            className="absolute top-0 bottom-0 right-0 bg-zinc-950/72 pointer-events-none"
            style={{ left: `${pct}%` }}
          />
          {/* Calibrated integer notch marks */}
          {[0, 25, 50, 75, 100].map((mark) => (
            <span
              key={mark}
              className="absolute top-0 bottom-0 w-0.5 bg-zinc-950/60 pointer-events-none"
              style={{ left: `calc(${mark}% - 1px)` }}
            />
          ))}
        </div>

        {/* Custom Precision Color Thumb */}
        <div
          aria-hidden="true"
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 pointer-events-none rounded-full border-2 border-white transition-[width,height] duration-100"
          style={{
            left: `${pct}%`,
            width: isAtExactDetent ? '17px' : '15px',
            height: isAtExactDetent ? '17px' : '15px',
            backgroundColor: activeColor,
            boxShadow: `0 0 12px ${activeColor}cc, 0 2px 6px rgba(0,0,0,0.7)`,
          }}
        />

        {/* Accessible Full-Hit-Area Native Range Input */}
        <input
          type="range"
          aria-label="Shot speed fine control"
          data-testid="speed-fine-slider"
          min={1}
          max={5}
          step={0.05}
          value={clamped}
          onChange={(e) => handleRangeChange(parseFloat(e.target.value))}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </div>

      {/* 5 Tappable Calibrated Detent Pills */}
      <div className={`${trackOnly ? 'hidden' : 'grid'} grid-cols-5 gap-1`}>
        {([1, 2, 3, 4, 5] as CueSpeed[]).map((spd) => {
          const isExact = Math.abs(clamped - spd) < 0.05;
          const isNearest = nearestInt === spd;
          const color = DETENT_COLORS[spd];
          return (
            <button
              key={spd}
              type="button"
              data-testid={`speed-detent-${spd}`}
              title={`Speed ${spd}: ${SPEED_LABELS[spd]}`}
              onClick={() => onChange(spd, spd)}
              className={`rounded-md font-bold tabular-nums transition-all ${
                compact ? 'h-5 text-[10px]' : 'h-6 text-[11px]'
              } ${
                isExact
                  ? 'text-zinc-950 shadow-sm scale-[1.03]'
                  : isNearest
                    ? 'bg-zinc-800/90 text-white border'
                    : 'bg-zinc-900/70 hover:bg-zinc-800 text-zinc-400 border border-white/8'
              }`}
              style={
                isExact
                  ? { backgroundColor: color, boxShadow: `0 0 10px ${color}66` }
                  : isNearest
                    ? { borderColor: `${color}88`, color }
                    : undefined
              }
            >
              {spd}
            </button>
          );
        })}
      </div>
    </div>
  );
}
