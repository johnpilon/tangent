import { useRef } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { CueSpeed, CueTipState } from '@/types/tangent';
import { describeCueTip, SPEED_LABELS } from '@/lib/geometry';

interface CueSpinPadProps {
  cueTip: CueTipState;
  onChange: (next: CueTipState) => void;
  onClose: () => void;
}

const MAX_TIP_RADIUS = 0.72; // Realistic miscue limit on cue ball face

export default function CueSpinPad({ cueTip, onChange, onClose }: CueSpinPadProps) {
  const padRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);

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

  return (
    <div
      className="w-[228px] rounded-2xl bg-zinc-950/95 border border-white/15 backdrop-blur-xl shadow-2xl p-3 space-y-2.5 text-zinc-100"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between">
        <div>
          <div className="text-xs font-semibold text-white">Cue Ball Contact</div>
          <div className="text-[11px] text-emerald-300 font-medium">
            {describeCueTip(cueTip.tipX, cueTip.tipY)}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Reset to Center"
            onClick={() => onChange({ ...cueTip, tipX: 0, tipY: 0, enabled: true })}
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

      {/* Interactive Cue Ball Face */}
      <div className="flex justify-center">
        <svg
          ref={padRef}
          width="136"
          height="136"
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
          <circle cx="0" cy="0" r="54" fill="url(#cue-pad-grad)" stroke="rgba(255,255,255,0.3)" strokeWidth="2" />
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

      {/* Speed 1-5 Selector */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-zinc-400">Shot Speed</span>
          <span className="text-zinc-200 font-medium">
            {SPEED_LABELS[cueTip.speed]} ({cueTip.speed}/5)
          </span>
        </div>
        <div className="grid grid-cols-5 gap-1">
          {([1, 2, 3, 4, 5] as CueSpeed[]).map((spd) => (
            <button
              key={spd}
              type="button"
              onClick={() => onChange({ ...cueTip, speed: spd, enabled: true })}
              className={`h-7 rounded-lg text-xs font-semibold transition-colors ${
                cueTip.speed === spd
                  ? 'bg-emerald-500 text-zinc-950'
                  : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border border-white/10'
              }`}
            >
              {spd}
            </button>
          ))}
        </div>
      </div>

      <label className="flex items-center justify-between pt-1 border-t border-white/10 text-[11px] text-zinc-400 cursor-pointer">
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
