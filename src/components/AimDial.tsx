import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface AimDialProps {
  /** Turn the aim line by this many degrees (positive = clockwise on the table) */
  onNudge: (deg: number) => void;
}

/** One tap of an arrow */
const STEP_DEG = 0.05;
/** Degrees per CSS pixel dragged along the wheel: 80 px to the degree */
const DRAG_DEG_PER_PX = 0.0125;
const TICK_PX = 7;

/**
 * Fine-aim thumbwheel. Dragging the cue gets the shot roughly lined up; this dials in the last
 * fraction of a degree without a finger anywhere near the cue ball: tap an arrow for a tenth of
 * a degree (hold to keep going) or roll the ridged strip.
 */
export default function AimDial({ onNudge }: AimDialProps) {
  const [offsetPx, setOffsetPx] = useState(0);
  const dragRef = useRef<{ pointerId: number; lastX: number } | null>(null);
  const repeatRef = useRef<{ timer: ReturnType<typeof setTimeout> | null }>({ timer: null });
  const nudgeRef = useRef(onNudge);
  nudgeRef.current = onNudge;

  const stopRepeat = () => {
    if (repeatRef.current.timer) clearTimeout(repeatRef.current.timer);
    repeatRef.current.timer = null;
  };
  useEffect(() => stopRepeat, []);

  const startRepeat = (dir: -1 | 1) => {
    stopRepeat();
    nudgeRef.current(dir * STEP_DEG);
    setOffsetPx((o) => o + dir * (STEP_DEG / DRAG_DEG_PER_PX));
    let count = 0;
    const tick = () => {
      count++;
      // Still a tenth at a time for the first second, then it picks up
      const step = count > 14 ? STEP_DEG * 4 : STEP_DEG;
      nudgeRef.current(dir * step);
      setOffsetPx((o) => o + dir * (step / DRAG_DEG_PER_PX));
      repeatRef.current.timer = setTimeout(tick, 70);
    };
    repeatRef.current.timer = setTimeout(tick, 380);
  };

  const arrow = (dir: -1 | 1) => (
    <button
      type="button"
      data-testid={dir < 0 ? 'aim-nudge-left' : 'aim-nudge-right'}
      aria-label={dir < 0 ? 'Aim a touch anticlockwise' : 'Aim a touch clockwise'}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        startRepeat(dir);
      }}
      onPointerUp={stopRepeat}
      onPointerCancel={stopRepeat}
      onLostPointerCapture={stopRepeat}
      onContextMenu={(e) => e.preventDefault()}
      className="w-8 flex-shrink-0 flex items-center justify-center text-zinc-100 active:bg-zinc-700 touch-none select-none"
    >
      {dir < 0 ? (
        <ChevronLeft className="w-4 h-4 stroke-[2.6]" />
      ) : (
        <ChevronRight className="w-4 h-4 stroke-[2.6]" />
      )}
    </button>
  );

  return (
    <div
      data-testid="aim-dial"
      title="Fine aim: tap an arrow for a tenth of a degree, or roll the wheel"
      className="h-8 min-w-0 flex-1 flex items-stretch rounded-lg border border-zinc-600 bg-zinc-900 overflow-hidden"
    >
      {arrow(-1)}
      <div
        role="slider"
        aria-label="Fine aim"
        aria-valuetext="Roll to turn the aim"
        aria-valuenow={0}
        tabIndex={0}
        data-testid="aim-dial-wheel"
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') onNudge(-STEP_DEG);
          if (e.key === 'ArrowRight') onNudge(STEP_DEG);
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { pointerId: e.pointerId, lastX: e.clientX };
        }}
        onPointerMove={(e) => {
          const drag = dragRef.current;
          if (!drag || drag.pointerId !== e.pointerId) return;
          const dx = e.clientX - drag.lastX;
          if (dx === 0) return;
          drag.lastX = e.clientX;
          setOffsetPx((o) => o + dx);
          onNudge(dx * DRAG_DEG_PER_PX);
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        onPointerCancel={() => {
          dragRef.current = null;
        }}
        className="relative min-w-[44px] flex-1 border-x border-zinc-700 cursor-ew-resize touch-none select-none overflow-hidden"
      >
        {/* Ridges that travel with the thumb */}
        <div
          aria-hidden="true"
          className="absolute inset-y-[7px] -inset-x-4"
          style={{
            backgroundImage: `repeating-linear-gradient(90deg, rgba(203,199,188,0.5) 0 1.5px, transparent 1.5px ${TICK_PX}px)`,
            backgroundPositionX: `${((offsetPx % TICK_PX) + TICK_PX) % TICK_PX}px`,
          }}
        />
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(90deg, #181714 0%, rgba(24,23,20,0) 32%, rgba(24,23,20,0) 68%, #181714 100%)',
          }}
        />
        <div aria-hidden="true" className="absolute inset-y-[3px] left-1/2 w-[2px] -ml-px bg-emerald-200" />
      </div>
      {arrow(1)}
    </div>
  );
}
