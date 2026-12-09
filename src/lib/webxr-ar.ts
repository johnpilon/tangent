import type { Annotation, PlacedBall, TableSizeId } from '@/types/tangent';
import { BALL_META, getBallLabel } from './table-spec';
import {
  computeWebXrTableFrame,
  projectWorldPointWithMat4,
  tableToWebXrWorld,
  type Vec3,
  type WebXrRailAnchorMode,
  type WebXrTableFrame,
} from './ar-pose';

// Minimal structural WebXR types so TypeScript checks cleanly without external @types/webxr
interface XrRigidTransformLike {
  position: { x: number; y: number; z: number };
  matrix: Float32Array;
  inverse: { matrix: Float32Array };
}

interface XrViewLike {
  projectionMatrix: Float32Array;
  transform: XrRigidTransformLike;
}

interface XrHitTestResultLike {
  getPose(baseSpace: unknown): { transform: XrRigidTransformLike } | null;
}

interface XrFrameLike {
  getViewerPose(space: unknown): { views: XrViewLike[] } | null;
  getHitTestResults(source: unknown): XrHitTestResultLike[];
}

interface XrSessionLike {
  updateRenderState(state: { baseLayer: unknown }): void;
  requestReferenceSpace(type: string): Promise<unknown>;
  requestHitTestSource?(options: { space: unknown }): Promise<unknown>;
  requestAnimationFrame(cb: (time: number, frame: XrFrameLike) => void): number;
  end(): Promise<void>;
  addEventListener(event: string, listener: () => void): void;
  removeEventListener(event: string, listener: () => void): void;
}

interface NavigatorWithXr extends Navigator {
  xr?: {
    isSessionSupported(mode: string): Promise<boolean>;
    requestSession(mode: string, options?: Record<string, unknown>): Promise<XrSessionLike>;
  };
}

/** Multiply two column-major 4x4 WebGL/WebXR matrices: out = a * b */
export function multiplyMat4ColMajor(
  a: Float32Array | readonly number[],
  b: Float32Array | readonly number[]
): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

/** Probe whether the current browser supports native WebXR `immersive-ar` (Android Chrome / ARCore) */
export async function checkWebXrArSupport(): Promise<boolean> {
  if (typeof navigator === 'undefined') return false;
  const xr = (navigator as NavigatorWithXr).xr;
  if (!xr || typeof xr.isSessionSupported !== 'function') return false;
  try {
    return await xr.isSessionSupported('immersive-ar');
  } catch {
    return false;
  }
}

export type WebXrPhase = 'idle' | 'anchor-1' | 'anchor-2' | 'locked';

export interface WebXrSessionState {
  phase: WebXrPhase;
  hasReticleHit: boolean;
  anchor1: Vec3 | null;
  anchor2: Vec3 | null;
  tableFrame: WebXrTableFrame | null;
  error: string | null;
}

export interface WebXrStartOptions {
  overlayRoot: HTMLElement;
  overlayCanvas: HTMLCanvasElement;
  tableSizeId: TableSizeId;
  railMode: WebXrRailAnchorMode;
  flipSide: boolean;
  getTargets: () => readonly PlacedBall[];
  getAnnotations: () => readonly Annotation[];
  getShowGuides: () => boolean;
  getSpottedIds: () => ReadonlySet<string>;
  onStateChange: (state: WebXrSessionState) => void;
  onSessionEnd: () => void;
}

export interface WebXrSessionHandle {
  placeAnchorAtReticle: () => boolean;
  resetAnchors: () => void;
  updateConfig: (cfg: {
    tableSizeId: TableSizeId;
    railMode: WebXrRailAnchorMode;
    flipSide: boolean;
  }) => void;
  stop: () => Promise<void>;
}

/**
 * Launch an Android Chrome WebXR `immersive-ar` 6-DoF session with 2-corner rail anchoring!
 * Renders true 3D table-locked rings, floating ball badges, and aiming guides at 60fps
 * as the user walks freely around or right up to any corner of the physical pool table.
 */
export async function startWebXrArSession(
  opts: WebXrStartOptions
): Promise<WebXrSessionHandle> {
  const nav = navigator as NavigatorWithXr;
  if (!nav.xr) {
    throw new Error('WebXR is not available in this browser.');
  }

  const glCanvas = document.createElement('canvas');
  const gl = glCanvas.getContext('webgl', {
    xrCompatible: true,
    alpha: true,
    antialias: false,
  }) as (WebGLRenderingContext & { makeXRCompatible?: () => Promise<void> }) | null;

  if (!gl) {
    throw new Error('WebGL context could not be initialized for WebXR.');
  }
  if (typeof gl.makeXRCompatible === 'function') {
    await gl.makeXRCompatible();
  }

  const session = await nav.xr.requestSession('immersive-ar', {
    requiredFeatures: ['hit-test', 'local-floor'],
    optionalFeatures: ['dom-overlay'],
    domOverlay: { root: opts.overlayRoot },
  });

  // XRWebGLLayer exists globally in WebXR-capable browsers
  const XRWebGLLayerCtor = (window as unknown as { XRWebGLLayer: new (s: unknown, g: unknown) => unknown })
    .XRWebGLLayer;
  session.updateRenderState({
    baseLayer: new XRWebGLLayerCtor(session, gl),
  });

  const localSpace = await session.requestReferenceSpace('local-floor');
  const viewerSpace = await session.requestReferenceSpace('viewer');
  const hitTestSource = session.requestHitTestSource
    ? await session.requestHitTestSource({ space: viewerSpace })
    : null;

  let tableSizeId = opts.tableSizeId;
  let railMode = opts.railMode;
  let flipSide = opts.flipSide;

  let phase: WebXrPhase = 'anchor-1';
  let latestReticle: Vec3 | null = null;
  let anchor1: Vec3 | null = null;
  let anchor2: Vec3 | null = null;
  let tableFrame: WebXrTableFrame | null = null;
  let ended = false;

  const emitState = (error: string | null = null) => {
    opts.onStateChange({
      phase,
      hasReticleHit: latestReticle !== null,
      anchor1,
      anchor2,
      tableFrame,
      error,
    });
  };

  const recomputeFrame = () => {
    if (anchor1 && anchor2) {
      tableFrame = computeWebXrTableFrame(anchor1, anchor2, railMode, tableSizeId, flipSide);
      phase = tableFrame ? 'locked' : 'anchor-2';
    } else if (anchor1) {
      tableFrame = null;
      phase = 'anchor-2';
    } else {
      tableFrame = null;
      phase = 'anchor-1';
    }
    emitState();
  };

  const handleEnd = () => {
    if (ended) return;
    ended = true;
    opts.onSessionEnd();
  };
  session.addEventListener('end', handleEnd);

  const onXrFrame = (time: number, frame: XrFrameLike) => {
    if (ended) return;
    session.requestAnimationFrame(onXrFrame);

    // Keep transparent WebGL layer clear so ARCore camera passthrough shows cleanly
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const viewerPose = frame.getViewerPose(localSpace);
    if (!viewerPose || viewerPose.views.length === 0) return;

    const view = viewerPose.views[0];
    const viewProj = multiplyMat4ColMajor(view.projectionMatrix, view.transform.inverse.matrix);

    const canvas = opts.overlayCanvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = canvas.clientWidth || window.innerWidth;
    const cssH = canvas.clientHeight || window.innerHeight;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    // Query live hit-test reticle while anchoring
    if (hitTestSource && phase !== 'locked') {
      const hits = frame.getHitTestResults(hitTestSource);
      const prevHasHit = latestReticle !== null;
      if (hits.length > 0) {
        const hitPose = hits[0].getPose(localSpace);
        if (hitPose) {
          latestReticle = {
            x: hitPose.transform.position.x,
            y: hitPose.transform.position.y,
            z: hitPose.transform.position.z,
          };
        }
      } else {
        latestReticle = null;
      }
      if ((latestReticle !== null) !== prevHasHit) {
        emitState();
      }
    }

    // Draw live hit-test reticle on physical table surface
    if (latestReticle && phase !== 'locked') {
      const ringPts: Array<{ x: number; y: number }> = [];
      const rM = 0.042;
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        const p = projectWorldPointWithMat4(
          {
            x: latestReticle.x + Math.cos(a) * rM,
            y: latestReticle.y,
            z: latestReticle.z + Math.sin(a) * rM,
          },
          viewProj,
          cssW,
          cssH
        );
        if (p.visible) ringPts.push({ x: p.x, y: p.y });
      }
      if (ringPts.length > 3) {
        ctx.beginPath();
        ctx.moveTo(ringPts[0].x, ringPts[0].y);
        for (let i = 1; i < ringPts.length; i++) ctx.lineTo(ringPts[i].x, ringPts[i].y);
        ctx.closePath();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      const center = projectWorldPointWithMat4(latestReticle, viewProj, cssW, cssH);
      if (center.visible) {
        ctx.beginPath();
        ctx.arc(center.x, center.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#38bdf8';
        ctx.fill();
      }
    }

    // Draw first corner anchor & live rail tape line to reticle
    if (anchor1 && phase === 'anchor-2') {
      const p1 = projectWorldPointWithMat4(anchor1, viewProj, cssW, cssH);
      if (p1.visible) {
        ctx.beginPath();
        ctx.arc(p1.x, p1.y, 8, 0, Math.PI * 2);
        ctx.fillStyle = '#10b981';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      if (latestReticle && p1.visible) {
        const p2 = projectWorldPointWithMat4(latestReticle, viewProj, cssW, cssH);
        if (p2.visible) {
          ctx.save();
          ctx.setLineDash([7, 5]);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 2.5;
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Draw full 3D world-locked pool table overlay once anchored!
    if (tableFrame && phase === 'locked') {
      const corners = [
        tableToWebXrWorld(tableFrame, 0, 0, 0),
        tableToWebXrWorld(tableFrame, 1, 0, 0),
        tableToWebXrWorld(tableFrame, 1, 1, 0),
        tableToWebXrWorld(tableFrame, 0, 1, 0),
      ].map((wPt) => projectWorldPointWithMat4(wPt, viewProj, cssW, cssH));

      // Subtle glowing inner cushion border
      if (corners.every((c) => c.visible)) {
        ctx.beginPath();
        ctx.moveTo(corners[0].x, corners[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x, corners[i].y);
        ctx.closePath();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Optional 3D AR shot guides projected onto felt
      if (opts.getShowGuides()) {
        const anns = opts.getAnnotations();
        ctx.save();
        for (const ann of anns) {
          if (ann.type === 'line' && ann.points.length >= 2) {
            ctx.beginPath();
            ann.points.forEach((pt, idx) => {
              const sp = projectWorldPointWithMat4(
                tableToWebXrWorld(tableFrame!, pt.u, pt.v, 0.004),
                viewProj,
                cssW,
                cssH
              );
              if (idx === 0) ctx.moveTo(sp.x, sp.y);
              else ctx.lineTo(sp.x, sp.y);
            });
            ctx.setLineDash(ann.strokeStyle === 'solid' ? [] : [8, 6]);
            ctx.strokeStyle = ann.color;
            ctx.lineWidth = 3;
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Render 3D target rings + ball badges at Z = 0 and Z = +R!
      const pulse = 0.5 + 0.5 * Math.sin(time * 0.006);
      const targets = opts.getTargets();
      const spotted = opts.getSpottedIds();

      for (const ball of targets) {
        const isSpotted = spotted.has(ball.id);
        const meta = BALL_META[ball.ballType];
        const ringR = tableFrame.ballRadiusM * (isSpotted ? 1.24 : 1.12 + pulse * 0.08);
        const du = ringR / tableFrame.bedWidthM;
        const dv = ringR / tableFrame.bedHeightM;

        const ringPts: Array<{ x: number; y: number }> = [];
        for (let i = 0; i < 28; i++) {
          const a = (i / 28) * Math.PI * 2;
          const wPt = tableToWebXrWorld(
            tableFrame,
            ball.u + Math.cos(a) * du,
            ball.v + Math.sin(a) * dv,
            0.002
          );
          const sp = projectWorldPointWithMat4(wPt, viewProj, cssW, cssH);
          if (sp.visible) ringPts.push({ x: sp.x, y: sp.y });
        }

        if (ringPts.length > 3) {
          ctx.beginPath();
          ctx.moveTo(ringPts[0].x, ringPts[0].y);
          for (let i = 1; i < ringPts.length; i++) ctx.lineTo(ringPts[i].x, ringPts[i].y);
          ctx.closePath();
          ctx.fillStyle = isSpotted ? 'rgba(16, 185, 129, 0.22)' : 'rgba(56, 189, 248, 0.14)';
          ctx.fill();
          ctx.strokeStyle = isSpotted ? '#10b981' : '#38bdf8';
          ctx.lineWidth = isSpotted ? 3.5 : 2.6;
          ctx.stroke();
        }

        const spherePt = projectWorldPointWithMat4(
          tableToWebXrWorld(tableFrame, ball.u, ball.v, tableFrame.ballRadiusM),
          viewProj,
          cssW,
          cssH
        );
        const topPin = projectWorldPointWithMat4(
          tableToWebXrWorld(tableFrame, ball.u, ball.v, tableFrame.ballRadiusM * 2.6),
          viewProj,
          cssW,
          cssH
        );

        if (spherePt.visible && topPin.visible) {
          ctx.beginPath();
          ctx.moveTo(spherePt.x, spherePt.y);
          ctx.lineTo(topPin.x, topPin.y);
          ctx.strokeStyle = isSpotted ? 'rgba(52,211,153,0.75)' : 'rgba(125,211,252,0.75)';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(topPin.x, topPin.y, 13, 0, Math.PI * 2);
          ctx.fillStyle = isSpotted ? '#059669' : meta.isCue ? '#f8fafc' : meta.color;
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.stroke();

          ctx.fillStyle = isSpotted ? '#ffffff' : meta.isCue || ball.ballType === '1' || ball.ballType === '9' ? '#111111' : '#ffffff';
          ctx.font = '700 11px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(isSpotted ? '✓' : getBallLabel(ball.ballType), topPin.x, topPin.y + 0.5);
        }
      }
    }
  };

  emitState();
  session.requestAnimationFrame(onXrFrame);

  return {
    placeAnchorAtReticle: () => {
      if (!latestReticle) return false;
      if (!anchor1) {
        anchor1 = { ...latestReticle };
        recomputeFrame();
        return true;
      }
      if (!anchor2) {
        anchor2 = { ...latestReticle };
        recomputeFrame();
        return true;
      }
      return false;
    },
    resetAnchors: () => {
      anchor1 = null;
      anchor2 = null;
      tableFrame = null;
      phase = 'anchor-1';
      emitState();
    },
    updateConfig: (cfg) => {
      tableSizeId = cfg.tableSizeId;
      railMode = cfg.railMode;
      flipSide = cfg.flipSide;
      recomputeFrame();
    },
    stop: async () => {
      if (ended) return;
      ended = true;
      session.removeEventListener('end', handleEnd);
      try {
        await session.end();
      } catch {
        // Ignore if session already closed by browser back button
      }
      opts.onSessionEnd();
    },
  };
}
