import { useEffect, useRef, useState } from 'react';
import { Copy, Film, Image, Link2, Save } from 'lucide-react';
import { Action, Sheet } from './Workbench';
import { DIAGRAM_OFFSET, diagramPng, downloadFile } from '@/lib/export-png';
import { feltToTablePx } from '@/lib/table-spec';
import type { Annotation } from '@/types/tangent';

function drawnPaths(annotations: Annotation[]) {
  return annotations.flatMap(a => {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const xy = (p: { u: number; v: number }) => {
      const { x, y } = feltToTablePx(p);
      return x + ' ' + y;
    };
    if (a.type === 'curve') path.setAttribute('d', 'M' + xy(a.start) + ' Q' + xy(a.control) + ' ' + xy(a.end));
    else if ((a.type === 'line' || a.type === 'freehand') && a.points.length > 1)
      path.setAttribute('d', 'M' + a.points.map(xy).join(' L'));
    else return [];
    return [{ path, color: a.color, length: path.getTotalLength() }];
  });
}

// Trace the player's strokes in drawing order, including cushion turns and curves.
async function recordPaths(base: HTMLCanvasElement, annotations: Annotation[], signal: AbortSignal) {
  const paths = drawnPaths(annotations);
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = Math.round(640 * base.height / base.width) * 2;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(canvas.width / base.width, canvas.height / base.height);
  const stream = canvas.captureStream(30);
  try {
    const mimeType = ['video/mp4', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks: Blob[] = [];
    const result = new Promise<File>((resolve, reject) => {
      recorder.ondataavailable = e => chunks.push(e.data);
      recorder.onerror = reject;
      recorder.onstop = () => {
        const type = recorder.mimeType.split(';')[0];
        resolve(new File(chunks, 'tangent-shot.' + type.split('/')[1], {type}));
      };
    });
    recorder.start();
    const start = performance.now();
    const step = Math.min(1400, 12000 / paths.length);
    let id = 0;
    const stop = () => {
      cancelAnimationFrame(id);
      if (recorder.state !== 'inactive') recorder.stop();
    };
    signal.addEventListener('abort', stop, {once:true});
    const tick = (now: number) => {
      const t = (now - start - 350) / step;
      ctx.drawImage(base, 0, 0);
      const current = paths[Math.floor(t)];
      if (current) {
        ctx.save();
        ctx.translate(DIAGRAM_OFFSET.padX, DIAGRAM_OFFSET.padTop);
        const distance = (t % 1) * current.length;
        ctx.shadowColor = '#0009';
        ctx.shadowBlur = 9;
        for (let i = 16; i >= 0; i--) {
          const pt = current.path.getPointAtLength(Math.max(0, distance - i * 7));
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, i ? 11 - i / 2 : 15, 0, 2 * Math.PI);
          ctx.globalAlpha = 1 - i / 17;
          ctx.fillStyle = i ? current.color : '#fff';
          ctx.fill();
        }
        ctx.restore();
      }
      if (t * step > paths.length * step + 650) stop();
      else id = requestAnimationFrame(tick);
    };
    tick(start);
    try { return await result; }
    finally { stop(); signal.removeEventListener('abort', stop); }
  } finally {
    stream.getTracks().forEach(t => t.stop());
  }
}

export default function ShareShot({title, link, makeDiagram, annotations, onSave, onClose}: {
  title: string; link: string; makeDiagram: () => Promise<HTMLCanvasElement>;
  annotations: Annotation[]; onSave: () => void; onClose: () => void;
}) {
  const [image, setImage] = useState<File>();
  const [clip, setClip] = useState<File>();
  const [recording, setRecording] = useState(false);
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState('');
  const [showLink, setShowLink] = useState(false);
  const base = useRef<HTMLCanvasElement>();
  const controller = useRef<AbortController>();
  useEffect(() => {
    const cancel = new AbortController();
    controller.current = cancel;
    makeDiagram().then(async canvas => {
      if (cancel.signal.aborted) return;
      base.current = canvas;
      setImage(await diagramPng(canvas, title));
    }).catch(() => setMessage('Image unavailable. You can still share a link.'));
    return () => cancel.abort();
  }, [makeDiagram, title]);
  useEffect(() => {
    const file = clip ?? image;
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [clip, image]);
  const canSend = (file: File) => !!navigator.canShare?.({ files: [file] });
  const send = async (file?: File) => {
    try {
      if (file && !canSend(file)) return downloadFile(file);
      await navigator.share(file ? { title, files:[file] } : { title, url:link });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        if (file) downloadFile(file);
        else setShowLink(true);
      }
    }
  };
  const animate = async () => {
    if (clip) return send(clip);
    if (!base.current || !controller.current) return;
    setRecording(true);
    try { setClip(await recordPaths(base.current, annotations, controller.current.signal)); }
    catch { setMessage('Video recording is unavailable here. Try the image or link.'); }
    finally { setRecording(false); }
  };
  return <Sheet title="Share shot" onClose={onClose}>
    {preview && <div className="mb-3 rounded-xl overflow-hidden">
      {clip ? <video src={preview} autoPlay playsInline muted loop controls /> : <img src={preview} alt="Shot diagram" />}
    </div>}
    <div className="grid gap-1.5">
      <Action icon={<Image />} disabled={!image} onClick={() => send(image)}>
        {image && !canSend(image) ? 'Download image' : 'Share image'}<small>Current shot with your markings</small>
      </Action>
      {typeof navigator.share === 'function' && <Action icon={<Link2 />} onClick={() => send()}>Send interactive link<small>Open and edit every shot in Tangent</small></Action>}
      <Action icon={<Copy />} onClick={async () => {
        try { await navigator.clipboard.writeText(link); setMessage('Interactive link copied'); }
        catch { setShowLink(true); }
      }}>Copy interactive link</Action>
      {showLink && <input className="bg-black p-2 rounded" aria-label="Interactive link" value={link} readOnly onFocus={e => e.target.select()} />}
      {typeof MediaRecorder !== 'undefined' && annotations.some(a => ['line','curve','freehand'].includes(a.type)) &&
        <Action icon={<Film />} disabled={!image || recording} onClick={animate}>
          {recording ? 'Tracing your paths…' : clip ? (canSend(clip) ? 'Share video' : 'Download video') : 'Animate drawn paths'}
        </Action>}
      <Action icon={<Save />} onClick={onSave}>Save to my shots</Action>
    </div>
    {message && <p role="status">{message}</p>}
  </Sheet>;
}
