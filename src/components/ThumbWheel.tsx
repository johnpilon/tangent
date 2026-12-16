import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { tapFeedback } from '@/lib/game';
import { useBackDismiss } from '@/lib/back-stack';

export type WheelItem = {
  label: string;
  icon: ReactNode;
  color: string;
  active?: boolean;
  select: () => void;
};

export type WheelPress = { pointerId: number; x: number; y: number };
export type OpenWheel = (pointer?: WheelPress) => void;

// Keep a quick tap distinct from holding the button or sweeping upwards.
export function WheelButton({ onTap, onSweep, children, current }: {
  onTap: () => void; onSweep: OpenWheel; children: ReactNode; current?: boolean;
}) {
  const press = useRef<WheelPress & { timer: number; opened: boolean }>();
  function cancel() {
    clearTimeout(press.current?.timer);
    press.current = undefined;
  }
  useLayoutEffect(() => cancel, []);
  function open() {
    if (!press.current || press.current.opened) return;
    press.current.opened = true;
    clearTimeout(press.current.timer);
    const { pointerId, x, y } = press.current;
    onSweep({pointerId, x, y});
  }
  return <button className="tg-wheel-trigger" aria-current={current || undefined}
    aria-haspopup="dialog" onContextMenu={e => e.preventDefault()}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      press.current = { pointerId:e.pointerId, x:e.clientX, y:e.clientY,
        timer:window.setTimeout(open, 240), opened:false };
    }}
    onPointerMove={e => { if (e.isPrimary && press.current && e.clientY < press.current.y - 9) open(); }}
    onPointerCancel={cancel}
    onPointerUp={() => clearTimeout(press.current?.timer)}
    onClick={e => {
      if (!press.current?.opened || e.detail === 0) onTap();
      cancel();
    }}>{children}</button>;
}

export default function ThumbWheel({ title, items, onClose, pointer, children }: {
  title: string; items: WheelItem[]; onClose: () => void; pointer?: WheelPress; children?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [hot, setHot] = useState(-1);
  useBackDismiss(true, onClose);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const anchor = () => {
      const dock = document.querySelector('.tg-dock')?.getBoundingClientRect();
      if (dock) dialog.style.setProperty('--anchor', (dock.left + dock.width / 2) + 'px');
    };
    anchor();
    window.addEventListener('resize', anchor);
    dialog.showModal();
    return () => { dialog.close(); window.removeEventListener('resize', anchor); };
  }, []);
  useLayoutEffect(() => {
    if (pointer == null) return;
    const targets = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('.tg-spoke'));
    let highlighted = -1;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer.pointerId) return;
      const moved = Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y);
      let index = -1;
      let distance = moved < 18 ? 0 : 43;
      targets.forEach((button,i) => {
        // The hit areas stay put while the artwork springs into place.
        const box = button.getBoundingClientRect();
        const d = Math.hypot(e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2);
        if (d < distance) { index = i; distance = d; }
      });
      if (index !== highlighted) {
        highlighted = index;
        setHot(index);
        if (index >= 0) tapFeedback();
      }
    };
    const finish = (e: PointerEvent) => {
      if (e.pointerId !== pointer.pointerId) return;
      cleanup();
      if (e.type === 'pointerup') {
        move(e);
        if (highlighted >= 0) targets[highlighted].click();
        // Android can re-target this finger's trailing click to the newly
        // revealed tool or sheet. A new press always starts a fresh gesture.
        const clear = () => {
          window.removeEventListener('click', suppress, true);
          window.removeEventListener('pointerdown', clear, true);
        };
        const suppress = (click: MouseEvent) => {
          if (click.detail && Math.hypot(click.clientX - e.clientX, click.clientY - e.clientY) < 12) {
            click.preventDefault();
            click.stopImmediatePropagation();
          }
          clear();
        };
        window.addEventListener('click', suppress, true);
        window.addEventListener('pointerdown', clear, true);
        window.setTimeout(clear, 400);
      }
      setHot(-1);
    };
    function cleanup() {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
    }
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    return cleanup;
  }, [pointer]);

  return <dialog ref={ref} className="tg-wheel" aria-label={title}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    {children}
    <div className="tg-fan">
      <div className="tg-wheel-title">{hot >= 0 ? items[hot].label : title}</div>
      <div className="tg-track" aria-hidden />
      {items.map(({label, color, icon, active, select}, i) => {
        const outerCount = Math.min(6, items.length);
        const innerCount = Math.max(0, items.length - outerCount);
        const angle =
          i < outerCount
            ? (i - (outerCount - 1) / 2) * 34 * (Math.PI / 180)
            : (i - outerCount - (innerCount - 1) / 2) * (innerCount >= 4 ? 50 : 79) * (Math.PI / 180);
        const r = i < outerCount ? 40 : innerCount >= 4 ? 21.5 : 20;
        const x = Math.sin(angle)*r, y = Math.cos(angle)*r;
        return <button className="tg-spoke" key={label} aria-pressed={active}
          data-hot={hot === i} onClick={select} style={{
            '--accent':color, '--x':x+'cqw', '--y':y+'cqw', '--i': i,
          } as CSSProperties}>
          <span><i className="tg-orb">{icon}</i>{label}</span>
        </button>;
      })}
      <button className="tg-hub" aria-label="Close" onClick={onClose}><X /></button>
    </div>
  </dialog>;
}
