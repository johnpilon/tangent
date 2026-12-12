import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Maximize, RotateCcw, X } from 'lucide-react';
import { BACK_PRIORITY, useBackDismiss } from '@/lib/back-stack';
import { computeHomography, type QuadCorners } from '@/lib/table-scanner';
import { TABLE_ARTWORK, TABLE_SIZES, feltToTablePx, getBallLabel } from '@/lib/table-spec';
import type { Annotation, PlacedBall, TableSizeId } from '@/types/tangent';
import DiagramLayer, { DiagramMarkerDefs } from './DiagramLayer';

export type Projection = {
  balls: PlacedBall[];
  annotations: Annotation[];
  size: TableSizeId;
  dark?: boolean;
};

const corners: QuadCorners = [{x:.08,y:.13},{x:.92,y:.13},{x:.92,y:.87},{x:.08,y:.87}];
const bed = TABLE_ARTWORK.felt;
const source: QuadCorners = [
  {x:0,y:0}, {x:bed.width,y:0}, {x:bed.width,y:bed.height}, {x:0,y:bed.height},
];
const key = 'tangent:projector:v1';

function calibration(): QuadCorners | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    return saved?.length === 4 && saved.every((p: {x:number;y:number}) =>
      p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1) ? saved : null;
  } catch { return null; }
}

export default function Projector({ layout, onClose, onBack }: { layout: Projection; onClose: () => void; onBack?: () => void }) {
  const [saved, setSaved] = useState(calibration);
  const [points, setPoints] = useState(saved ?? corners);
  const [align, setAlign] = useState(!saved);
  const [controls, setControls] = useState(!saved);
  const [guides, setGuides] = useState(true);
  const [dark, setDark] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [screen, setScreen] = useState({width: window.innerWidth, height: window.innerHeight});
  useEffect(() => {
    const panel = root.current!;
    const observer = new ResizeObserver(() => setScreen({ width: panel.clientWidth, height: panel.clientHeight }));
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);
  useBackDismiss(true, onBack ?? onClose, BACK_PRIORITY.fullView);
  useBackDismiss(!align && !controls, () => setControls(true), BACK_PRIORITY.fullViewPanel);
  const cancel = () => { setPoints(saved ?? corners); setAlign(false); setControls(true); };
  useBackDismiss(align && !!saved, cancel, BACK_PRIORITY.fullViewPanel);

  // CSS matrix3d is column-major. Map the bed, excluding the artwork's wood rails.
  const target = points.map(p => ({x:p.x*screen.width, y:p.y*screen.height})) as QuadCorners;
  const portrait = screen.width < screen.height;
  const h = computeHomography(source, portrait ? [target[3],target[0],target[1],target[2]] : target);
  const transform = h && [h[0],h[3],0,h[6], h[1],h[4],0,h[7], 0,0,1,0, h[2],h[5],0,1];
  const table = TABLE_SIZES[layout.size];
  const r = table.ballDiameterM * bed.width / (2 * table.bedWidthM);
  return <div className="fixed inset-0 z-[100] bg-black text-white overflow-hidden select-none touch-none"
    ref={root} role="dialog" aria-label="Project table" onClick={() => !align && setControls(v => !v)}>
    {transform && (align || (!dark && !layout.dark)) && (
      <svg width={bed.width} height={bed.height} viewBox={[bed.left,bed.top,bed.width,bed.height].join(' ')}
        className="absolute top-0 left-0 max-w-none pointer-events-none origin-top-left overflow-visible"
        style={{transform:'matrix3d(' + transform.join(',') + ')'}}>
        <DiagramMarkerDefs />
        {align && <g fill="none" stroke="#6bf6bd" strokeWidth={4}>
          <rect {...{x:bed.left,y:bed.top,width:bed.width,height:bed.height}} />
          <path d={`M${bed.left} ${bed.top+bed.height/2}h${bed.width}M${bed.left+bed.width/2} ${bed.top}v${bed.height}`} strokeDasharray="10 14"/>
        </g>}
        {guides && <DiagramLayer annotations={layout.annotations} tableSizeId={layout.size} counterRotateDeg={portrait ? 90 : 0} />}
        {layout.balls.map(b => {
          const p = feltToTablePx(b);
          return <g key={b.id} transform={`translate(${p.x},${p.y}) rotate(${portrait ? 90 : 0})`} fill="white" textAnchor="middle">
            <circle r={r*1.26} stroke="#52ffc1" strokeWidth={5} fill="none"/>
            <circle r={3.5} />
            <text y={-r*1.6} fontSize="24" fontWeight="700">{b.groupOnly ? (+b.ballType > 8 ? 'Stripe' : 'Solid') : getBallLabel(b.ballType)}</text>
          </g>;
        })}
      </svg>
    )}
    {align && points.map((p,i) => <button key={i} aria-label={'Corner ' + (i+1)}
      className="absolute w-11 h-11 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-black/65 touch-none font-bold"
      style={{left:100*p.x+'%', top:100*p.y+'%'}}
      onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const next: QuadCorners = [...points];
        next[i] = {x:Math.min(.99, Math.max(.01,e.clientX/screen.width)),y:Math.min(.99, Math.max(.01,e.clientY/screen.height))};
        // Prevent an inverted or folded image.
        if (next.every((a,j) => {
          const b = next[(j+1)%4], c = next[(j+2)%4];
          return (b.x-a.x)*(c.y-b.y) - (b.y-a.y)*(c.x-b.x) > .01;
        })) setPoints(next);
      }}>{i+1}</button>)}
    {controls && <div onClick={e => e.stopPropagation()}
      className={'absolute w-fit max-w-[95vw] p-2 rounded-2xl text-center bg-zinc-900/95 left-1/2 -translate-x-1/2 ' +
        (align ? 'top-1/2 -translate-y-1/2' : 'bottom-[max(12px,env(safe-area-inset-bottom))]')}>
      {align && <p className="text-sm px-3 pb-2">Drag the four corners to the inside edges of the rails.</p>}
      <div className="flex items-center justify-center gap-1 flex-wrap text-sm font-semibold">
        {document.fullscreenEnabled && <button className="tg-icon" aria-label="Toggle full screen"
          onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen())?.catch(() => {})}><Maximize/></button>}
        {align ? <>
          <button className="tg-icon" aria-label="Reset corners" onClick={() => setPoints(corners)}><RotateCcw /></button>
          {saved && <button className="px-2 py-3" onClick={cancel}>Cancel</button>}
          <button className="bg-emerald-300 text-black rounded-xl px-4 py-3" onClick={() => {
            try { localStorage.setItem(key, JSON.stringify(points)); } catch { /* session only */ }
            setSaved(points); setAlign(false); setControls(false);
          }}>Project</button>
        </> : <>
          <button className="px-2 py-3" onClick={() => setAlign(true)}>Align</button>
          <button className="px-2 py-3" aria-pressed={guides} onClick={() => setGuides(v => !v)}>{guides ? 'Hide paths' : 'Paths'}</button>
          <button className="tg-icon" aria-label={dark ? 'Show layout' : 'Black out'} onClick={() => {setDark(v => !v); setControls(false);}}>
            {dark ? <Eye /> : <EyeOff />}
          </button>
          <button className="px-2 py-3" onClick={() => setControls(false)}>Hide tools</button>
        </>}
        <button className="tg-icon" aria-label="Exit projection" onClick={onClose}><X /></button>
      </div>
    </div>}
  </div>;
}
