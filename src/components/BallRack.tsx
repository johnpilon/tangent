import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Dices, Trash2, Triangle } from 'lucide-react';
import type { BallStyleId, BallType, Game, PlacedBall } from '@/types/tangent';
import { freeBall, rackBalls, stopFling, tapFeedback } from '@/lib/game';
import Ball from './Ball';

export type QuickRackPreset = '8-ball' | '9-ball' | '10-ball' | 'snooker';

const MAX_SNOOKER_REDS = 15;
/** Finger travel (CSS px) that turns a press on a rack ball into carrying it */
const LIFT_SLOP = 8;
/** A carried ball rides above the fingertip so it is never hidden under it */
const TOUCH_CARRY_OFFSET = 38;

interface RackDragState {
  ballType: BallType;
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  isLifted: boolean;
  isTouch: boolean;
}

interface BallRackProps {
  game: Game;
  balls: readonly PlacedBall[];
  /** The ball the next tap on the cloth places */
  pick: BallType | null;
  ballStyleId: BallStyleId;
  onPick: (ballType: BallType | null) => void;
  onDropFromRack: (ballType: BallType, clientX: number, clientY: number) => void;
  onRackLiftChange?: (lifting: boolean) => void;
  /**
   * While a ball is carried from the rack: where it would land. Returns true when the table is
   * showing the ball at that spot itself (the floating copy then steps aside).
   */
  onRackHover?: (ballType: BallType, clientX: number, clientY: number) => boolean;
  onRackHoverEnd?: () => void;
  /** Only the editor offers a full-table reset or quick random scatter. In AR the rack positions individual targets. */
  onSetup?: () => void;
  onRandom?: () => void;
}

/**
 * The balls of the selected game, always in reach under the table.
 * Tap one and then the cloth to place it, or drag it straight onto the table.
 */
export default function BallRack({
  game,
  balls,
  pick,
  ballStyleId,
  onPick,
  onDropFromRack,
  onRackLiftChange,
  onRackHover,
  onRackHoverEnd,
  onSetup,
  onRandom,
}: BallRackProps) {
  const rack = rackBalls(game);
  const inSetup = !onSetup;
  // Up to eight sit in one row; a longer rack splits into two even rows.
  const cols = rack.length > 8 ? Math.ceil(rack.length / 2) : rack.length;
  const redsLeft = MAX_SNOOKER_REDS - balls.filter((b) => b.ballType === 'red').length;
  const dragRef = useRef<RackDragState | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  useEffect(() => stopFling(gridRef.current), []);
  const [liftedBall, setLiftedBall] = useState<{
    ballType: BallType;
    x: number;
    y: number;
    /** The table is drawing this ball on its landing spot, so the floating copy hides */
    onTable?: boolean;
  } | null>(null);

  const choose = (ballType: BallType) => {
    // In AR tapping a used number lets you reposition its target with the next tap.
    if (!freeBall(ballType, balls) && (!inSetup || ballType === 'red')) return;
    onPick(!inSetup && ballType === pick ? null : ballType);
    tapFeedback();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>, ballType: BallType) => {
    if (!e.isPrimary || e.button !== 0 || (ballType === 'red' && !redsLeft)) return;
    dragRef.current = {
      ballType,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      clientX: e.clientX,
      clientY: e.clientY,
      isLifted: false,
      isTouch: e.pointerType === 'touch',
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    drag.clientX = e.clientX;
    drag.clientY = e.clientY;

    if (!drag.isLifted) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) <= LIFT_SLOP) return;
      drag.isLifted = true;
      onRackLiftChange?.(true);
    } else {
      e.preventDefault();
    }
    const carryY = drag.isTouch ? e.clientY - TOUCH_CARRY_OFFSET : e.clientY;
    setLiftedBall({
      ballType: drag.ballType,
      x: e.clientX,
      y: carryY,
      onTable: onRackHover?.(drag.ballType, e.clientX, carryY) ?? false,
    });
  };

  const endDrag = (e: React.PointerEvent<HTMLButtonElement>, dropped: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    dragRef.current = null;
    setLiftedBall(null);
    onRackHoverEnd?.();
    if (drag.isLifted) {
      onRackLiftChange?.(false);
      if (dropped) {
        onDropFromRack(
          drag.ballType,
          drag.clientX,
          drag.isTouch ? drag.clientY - TOUCH_CARRY_OFFSET : drag.clientY
        );
      }
    } else if (dropped) {
      choose(drag.ballType);
    }
  };

  return (
    <>
      {liftedBall && !liftedBall.onTable && (
        <div
          className="fixed pointer-events-none z-[80]"
          style={{
            left: liftedBall.x,
            top: liftedBall.y,
            transform: 'translate(-50%, -50%) scale(1.18)',
          }}
        >
          <svg width="46" height="46" viewBox="-23 -23 46 46">
            <Ball
              ballType={liftedBall.ballType}
              radius={18}
              ballStyle={ballStyleId}
              showShadow={false}
            />
          </svg>
        </div>
      )}

      <div className="tg-tools tg-rack" data-testid={inSetup ? 'ar-ball-rack' : 'ball-rack'} aria-label="Ball rack">
        <div
          ref={gridRef}
          className="tg-rack-grid"
          data-rows={rack.length > 8 ? 2 : 1}
          style={{ '--cols': cols } as CSSProperties}
        >
          {rack.map((ballType) => {
            const isRed = ballType === 'red';
            const onTable = !freeBall(ballType, balls);
            const name = ballType === 'cue' ? 'Cue ball' : isRed ? 'Red' : `${ballType} ball`;
            const label = isRed
              ? `${name}, ${redsLeft} left`
              : onTable
                ? `${name}, on the table`
                : name;
            return (
              <button
                key={ballType}
                type="button"
                data-testid={`${inSetup ? 'ar-' : ''}rack-ball-${ballType}`}
                data-on-table={onTable || undefined}
                data-carried={liftedBall?.ballType === ballType || undefined}
                aria-label={inSetup && !isRed ? `${onTable ? 'Move' : 'Place'} ${ballType}` : label}
                aria-pressed={pick === ballType}
                aria-disabled={(onTable && (!inSetup || isRed)) || undefined}
                title={onTable ? `${name} is on the table` : `${name}: tap, then tap the table, or drag it on`}
                onPointerDown={(e) => handlePointerDown(e, ballType)}
                onPointerMove={handlePointerMove}
                onPointerUp={(e) => endDrag(e, true)}
                onPointerCancel={(e) => endDrag(e, false)}
                onLostPointerCapture={(e) => endDrag(e, false)}
                // Keyboard and assistive activation (a finger or mouse is handled on release above)
                onClick={(e) => {
                  if (e.detail === 0) choose(ballType);
                }}
              >
                <svg viewBox="-16 -16 32 32" aria-hidden>
                  <Ball ballType={ballType} radius={15} ballStyle={ballStyleId} showShadow={false} />
                </svg>
                {isRed && <b>{redsLeft}</b>}
              </button>
            );
          })}
        </div>
        {(onRandom || onSetup) && (
          <div className="tg-rack-actions">
            {onRandom && (
              <button
                type="button"
                className="tg-rack-random"
                aria-label={balls.length >= 2 ? 'Scatter balls randomly' : 'Deal random spread'}
                title={balls.length >= 2 ? 'Scatter balls to random spots' : 'Deal a random spread'}
                data-testid="rack-random-button"
                onClick={() => {
                  tapFeedback();
                  onRandom();
                }}
              >
                <Dices />
                <span>Random</span>
              </button>
            )}
            {onSetup && (
              <button
                type="button"
                aria-label="Rack and reset"
                title="Rack or clear the table"
                data-testid="rack-setup-button"
                onClick={onSetup}
              >
                <Triangle />
                <span>Rack</span>
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/** Where a ball lifted off the table is dropped to take it away. It takes the rack's place. */
export function RemoveZone({
  zoneRef,
  over,
}: {
  zoneRef: React.RefObject<HTMLDivElement>;
  over: boolean;
}) {
  return (
    <div
      ref={zoneRef}
      data-testid="remove-drop-zone"
      data-over={over}
      className="tg-tools tg-remove"
    >
      <Trash2 />
      <span>{over ? 'Release to remove the ball' : 'Drop here to remove the ball'}</span>
    </div>
  );
}
