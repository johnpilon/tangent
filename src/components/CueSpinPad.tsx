import { useRef } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { CueSpeed, CueTipState } from '@/types/tangent';
import { describeCueElevation, describeCueTip } from '@/lib/geometry';
import SpeedSlider from './SpeedSlider';

interface CueSpinPadProps {
  cueTip: CueTipState;
  onChange: (next: CueTipState) => void;
  onClose: () => void;
  /** Short landscape phones: lay the pad out in two columns so it fits without scrolling */
  wide?: boolean;
}

const MAX_TIP_RADIUS = 0.72; // Realistic miscue limit on cue ball face

const ELEVATION_PRESETS = [
  { deg: 5, label: 'Level 5°' },
  { deg: 35, label: '35° Swerve' },
  { deg: 65, label: '65° Massé' },
] as const;

export default function CueSpinPad({ cueTip, onChange, onClose, wide = false }: CueSpinPadProps) {
  const padRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);

  const elevDeg = Math.max(0, Math.min(80, cueTip.elevationDeg ?? 5));
  const speedFine = cueTip.speedFine ?? cueTip.speed;

  const updateFromClient = (clientX: number, clientY: number) => {
    const svg = padRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const r = rect.width / 2;

    let nx = (clientX - cx) / r;
    let ny = -(clientY - cy) / r; // +Y = top/follow, -Y = bottom/draw
    const mag = Math.hypot(nx, ny);
    if (mag > MAX_TIP_RADIUS) {
      nx = (nx / mag) * MAX_TIP_RADIUS;
      ny = (ny / mag) * MAX_TIP_RADIUS;
    }

    // Gentle magnetic snap to center / pure axes
    if (Math.hypot(nx, ny) < 0.1) {
      nx = 0;
      ny = 0;
    } else {
      if (Math.abs(nx) < 0.07) nx = 0;
      if (Math.abs(ny) < 0.07) ny = 0;
    }

    onChange({
      ...cueTip,
      tipX: Number(nx.toFixed(2)),
      tipY: Number(ny.toFixed(2)),
      enabled: true,
    });
  };

  // Side-view cue angle geometry for the tiny visual elevation schematic
  const elevRad = (elevDeg * Math.PI) / 180;
  const ballCx = 66;
  const ballCy = 26;
  const cueTipX = ballCx - 9.5;
  const cueTipY = ballCy - Math.sin(elevRad) * 4.5;
  const cueLen = 48;
  const cueButtX = cueTipX - Math.cos(elevRad) * cueLen;
  const cueButtY = cueTipY - Math.sin(elevRad) * cueLen;

  return (
    <div
      className={`${
        wide ? 'w-[452px] max-w-[calc(100vw-20px)] max-h-[calc(100dvh-58px)]' : 'w-[244px] max-h-[calc(100dvh-115px)]'
      } overflow-y-auto no-scrollbar rounded-2xl bg-zinc-950/95 border border-white/15 backdrop-blur-xl shadow-2xl p-3 space-y-2.5 text-zinc-100`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between">
        <div>
          <div className="text-xs font-semibold text-white">Cue Tip &amp; Elevation</div>
          <div className="text-[11px] text-emerald-300 font-medium">
            {describeCueTip(cueTip.tipX, cueTip.tipY)}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Reset Spin & Elevation (Center, 5° Level)"
            onClick={() =>
              onChange({
                ...cueTip,
                tipX: 0,
                tipY: 0,
                elevationDeg: 5,
                enabled: true,
              })
            }
            className="w-6 h-6 rounded-lg hover:bg-white/10 flex items-center justify-center text-zinc-400 hover:text-white"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Close spin widget"
            onClick={onClose}
            className="w-6 h-6 rounded-lg hover:bg-white/10 flex items-center justify-center text-zinc-400 hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className={wide ? 'flex items-start gap-3' : 'space-y-2.5'}>
      {/* Interactive Cue Ball Face */}
      <div className="flex justify-center flex-shrink-0">
        <svg
          ref={padRef}
          width="132"
          height="132"
          viewBox="-60 -60 120 120"
          className="cursor-crosshair select-none"
          style={{ touchAction: 'none' }}
          onPointerDown={(e) => {
            draggingRef.current = true;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // ignore
            }
            updateFromClient(e.clientX, e.clientY);
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current) return;
            updateFromClient(e.clientX, e.clientY);
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
          onPointerCancel={() => {
            draggingRef.current = false;
          }}
        >
          <defs>
            <radialGradient id="cue-pad-grad" cx="35%" cy="30%" r="70%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="68%" stopColor="#f4f0e6" />
              <stop offset="100%" stopColor="#c9c2b2" />
            </radialGradient>
          </defs>
          <circle
            cx="0"
            cy="0"
            r="54"
            fill="url(#cue-pad-grad)"
            stroke="rgba(255,255,255,0.3)"
            strokeWidth="2"
          />
          {/* Miscue limit ring */}
          <circle
            cx="0"
            cy="0"
            r={54 * MAX_TIP_RADIUS}
            fill="none"
            stroke="rgba(220, 38, 38, 0.28)"
            strokeWidth="1.2"
            strokeDasharray="3 3"
          />
          {/* Crosshairs */}
          <line x1="-44" y1="0" x2="44" y2="0" stroke="rgba(15, 23, 42, 0.16)" strokeWidth="1" />
          <line x1="0" y1="-44" x2="0" y2="44" stroke="rgba(15, 23, 42, 0.16)" strokeWidth="1" />
          {/* Contact point tip marker */}
          <circle
            cx={cueTip.tipX * 54}
            cy={-cueTip.tipY * 54}
            r="8.5"
            fill="#dc2626"
            stroke="#ffffff"
            strokeWidth="2"
          />
        </svg>
      </div>

      <div className={wide ? 'flex-1 min-w-0 space-y-2' : 'space-y-2.5'}>
      {/* Cue Elevation (0°–80°, default 5° normal level) with Live Side-View Cue Angle Schematic */}
      <div className={`${wide ? '' : 'pt-2 border-t border-white/10'} space-y-1.5`}>
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[11px] text-zinc-400">Cue Elevation</div>
            <div
              className={`text-[11px] font-bold tabular-nums ${
                elevDeg >= 45
                  ? 'text-amber-300'
                  : elevDeg >= 20
                    ? 'text-sky-300'
                    : 'text-zinc-200'
              }`}
            >
              {Math.round(elevDeg)}° · {describeCueElevation(elevDeg)}
            </div>
          </div>

          {/* Live Side-View Cue Angle Schematic */}
          <svg
            width="84"
            height="36"
            viewBox="0 0 84 36"
            className="rounded-lg bg-zinc-900/90 border border-white/10 flex-shrink-0"
          >
            {/* Table felt line */}
            <line x1="4" y1="33" x2="80" y2="33" stroke="#10b981" strokeWidth="1.8" opacity="0.65" />
            {/* Angle arc */}
            {elevDeg > 4 && (
              <path
                d={`M ${cueTipX - 18} ${cueTipY} A 18 18 0 0 1 ${(cueTipX - Math.cos(elevRad) * 18).toFixed(1)} ${(cueTipY - Math.sin(elevRad) * 18).toFixed(1)}`}
                fill="none"
                stroke="#fbbf24"
                strokeWidth="1.2"
                strokeDasharray="2 2"
              />
            )}
            {/* Cue stick side profile */}
            <line
              x1={cueButtX}
              y1={cueButtY}
              x2={cueTipX}
              y2={cueTipY}
              stroke="#e7cfa6"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <line
              x1={cueButtX}
              y1={cueButtY}
              x2={cueButtX + (cueTipX - cueButtX) * 0.42}
              y2={cueButtY + (cueTipY - cueButtY) * 0.42}
              stroke="#27272a"
              strokeWidth="4"
              strokeLinecap="round"
            />
            <circle cx={cueTipX} cy={cueTipY} r="1.8" fill="#38bdf8" />
            {/* Cue ball side profile */}
            <circle cx={ballCx} cy={ballCy} r="7" fill="#faf7ef" stroke="#a1a1aa" strokeWidth="0.9" />
          </svg>
        </div>

        <input
          type="range"
          aria-label="Cue elevation angle in degrees"
          data-testid="cue-elevation-slider"
          min={0}
          max={80}
          step={1}
          value={Math.round(elevDeg)}
          onChange={(e) =>
            onChange({
              ...cueTip,
              elevationDeg: Number(e.target.value),
              enabled: true,
            })
          }
          className="w-full h-1.5 accent-amber-400 cursor-pointer"
        />

        <div className="grid grid-cols-3 gap-1">
          {ELEVATION_PRESETS.map((preset) => {
            const active = Math.abs(elevDeg - preset.deg) <= 2;
            return (
              <button
                key={preset.deg}
                type="button"
                data-testid={`elevation-preset-${preset.deg}`}
                onClick={() =>
                  onChange({
                    ...cueTip,
                    elevationDeg: preset.deg,
                    enabled: true,
                  })
                }
                className={`h-6 rounded-md text-[10px] font-semibold transition-colors ${
                  active
                    ? preset.deg >= 50
                      ? 'bg-amber-400 text-zinc-950'
                      : 'bg-sky-400 text-zinc-950'
                    : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-white/10'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Upgraded Color-Coded Continuous Fine Speed Slider */}
      <div className="pt-2 border-t border-white/10">
        <SpeedSlider
          compact={wide}
          speedFine={speedFine}
          onChange={(speed: CueSpeed, nextFine: number) =>
            onChange({ ...cueTip, speed, speedFine: nextFine, enabled: true })
          }
        />
      </div>

      </div>
      </div>

      <label
        className={`${
          wide ? 'hidden' : 'flex'
        } items-center justify-between pt-1.5 border-t border-white/10 text-[11px] text-zinc-400 cursor-pointer`}
      >
        <span>Show tip badge on exports</span>
        <input
          type="checkbox"
          checked={cueTip.enabled}
          onChange={(e) => onChange({ ...cueTip, enabled: e.target.checked })}
          className="accent-emerald-500 w-3.5 h-3.5"
        />
      </label>
    </div>
  );
}
