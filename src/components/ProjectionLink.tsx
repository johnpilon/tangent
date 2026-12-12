import { useEffect, useRef, useState } from 'react';
import { Projector } from 'lucide-react';
import { decodeShareHash, type SharePayload } from '@/lib/storage';
import ProjectionView, { type Projection } from './Projector';

const query = new URLSearchParams(location.search);
export const display = query.get('display');
const remote = query.get('remote');

export function Receiver() {
  const [layout, setLayout] = useState<Projection>({ size:'8ft', balls:[], annotations:[] });
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const stream = new EventSource('./layout/' + encodeURIComponent(display!));
    stream.onopen = () => setOffline(false);
    stream.onerror = () => setOffline(true);
    stream.onmessage = e => setLayout(JSON.parse(e.data));
    return () => stream.close();
  }, []);
  return <>
    <ProjectionView layout={layout} onClose={() => location.replace('./')} />
    {offline && <div className="fixed inset-x-0 top-3 z-[110] text-center">Reconnecting to the projector…</div>}
  </>;
}

// The phone controller and the installed app have separate local storage.
export function ImportShotLink({ onLoad }: { onLoad: (shot: SharePayload) => void }) {
  const [invalid, setInvalid] = useState(false);
  if (!remote) return null;
  return <form className="mb-3" onSubmit={e => {
    e.preventDefault();
    const text = String(new FormData(e.currentTarget).get('link')).trim();
    const shot = decodeShareHash(text.slice(text.indexOf('#d=')));
    if (shot) onLoad(shot);
    else setInvalid(true);
  }}>
    <label htmlFor="shot-url" className="text-sm font-semibold">Load a shot from Tangent</label>
    <div className="flex gap-2 mt-2">
      <input id="shot-url" className="min-w-0 flex-1 bg-black rounded-xl p-2" name="link"
        onChange={() => setInvalid(false)} required placeholder="Paste interactive link" />
      <button className="rounded-xl px-4 bg-amber-100 text-black">Load</button>
    </div>
    {invalid && <p role="alert">Copy the interactive link from Share in Tangent.</p>}
  </form>;
}

export function RemoteControl({layout}: {layout: Projection}) {
  const [live, setLive] = useState(false);
  const [offline, setOffline] = useState(false);
  const next = useRef<Projection | null>(null);
  const sent = useRef(false);
  useEffect(() => {
    if (!remote || (!live && !sent.current)) return;
    sent.current = live;
    next.current = live ? layout : {size:'8ft', balls:[], annotations:[], dark:true};
  }, [layout, live]);
  useEffect(() => {
    if (!remote) return;
    // At most one request in flight. Intermediate positions can be dropped during a drag.
    let sending = false;
    const flush = async () => {
      if (sending || !next.current) return;
      sending = true;
      try {
        const body = JSON.stringify(next.current);
        next.current = null;
        const response = await fetch('./layout/' + encodeURIComponent(remote), {
          method:'POST', headers:{'Content-Type':'application/json'}, body,
        });
        setOffline(!response.ok);
      } catch { setOffline(true); }
      finally { sending = false; }
    };
    const timer = setInterval(flush, 60);
    return () => clearInterval(timer);
  }, []);
  if (!remote) return null;
  return <button className="fixed right-2 top-[calc(56px+env(safe-area-inset-top))] z-30 bg-zinc-950/95 rounded-xl px-3 py-2.5 text-xs font-semibold flex gap-2 items-center"
    aria-pressed={live} onClick={() => { setOffline(false); setLive(v => !v); }}>
    <Projector size={16} />{offline ? (live ? 'Disconnected · Stop' : 'Retry') : live ? 'Black out' : 'Go live'}
  </button>;
}
