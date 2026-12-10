import { useRef } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { ClothSpeedId, CueSpeed, CueTipState, ShotCueMode } from '@/types/tangent';
import { describeCueElevation, describeCueTip } from '@/lib/geometry';
import SpeedSlider from './SpeedSlider';

interface CueSpinPadProps {
  cueTip: CueTipState;
  clothSpeedId?: ClothSpeedId;
  onChangeClothSpeed?: (speed: ClothSpeedId) => void;
  onChange: (next: CueTipState) => void;
  onClose: () => void;
  /** Short landscape phones: lay the pad out in two columns so it fits without scrolling */
  wide?: boolean;
}

const MAX_TIP_RADIUS = 0.72; // Realistic miscue limit on cue ball face

const SHOT_MODE_OPTIONS: ReadonlyArray<{
  id: ShotCueMode;
  label: string;
}> = [
  { id: 'standard', label: 'Normal' },
  { id: 'jump', label: '⚡ Jump' },
  { id: 'masse', label: '🌀 Massé' },
];

const ELEVATION_PRESETS_BY_MODE: Record<
  ShotCueMode,
  ReadonlyArray<{ deg: number; label: string }>
> = {
  standard: [
    { deg: 5, label: '5° Level' },
    { deg: 14, label: '14° Elevated' },
    { deg: 24, label: '24° Swerve' },
  ],
  jump: [
    { deg: 32, label: '32° Long' },
    { deg: 45, label: '45° Jump' },
    { deg: 58, label: '58° High Hop' },
  ],
  masse: [
    { deg: 38, label: '38° Swerve' },
    { deg: 58, label: '58° Massé' },
    { deg: 74, label: '74° Extreme' },
  ],
};

const CLOTH_SPEED_PILLS: ReadonlyArray<{ id: ClothSpeedId; label: string }> = [
  { id: 'fast', label: 'Fast' },
  { id: 'medium', label: 'Med' },
  { id: 'slow', label: 'Slow' },
];

export default function CueSpinPad({
  cueTip,
  clothSpeedId,
  onChangeClothSpeed,
  onChange,
  onClose,
  wide = false,
}: CueSpinPadProps) {
  const padRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);

  const shotMode: ShotCueMode = cueTip.shotMode ?? 'standard';
  const elevDeg = Math.max(0, Math.min(80, cueTip.elevationDeg ?? 5));
  const speedFine = cueTip.speedFine ?? cueTip.speed;
  const elevPresets = ELEVATION_PRESETS_BY_MODE[shotMode];

  const handleSelectShotMode = (mode: ShotCueMode) => {
    if (mode === 'standard') {
      onChange({
        ...cueTip,
        shotMode: 'standard',
        elevationDeg: 5,
        enabled: true,
      });
      return;
    }
    if (mode === 'jump') {
      onChange({
        ...cueTip,
        shotMode: 'jump',
        elevationDeg: 45,
        tipY: Math.max(-0.32, cueTip.tipY),
        enabled: true,
      });
      return;
    }
    // masse
    onChange({
      ...cueTip,
      shotMode: 'masse',
      elevationDeg: 58,
      tipX: Math.abs(cueTip.tipX) < 0.2 ? 0.45 : cueTip.tipX,
      enabled: true,
    });
  };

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

    // Legal jump shots cannot scoop beneath the bottom equator
    if (shotMode === 'jump' && ny < -0.32) {
      ny = -0.32;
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

  // Side-view cue angle geometry for the live visual elevation / jump schematic
  const elevRad = (elevDeg * Math.PI) / 180;
  const isJump = shotMode === 'jump';
  const ballCx = isJump ? 44 : 66;
  const ballCy = 29;
  const cueTipX = ballCx - (isJump ? 6.8 : 9.5);
  const cueTipY = ballCy - Math.sin(elevRad) * (isJump ? 5.2 : 4.5);
  const cueLen = isJump ? 34 : 48;
  const cueButtX = cueTipX - Math.cos(elevRad) * cueLen;
  const cueButtY = cueTipY - Math.sin(elevRad) * cueLen;
  // Parabolic arc peak height scales with jump angle
  const jumpApexY = Math.max(5, 21 - ((elevDeg - 25) / 45) * 14);

  return (
    <div
      className={`${
        wide
          ? 'w-[476px] max-w-[calc(100vw-20px)] max-h-[calc(100dvh-66px)]'
          : 'w-[258px] max-w-[calc(100vw-20px)] max-h-[calc(100dvh-132px)]'
      } overflow-y-auto no-scrollbar rounded-2xl bg-zinc-950/95 border border-white/15 backdrop-blur-xl shadow-2xl p-3 space-y-2.5 text-zinc-100`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between">
        <div>
          <div className="text-xs font-semibold text-white">Cue Tip &amp; Shot Type</div>
          <div className="text-[11px] text-emerald-300 font-medium">
            {describeCueTip(cueTip.tipX, cueTip.tipY)}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Reset Spin & Elevation (Normal, Center, 5°)"
            onClick={() =>
              onChange({
                ...cueTip,
                shotMode: 'standard',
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

      {/* 3-Segment Shot Type Selector: Normal | ⚡ Jump | 🌀 Massé */}
      <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-zinc-900 border border-white/10">
        {SHOT_MODE_OPTIONS.map((opt) => {
          const active = shotMode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              data-testid={`shot-mode-${opt.id}`}
              onClick={() => handleSelectShotMode(opt.id)}
              className={`h-7 rounded-lg text-[11px] font-bold transition-all ${
                active
                  ? opt.id === 'jump'
                    ? 'bg-violet-500 text-white shadow-sm'
                    : opt.id === 'masse'
                      ? 'bg-amber-400 text-zinc-950 shadow-sm'
                      : 'bg-emerald-500 text-zinc-950 shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/5'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <div className={wide ? 'flex items-start gap-3' : 'space-y-2.5'}>
        {/* Interactive Cue Ball Face */}
        <div className="flex flex-col items-center gap-1.5 flex-shrink-0">
          <svg
            ref={padRef}
            width="126"
            height="126"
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
              <clipPath id="cue-pad-face-clip">
                <circle cx="0" cy="0" r="54" />
              </clipPath>
            </defs>
            <circle
              cx="0"
              cy="0"
              r="54"
              fill="url(#cue-pad-grad)"
              stroke={
                shotMode === 'jump'
                  ? 'rgba(168, 85, 247, 0.7)'
                  : shotMode === 'masse'
                    ? 'rgba(251, 191, 36, 0.7)'
                    : 'rgba(255,255,255,0.3)'
              }
              strokeWidth="2"
            />
            {/* Shade legal jump non-scoop lower zone */}
            {shotMode === 'jump' && (
              <rect
                x="-54"
                y={0.32 * 54}
                width="108"
                height="40"
                fill="rgba(244, 63, 94, 0.16)"
                clipPath="url(#cue-pad-face-clip)"
              />
            )}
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
            <line
              x1="-44"
              y1="0"
              x2="44"
              y2="0"
              stroke="rgba(15, 23, 42, 0.16)"
              strokeWidth="1"
            />
            <line
              x1="0"
              y1="-44"
              x2="0"
              y2="44"
              stroke="rgba(15, 23, 42, 0.16)"
              strokeWidth="1"
            />
            {/* Contact point tip marker */}
            <circle
              cx={cueTip.tipX * 54}
              cy={-cueTip.tipY * 54}
              r="8.5"
              fill={shotMode === 'jump' ? '#7c3aed' : '#dc2626'}
              stroke="#ffffff"
              strokeWidth="2"
            />
          </svg>

          {/* Compact Cloth Speed 3-pill Toggle */}
          {clothSpeedId && onChangeClothSpeed && (
            <div className="w-full flex items-center justify-between gap-1.5 pt-0.5">
              <span className="text-[10px] font-medium text-zinc-400 whitespace-nowrap">
                Cloth
              </span>
              <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-zinc-900 border border-white/10">
                {CLOTH_SPEED_PILLS.map((pill) => {
                  const active = clothSpeedId === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      data-testid={`spin-cloth-speed-${pill.id}`}
                      onClick={() => onChangeClothSpeed(pill.id)}
                      className={`h-5 px-2 rounded-md text-[10px] font-bold transition-colors ${
                        active
                          ? 'bg-emerald-500 text-zinc-950'
                          : 'text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className={wide ? 'flex-1 min-w-0 space-y-2' : 'space-y-2.5'}>
          {/* Cue Elevation (0°–80°) with Live Side-View Cue & Jump Arc Schematic */}
          <div className={`${wide ? '' : 'pt-2 border-t border-white/10'} space-y-1.5`}>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] text-zinc-400">
                  {shotMode === 'jump' ? 'Jump Angle' : 'Cue Elevation'}
                </div>
                <div
                  className={`text-[11px] font-bold tabular-nums truncate ${
                    shotMode === 'jump'
                      ? 'text-violet-300'
                      : elevDeg >= 45
                        ? 'text-amber-300'
                        : elevDeg >= 20
                          ? 'text-sky-300'
                          : 'text-zinc-200'
                  }`}
                >
                  {shotMode === 'jump'
                    ? `${Math.round(elevDeg)}° Jump`
                    : describeCueElevation(elevDeg)}
                </div>
              </div>

              {/* Live Side-View Cue Angle & Jump-Over-Obstacle Schematic */}
              <svg
                width="94"
                height="40"
                viewBox="0 0 94 40"
                className="rounded-lg bg-zinc-900/90 border border-white/10 flex-shrink-0"
              >
                {/* Table felt line */}
                <line
                  x1="3"
                  y1="36"
                  x2="91"
                  y2="36"
                  stroke="#10b981"
                  strokeWidth="1.8"
                  opacity="0.7"
                />

                {/* Jump mode: parabolic hop arc + miniature obstacle ball */}
                {isJump && (
                  <>
                    <path
                      d={`M ${ballCx} ${ballCy} Q ${ballCx + 22} ${jumpApexY.toFixed(1)} ${ballCx + 42} ${ballCy}`}
                      fill="none"
                      stroke="#a855f7"
                      strokeWidth="1.8"
                      strokeDasharray="2.5 2.5"
                    />
                    <circle
                      cx={ballCx + 23}
                      cy={30.5}
                      r="5.5"
                      fill="#f59e0b"
                      stroke="#78350f"
                      strokeWidth="0.9"
                    />
                    <circle cx={ballCx + 21.5} cy={28.8} r="1.4" fill="rgba(255,255,255,0.65)" />
                  </>
                )}

                {/* Angle arc */}
                {elevDeg > 4 && (
                  <path
                    d={`M ${cueTipX - 15} ${cueTipY} A 15 15 0 0 1 ${(cueTipX - Math.cos(elevRad) * 15).toFixed(1)} ${(cueTipY - Math.sin(elevRad) * 15).toFixed(1)}`}
                    fill="none"
                    stroke={isJump ? '#c084fc' : '#fbbf24'}
                    strokeWidth="1.2"
                    strokeDasharray="2 2"
                  />
                )}

                {/* Cue stick side profile (compact carbon phenolic jump cue vs standard maple cue) */}
                <line
                  x1={cueButtX}
                  y1={cueButtY}
                  x2={cueTipX}
                  y2={cueTipY}
                  stroke={isJump ? '#27272a' : '#e7cfa6'}
                  strokeWidth={isJump ? '3.4' : '3.2'}
                  strokeLinecap="round"
                />
                <line
                  x1={cueButtX}
                  y1={cueButtY}
                  x2={cueButtX + (cueTipX - cueButtX) * 0.42}
                  y2={cueButtY + (cueTipY - cueButtY) * 0.42}
                  stroke={isJump ? '#52525b' : '#27272a'}
                  strokeWidth="4"
                  strokeLinecap="round"
                />
                <circle cx={cueTipX} cy={cueTipY} r="1.9" fill={isJump ? '#a855f7' : '#38bdf8'} />

                {/* Cue ball side profile */}
                <circle
                  cx={ballCx}
                  cy={ballCy}
                  r={isJump ? '6' : '7'}
                  fill="#faf7ef"
                  stroke="#a1a1aa"
                  strokeWidth="0.9"
                />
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
              className={`w-full h-1.5 cursor-pointer ${
                shotMode === 'jump' ? 'accent-violet-400' : 'accent-amber-400'
              }`}
            />

            <div className="grid grid-cols-3 gap-1">
              {elevPresets.map((preset) => {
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
                        ? shotMode === 'jump'
                          ? 'bg-violet-500 text-white'
                          : preset.deg >= 50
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
