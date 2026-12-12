import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { Trash2, Check, ChevronDown, CircleDot, Crosshair, Grid2X2, PencilLine,
  Redo2, ScanLine, Share2, SlidersHorizontal, Undo2, X } from 'lucide-react';
import type { BallType, BallStyleId, Game, PlacedBall, StrokeStyle, TableSizeId, ToolMode } from '@/types/tangent';
import { freeBall, games, groupOf, palette, pickLabel, tapFeedback, type Pick } from '@/lib/game';
import { TABLE_SIZES } from '@/lib/table-spec';
import { useBackDismiss } from '@/lib/back-stack';
import Ball from './Ball';
import ThumbWheel, { WheelButton, type OpenWheel, type WheelPress } from './ThumbWheel';
import CueIcon from './CueIcon';
import { COLORS, TOOLS, CURVE_BEND_PRESETS, type CurveBendPreset } from './DrawToolbar';

export function Sheet({ title, onClose, onBack, children }: {
  title: string; onClose: () => void; onBack?: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useBackDismiss(true, onBack ?? onClose);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className="tg-sheet" ref={ref} aria-label={title}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div>
      <header><h2>{title}</h2><button className="tg-icon" aria-label="Close" onClick={onClose}><X /></button></header>
      {children}
    </div>
  </dialog>;
}

export function Action({ icon, children, onClick, disabled, active }: {
  icon: ReactNode; children: ReactNode; onClick: () => void; disabled?: boolean; active?: boolean;
}) {
  return <button className="tg-action" onClick={onClick} disabled={disabled} aria-pressed={active}>
    <i className="tg-action-icon">{icon}</i><span>{children}</span>{active && <Check className="ml-auto" />}
  </button>;
}

export function GameBall({game}: {game: Game}) {
  return <svg width="33" height="33" viewBox="-17 -17 34 34" aria-hidden>
    <Ball ballType={game === 'snooker' ? 'red' : game === '9-ball' ? '9' : game === '10-ball' ? '10' :
      game === 'custom' ? 'cue' : '8'} radius={15} />
  </svg>;
}

export function BallEditor({ ball, balls, game, style, onEdit, onRemove, onClose }: {
  ball: PlacedBall; balls: PlacedBall[]; game: Game; style: BallStyleId;
  onEdit: (next: PlacedBall[]) => void; onRemove: () => void; onClose: () => void;
}) {
  const choices = game === '8-ball' ? palette('custom') : palette(game);
  const select = (type: BallType, groupOnly = false) => {
    onEdit(balls.map(b => {
      if (b.id === ball.id) return { ...b, ballType:type, groupOnly };
      if (type !== 'red' && b.ballType === type) return { ...b, ballType:ball.ballType, groupOnly:ball.groupOnly };
      return b;
    }));
  };
  return <Sheet title="Change ball" onClose={onClose}>
    <div className="tg-ball-grid">
      {choices.map(t => {
        if (t === 'solid' || t === 'stripe') return null;
        const used = balls.some(b => b.id !== ball.id && b.ballType === t);
        return <button key={t} onClick={() => select(t)} aria-label={'Use ' + pickLabel(t)}
          disabled={t === 'red' && !freeBall(t, balls)}
          aria-pressed={!ball.groupOnly && t === ball.ballType}
          className="grid place-items-center">
          <svg width="46" height="46" viewBox="-16 -16 32 32" className={used && t !== 'red' ? 'opacity-50' : ''}>
            <Ball ballType={t} radius={15} ballStyle={style} />
          </svg>
        </button>;
      })}
    </div>
    {game === '8-ball' && <div className="tg-switch">{(['solid','stripe'] as const).map(group => {
      const t = groupOf(ball.ballType) === group ? ball.ballType : freeBall(group, balls);
      return <button key={group} disabled={!t} aria-pressed={ball.groupOnly && groupOf(ball.ballType) === group}
        onClick={() => t && select(t,true)}>{group}</button>;
    })}</div>}
    {balls.length > 1 && <p>Choosing a dimmed ball swaps their positions.</p>}
    <Action icon={<Trash2 />} onClick={onRemove}>Remove ball</Action>
  </Sheet>;
}

export function TopBar({ game, size, onGame, undo, redo, onShare, onScan, faded }: {
  game: Game; size: TableSizeId; onGame: () => void; undo?: () => void; redo?: () => void;
  onShare: () => void; onScan: () => void; faded: boolean;
}) {
  return <header className="tg-top" data-faded={faded}>
    <button className="tg-game" onClick={onGame} aria-label={'Change game, ' + games[game]}>
      <GameBall game={game} />
      <span><strong>{games[game]}</strong><small>{TABLE_SIZES[size].shortLabel} table</small></span>
      <ChevronDown size={15} />
    </button>
    <div className="flex-1" />
    <button className="tg-icon" aria-label="Undo" disabled={!undo} onClick={undo}><Undo2 /></button>
    <button className="tg-icon" aria-label="Redo" disabled={!redo} onClick={redo}><Redo2 /></button>
    <button className="tg-scan" onClick={onScan} aria-label="Scan"><ScanLine /><span>Scan</span></button>
    <button className="tg-share" onClick={onShare} aria-label="Share"><Share2 size={17} /><span>Share</span></button>
  </header>;
}

export function BallPicks({ game, balls, pick, onPick, style, onNumbers }: {
  game: Game; balls: PlacedBall[]; pick: Pick | null; onPick: (p: Pick | null) => void;
  style: BallStyleId; onNumbers: () => void;
}) {
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => { active.current?.scrollIntoView({block: 'nearest', inline: 'nearest'}); }, [pick, game]);
  return <div className="tg-tools" aria-label="Choose a ball">
    <div className="tg-options no-scrollbar">
      {palette(game).map(p => {
        const ball = p === 'solid' ? '3' : p === 'stripe' ? '10' : p;
        const label = pickLabel(p);
        const isGroup = p === 'stripe' || p === 'solid';
        return <button key={p} aria-pressed={pick === p} aria-label={'Place ' + label} ref={pick === p ? active : undefined}
          disabled={!freeBall(p, balls)} onClick={() => { onPick(p === pick ? null : p); tapFeedback(); }}>
          <svg width="29" height="29" viewBox="-16 -16 32 32" aria-hidden>
            <Ball ballType={ball} groupOnly={isGroup} ballStyle={style} radius={15} />
          </svg>
          {(game === '8-ball' || game === 'snooker') && <span>{label}</span>}
        </button>;
      })}
    </div>
    <button aria-label="Numbers and racks" data-popover="rack" onClick={onNumbers}><Grid2X2 /><span>Rack</span></button>
  </div>;
}

type ToolProps = {
  mode: ToolMode;
  onTool: (tool: ToolMode, color?: string, style?: StrokeStyle) => void;
  color: string;
};

export function InkPicks({ mode, onTool, color, onMore }: ToolProps & { onMore: () => void }) {
  const choices = ['object-line', 'cue-path', 'freehand', 'eraser'];
  if (!choices.includes(mode)) choices[2] = mode;
  return <div className="tg-tools"><div className="tg-options">
    {choices.map(id => {
      const item = TOOLS.find(t => t.id === id)!;
      return <button key={id} aria-pressed={mode === id} title={item.label}
        onClick={() => onTool(item.id, item.defaultColor, item.defaultStyle)}>
        <item.icon color={mode === id && id !== 'eraser' ? color : undefined} /><span>{item.short}</span>
      </button>;
    })}
  </div><button onClick={onMore} aria-label="All drawing tools"><SlidersHorizontal /><span>More</span></button></div>;
}

export function InkSettings({ mode, onTool, color, onColor, stroke, onStroke, arrow, toggleArrow,
  snap, toggleSnap, curve, onCurve, onClear, pointer, onClose }: ToolProps & {
  pointer?: WheelPress; onClose: () => void;
  onColor: (c: string) => void; stroke: StrokeStyle; onStroke: (s: StrokeStyle) => void;
  arrow: boolean; toggleArrow: () => void; snap: boolean; toggleSnap: () => void;
  curve: CurveBendPreset; onCurve: (v: CurveBendPreset) => void; onClear?: () => void;
}) {
  const accents = ['#ffc855','#55beff','#8d9aff','#ff9765','#69dca6','#ff6577','#f8efda','#bd96fd','#ff92bd'];
  return <ThumbWheel title="Drawing tools" pointer={pointer} onClose={onClose}
    items={TOOLS.map((t,i) => ({
      label:t.short, color:accents[i], icon:<t.icon />, active: t.id === mode,
      select: () => onTool(t.id, t.defaultColor, t.defaultStyle),
    }))}>
    <div className="tg-ink-panel">
    <div className="flex justify-between px-1 py-2">
      {COLORS.map(c => <button key={c.hex} aria-label={c.label} aria-pressed={color === c.hex}
        className="tg-swatch" style={{backgroundColor:c.hex}} onClick={() => onColor(c.hex)} />)}
    </div>
    {mode === 'curve' && <div className="tg-switch">{CURVE_BEND_PRESETS.map(b =>
      <button key={b.id} aria-pressed={curve === b.id} onClick={() => onCurve(b.id)}>{b.label}</button>)}</div>}
    <div className="tg-switch">{(['solid','dashed','dotted'] as const).map(s =>
      <button key={s} aria-pressed={stroke === s} aria-label={s} onClick={() => onStroke(s)}>
        <svg width="62" height="14" className="mx-auto" aria-hidden>
          <path d="M3 7H59" stroke={color} strokeWidth="3" strokeLinecap="round"
            strokeDasharray={s === 'dashed' ? '8 7' : s === 'dotted' ? '0.1 7' : undefined} />
        </svg>
      </button>)}</div>
    <div className="tg-switch">
      <button aria-pressed={arrow} onClick={toggleArrow}>Arrowhead</button>
      <button aria-pressed={snap} onClick={toggleSnap}>Snap</button>
      <button disabled={!onClear} onClick={onClear}>Clear ink</button>
    </div>
  </div>
  </ThumbWheel>;
}

export function Dock({ mode, onBalls, onDraw, onMenu, onInk, onShoot, onSetup }: {
  mode: ToolMode; onBalls: () => void; onDraw: () => void; onMenu: OpenWheel; onInk: OpenWheel;
  onShoot: () => void; onSetup: () => void;
}) {
  const orb = (color: string, icon: ReactNode) =>
    <i className="tg-orb" style={{'--accent':color} as CSSProperties}>{icon}</i>;
  return <nav className="tg-dock" aria-label="Shot tools">
    <button aria-current={mode === 'move' || undefined} onClick={onBalls}>
      {orb('#ffbf36', <CircleDot />)}Balls
    </button>
    <WheelButton current={mode !== 'move' && mode !== 'shoot'} onTap={onDraw} onSweep={onInk}>
      {orb('#54b5ff', <PencilLine />)}Draw
    </WheelButton>
    <WheelButton onTap={() => onMenu()} onSweep={onMenu}>
      <i className="tg-menu-ball" aria-hidden><i /><i /><i /></i>Menu
    </WheelButton>
    <button aria-current={mode === 'shoot' || undefined} onClick={onShoot}>
      {orb('#ff755e', <CueIcon />)}Shoot
    </button>
    <button onClick={onSetup}>
      {orb('#b68afc', <Crosshair />)}Set up
    </button>
  </nav>;
}
