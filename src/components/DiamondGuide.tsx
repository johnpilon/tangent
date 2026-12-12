import { useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { PlacedBall } from '@/types/tangent';
import { getBallLabel } from '@/lib/table-spec';
import { groupOf } from '@/lib/game';
import Ball from './Ball';

export default function DiamondGuide({ balls, locked, close }: {
  balls: PlacedBall[]; locked: Set<string>; close: () => void;
}) {
  const [id, setId] = useState(() => balls.find(b => !locked.has(b.id))?.id);
  const index = Math.max(0, balls.findIndex(b => b.id === id));
  const ball = balls[index];
  if (!ball) return null;
  const next = (d: number) => setId(balls[(index + d + balls.length) % balls.length].id);
  return <div className="fixed inset-0 z-50 bg-black/70 grid place-items-center p-3 pointer-events-auto"
    onPointerDown={e => e.stopPropagation()} onClick={e => { if (e.currentTarget === e.target) close(); }}>
    <div role="dialog" aria-label="Diamond guide" className="bg-zinc-950 p-3 rounded-2xl text-white w-full max-w-md max-h-full overflow-auto">
      <div className="flex items-center gap-2">
        <strong>Diamond guide</strong>
        <span className="ml-auto text-sm text-zinc-300">{index+1} / {balls.length}</span>
        <button className="tg-icon" aria-label="Close guide" onClick={close}><X /></button>
      </div>
      <svg className="w-full max-h-[60dvh]" viewBox="-16 -16 432 232">
        <rect width={400} height={200} rx={5} fill="#075342"/>
        {Array.from({length:7},(_,i) => <path key={i} stroke="#fff4" d={`M${50*(i+1)} -6v212`} />)}
        {[50,100,150].map(y => <path key={y} stroke="#fff4" d={`M-6 ${y}h412`} />)}
        <path d={`M${ball.u*400} 0v200 M0 ${ball.v*200}h400`} stroke="#ffe098" strokeDasharray="4 3" strokeWidth="2" />
        {balls.map(b => <g key={b.id} transform={`translate(${400*b.u},${200*b.v})`} onClick={() => setId(b.id)}
          opacity={ball.id === b.id ? 1 : .58}>
          <circle r={12} fill="transparent" stroke={locked.has(b.id) ? '#51ff95' : b === ball ? '#ffe098' : 'none'} strokeWidth={2} />
          <Ball ballType={b.ballType} groupOnly={b.groupOnly} radius={8} />
        </g>)}
      </svg>
      <div className="flex items-center justify-between text-sm">
        <button className="tg-icon" aria-label="Previous ball" onClick={() => next(-1)}><ChevronLeft /></button>
        <div className="text-center">
          <strong className="capitalize">{ball.groupOnly ? groupOf(ball.ballType) : getBallLabel(ball.ballType)}</strong>
          <div>{(Math.min(ball.u,1-ball.u)*8).toFixed(1)} from {ball.u < .5 ? 'left' : 'right'} · {(Math.min(ball.v,1-ball.v)*4).toFixed(1)} from {ball.v < .5 ? 'top' : 'bottom'}</div>
        </div>
        <button className="tg-icon" aria-label="Next ball" onClick={() => next(1)}><ChevronRight /></button>
      </div>
    </div>
  </div>;
}
