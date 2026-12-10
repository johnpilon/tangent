import type { Annotation, ClothColorId, FeltPoint, PlacedBall, TableSizeId } from '@/types/tangent';
import { BALL_META, getBallLabel } from './table-spec';
import {
  computeWebXrTableFrameAuto,
  computeWebXrTableFrameFrom4WorldCorners,
  projectWorldPointWithMat4,
  tableToWebXrWorld,
  unprojectWebXrPixelToPlane,
  webXrWorldToTable,
  type Vec3,
  type WebXrTableFrame,
} from './ar-pose';
import {
  snapshotTableFromCameraPixels,
  verifyWebXrBallsInFrame,
  type ArFrameVerificationResult,
  type ArToleranceId,
  type BallSpotTrackMemory,
  type ClothColorProfile,
} from './ar-spotter';
import { detectTableCornersAuto, type QuadCorners } from './table-scanner';
import { playArLockChime } from './pool-audio';

// Minimal structural WebXR types so TypeScript checks cleanly without external @types/webxr
interface XrRigidTransformLike {
  position: { x: number; y: number; z: number };
  matrix: Float32Array;
  inverse: { matrix: Float32Array };
}

interface XrCameraLike {
  width: number;
  height: number;
}

interface XrViewLike {
  projectionMatrix: Float32Array;
  transform: XrRigidTransformLike;
  camera?: XrCameraLike | null;
}

interface XrHitTestResultLike {
  getPose(baseSpace: unknown): { transform: XrRigidTransformLike } | null;
}

interface XrFrameLike {
  getViewerPose(space: unknown): { views: XrViewLike[] } | null;
  getHitTestResults(source: unknown): XrHitTestResultLike[];
}

interface XrWebGlBindingLike {
  getCameraImage(camera: XrCameraLike): WebGLTexture | null;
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

export type WebXrPhase = 'idle' | 'scanning' | 'anchor-2' | 'locked';

export interface WebXrSessionState {
  phase: WebXrPhase;
  hasReticleHit: boolean;
  hasCameraAccess: boolean;
  autoLockCandidate: boolean;
  anchor1: Vec3 | null;
  anchor2: Vec3 | null;
  tableFrame: WebXrTableFrame | null;
  verification: ArFrameVerificationResult | null;
  error: string | null;
}

export interface WebXrSnapshotResult {
  balls: PlacedBall[];
  warpedPhotoUrl: string;
  detectedClothColor: ClothColorId;
}

export interface WebXrStartOptions {
  overlayRoot: HTMLElement;
  overlayCanvas: HTMLCanvasElement;
  tableSizeId: TableSizeId;
  toleranceId: ArToleranceId;
  getTargets: () => readonly PlacedBall[];
  getAnnotations: () => readonly Annotation[];
  getShowGuides: () => boolean;
  getManualSpottedIds: () => ReadonlySet<string>;
  onStateChange: (state: WebXrSessionState) => void;
  onSessionEnd: () => void;
}

export interface WebXrSessionHandle {
  /** Pin corner 1 or corner 2 at reticle (or confirm auto-detected table candidate!) */
  pinCornerOrLock: () => boolean;
  /** Flip table perpendicular side if 2-corner anchor guessed opposite direction */
  flipTableSide: () => void;
  /** Reset table lock back to automatic scanning */
  resetAnchors: () => void;
  /** Update live settings */
  updateConfig: (cfg: { tableSizeId: TableSizeId; toleranceId: ArToleranceId }) => void;
  /** Convert a screen tap (clientX, clientY) on the real table into normalized felt (u, v) */
  screenTapToFelt: (clientX: number, clientY: number) => FeltPoint | null;
  /** Snapshot all physical balls currently visible on the real table into Tangent virtual coords */
  captureTableSnapshot: () => WebXrSnapshotResult | null;
  stop: () => Promise<void>;
}

// ---------- Lightweight WebGL Camera Blit Helper (100% GPU-safe opaque texture -> CPU pixels!) ----------

interface CameraBlitHelper {
  readPixelsFromCamera: (
    cameraTexture: WebGLTexture,
    camW: number,
    camH: number,
    maxDim?: number
  ) => { pixels: Uint8ClampedArray; width: number; height: number } | null;
  dispose: () => void;
}

function createCameraBlitHelper(gl: WebGLRenderingContext): CameraBlitHelper | null {
  const vsSrc = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      // Flip V so gl.readPixels row 0 corresponds to TOP of screen (matching Canvas 2D Y-down!)
      vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;
  const fsSrc = `
    precision mediump float;
    uniform sampler2D uCam;
    varying vec2 vUv;
    void main() {
      gl_FragColor = texture2D(uCam, vUv);
    }
  `;

  const compile = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      gl.deleteShader(s);
      return null;
    }
    return s;
  };

  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;

  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }

  const posLoc = gl.getAttribLocation(prog, 'aPos');
  const texLoc = gl.getUniformLocation(prog, 'uCam');
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW
  );

  const fbo = gl.createFramebuffer();
  const targetTex = gl.createTexture();
  let allocW = 0;
  let allocH = 0;
  let rawBuf: Uint8Array | null = null;

  return {
    readPixelsFromCamera: (cameraTexture, camW, camH, maxDim = 420) => {
      if (camW <= 0 || camH <= 0) return null;
      const scale = Math.min(1, maxDim / Math.max(camW, camH));
      const dstW = Math.max(64, Math.round(camW * scale));
      const dstH = Math.max(64, Math.round(camH * scale));

      const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      const prevViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;

      if (dstW !== allocW || dstH !== allocH || !rawBuf) {
        allocW = dstW;
        allocH = dstH;
        rawBuf = new Uint8Array(dstW * dstH * 4);
        gl.bindTexture(gl.TEXTURE_2D, targetTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          dstW,
          dstH,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          null
        );
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_2D,
          targetTex,
          0
        );
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      }

      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
        return null;
      }

      gl.viewport(0, 0, dstW, dstH);
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, cameraTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(texLoc, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.readPixels(0, 0, dstW, dstH, gl.RGBA, gl.UNSIGNED_BYTE, rawBuf);

      // Unbind camera texture cleanly per WebXR raw camera-access rules!
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
      if (prevViewport && prevViewport.length === 4) {
        gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
      }

      return {
        pixels: new Uint8ClampedArray(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength),
        width: dstW,
        height: dstH,
      };
    },
    dispose: () => {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(targetTex);
      gl.deleteBuffer(vbo);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    },
  };
}

/**
 * Launch an Android Chrome WebXR `immersive-ar` 6-DoF session with:
 * 1. Automatic 4-corner felt-to-ARCore-plane auto-lock (zero taps when full table is visible!)
 * 2. Zero-toggle 2-corner fallback (auto-detects Short vs Long rail & table size!)
 * 3. Live `camera-access` GPU-downscaled pixel verification (rings turn GREEN automatically!)
 * 4. 1-tap physical table snapshot -> Tangent virtual diagram + tap-to-place virtual balls!
 */
export async function startWebXrArSession(
  opts: WebXrStartOptions
): Promise<WebXrSessionHandle> {
  const nav = navigator as NavigatorWithXr;
  if (!nav.xr) {
    throw new Error('WebXR is not available in this browser.');
  }

  const glCanvas = document.createElement('canvas');
  const gl = (glCanvas.getContext('webgl2', {
    xrCompatible: true,
    alpha: true,
    antialias: false,
  }) ||
    glCanvas.getContext('webgl', {
      xrCompatible: true,
      alpha: true,
      antialias: false,
    })) as (WebGLRenderingContext & { makeXRCompatible?: () => Promise<void> }) | null;

  if (!gl) {
    throw new Error('WebGL context could not be initialized for WebXR.');
  }
  if (typeof gl.makeXRCompatible === 'function') {
    await gl.makeXRCompatible();
  }

  const session = await nav.xr.requestSession('immersive-ar', {
    requiredFeatures: ['hit-test', 'local-floor'],
    optionalFeatures: ['dom-overlay', 'camera-access'],
    domOverlay: { root: opts.overlayRoot },
  });

  const XRWebGLLayerCtor = (
    window as unknown as { XRWebGLLayer: new (s: unknown, g: unknown) => unknown }
  ).XRWebGLLayer;
  session.updateRenderState({
    baseLayer: new XRWebGLLayerCtor(session, gl),
  });

  // Initialize XRWebGLBinding for raw camera-access if supported by this Chrome build
  let glBinding: XrWebGlBindingLike | null = null;
  const XRWebGLBindingCtor = (
    window as unknown as {
      XRWebGLBinding?: new (s: unknown, g: unknown) => XrWebGlBindingLike;
    }
  ).XRWebGLBinding;
  if (XRWebGLBindingCtor) {
    try {
      glBinding = new XRWebGLBindingCtor(session, gl);
    } catch {
      glBinding = null;
    }
  }
  const cameraBlit = glBinding ? createCameraBlitHelper(gl) : null;

  const localSpace = await session.requestReferenceSpace('local-floor');
  const viewerSpace = await session.requestReferenceSpace('viewer');
  const hitTestSource = session.requestHitTestSource
    ? await session.requestHitTestSource({ space: viewerSpace })
    : null;

  let tableSizeId = opts.tableSizeId;
  let toleranceId = opts.toleranceId;
  let flipSideOverride: boolean | undefined = undefined;

  let phase: WebXrPhase = 'scanning';
  let hasCameraAccess = false;
  let latestReticle: Vec3 | null = null;
  let anchor1: Vec3 | null = null;
  let anchor2: Vec3 | null = null;
  let autoCandidateFrame: WebXrTableFrame | null = null;
  let autoAgreeStreak = 0;
  let tableFrame: WebXrTableFrame | null = null;
  let latestVerification: ArFrameVerificationResult | null = null;
  let lockedClothProfile: ClothColorProfile | null = null;
  const trackMemory = new Map<string, BallSpotTrackMemory>();

  // Latest camera frame & matrices cached for instant 1-tap Snapshot & tap-to-place!
  let lastCamPixels: Uint8ClampedArray | null = null;
  let lastCamW = 0;
  let lastCamH = 0;
  let lastViewMat: Float32Array | null = null;
  let lastProjMat: Float32Array | null = null;
  let lastViewProjMat: Float32Array | null = null;
  let lastCameraPosWorld: Vec3 | null = null;
  let lastCvTime = 0;
  let ended = false;

  const emitState = (error: string | null = null) => {
    opts.onStateChange({
      phase,
      hasReticleHit: latestReticle !== null,
      hasCameraAccess,
      autoLockCandidate: autoCandidateFrame !== null,
      anchor1,
      anchor2,
      tableFrame,
      verification: latestVerification,
      error,
    });
  };

  const lockFrame = (nextFrame: WebXrTableFrame) => {
    tableFrame = nextFrame;
    autoCandidateFrame = null;
    autoAgreeStreak = 0;
    phase = 'locked';
    trackMemory.clear();
    latestVerification = null;
    playArLockChime();
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(25);
      } catch {
        // ignore
      }
    }
    emitState();
  };

  const recomputeTwoCornerFrame = () => {
    if (anchor1 && anchor2) {
      const built = computeWebXrTableFrameAuto(anchor1, anchor2, tableSizeId, {
        flipSide: flipSideOverride,
        interiorHintWorld: lastCameraPosWorld,
        autoMatchTableSize: true,
      });
      if (built) {
        lockFrame(built);
      } else {
        phase = 'anchor-2';
        emitState();
      }
    }
  };

  const handleEnd = () => {
    if (ended) return;
    ended = true;
    cameraBlit?.dispose();
    opts.onSessionEnd();
  };
  session.addEventListener('end', handleEnd);

  const onXrFrame = (time: number, frame: XrFrameLike) => {
    if (ended) return;
    session.requestAnimationFrame(onXrFrame);

    // Keep transparent WebGL layer clear so native ARCore camera passthrough shows crisply
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const viewerPose = frame.getViewerPose(localSpace);
    if (!viewerPose || viewerPose.views.length === 0) return;

    const view = viewerPose.views[0];
    const viewMat = view.transform.matrix;
    const projMat = view.projectionMatrix;
    const viewProj = multiplyMat4ColMajor(projMat, view.transform.inverse.matrix);
    lastViewMat = viewMat;
    lastProjMat = projMat;
    lastViewProjMat = viewProj;
    lastCameraPosWorld = { x: viewMat[12], y: viewMat[13], z: viewMat[14] };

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

    // 1. Live hit-test reticle while mapping table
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

    // 2. Throttled GPU -> CPU raw camera readback (~7 Hz) for Auto-Table Lock & Live GREEN-Ring CV!
    if (glBinding && cameraBlit && view.camera && time - lastCvTime >= 140) {
      lastCvTime = time;
      try {
        const camTex = glBinding.getCameraImage(view.camera);
        if (camTex) {
          const read = cameraBlit.readPixelsFromCamera(
            camTex,
            view.camera.width,
            view.camera.height,
            400
          );
          if (read) {
            if (!hasCameraAccess) {
              hasCameraAccess = true;
              emitState();
            }
            lastCamPixels = read.pixels;
            lastCamW = read.width;
            lastCamH = read.height;

            // 2a. Automatic 4-corner table lock while scanning!
            if (phase === 'scanning' && latestReticle) {
              const det = detectTableCornersAuto(read.pixels, read.width, read.height);
              if (det.autoDetected && det.confidence >= 0.62) {
                const w0 = unprojectWebXrPixelToPlane(
                  det.corners[0].x,
                  det.corners[0].y,
                  read.width,
                  read.height,
                  viewMat,
                  projMat,
                  latestReticle.y
                );
                const w1 = unprojectWebXrPixelToPlane(
                  det.corners[1].x,
                  det.corners[1].y,
                  read.width,
                  read.height,
                  viewMat,
                  projMat,
                  latestReticle.y
                );
                const w2 = unprojectWebXrPixelToPlane(
                  det.corners[2].x,
                  det.corners[2].y,
                  read.width,
                  read.height,
                  viewMat,
                  projMat,
                  latestReticle.y
                );
                const w3 = unprojectWebXrPixelToPlane(
                  det.corners[3].x,
                  det.corners[3].y,
                  read.width,
                  read.height,
                  viewMat,
                  projMat,
                  latestReticle.y
                );
                if (w0 && w1 && w2 && w3) {
                  const candidate = computeWebXrTableFrameFrom4WorldCorners(
                    [w0, w1, w2, w3],
                    tableSizeId
                  );
                  if (candidate && candidate.scaleMatchPct >= 70) {
                    if (
                      autoCandidateFrame &&
                      Math.hypot(
                        candidate.origin.x - autoCandidateFrame.origin.x,
                        candidate.origin.z - autoCandidateFrame.origin.z
                      ) < 0.25
                    ) {
                      autoAgreeStreak++;
                    } else {
                      autoAgreeStreak = 1;
                    }
                    autoCandidateFrame = candidate;
                    emitState();

                    // Auto-lock effortlessly once 3 consecutive frames agree (~0.45s)!
                    if (autoAgreeStreak >= 3) {
                      lockFrame(candidate);
                    }
                  }
                }
              } else if (autoCandidateFrame) {
                autoAgreeStreak = Math.max(0, autoAgreeStreak - 1);
                if (autoAgreeStreak === 0) {
                  autoCandidateFrame = null;
                  emitState();
                }
              }
            }

            // 2b. Live Automatic GREEN-Ring Ball Verification once table is locked!
            if (phase === 'locked' && tableFrame) {
              const targets = opts.getTargets();
              if (targets.length > 0) {
                const verif = verifyWebXrBallsInFrame(
                  read.pixels,
                  read.width,
                  read.height,
                  tableFrame,
                  viewMat,
                  projMat,
                  viewProj,
                  targets,
                  {
                    toleranceId,
                    previousMemory: trackMemory,
                    requiredLockFrames: 2,
                    fallbackCloth: lockedClothProfile,
                  }
                );
                lockedClothProfile = verif.cloth;

                let chime = false;
                for (const b of verif.balls) {
                  trackMemory.set(b.ballId, b.nextMemory);
                  if (b.justLocked) chime = true;
                }
                if (chime) {
                  playArLockChime();
                  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
                    try {
                      navigator.vibrate(25);
                    } catch {
                      // ignore
                    }
                  }
                }
                latestVerification = verif;
                emitState();
              }
            }
          }
        }
      } catch {
        // Gracefully ignore camera-access errors on devices without raw camera binding
      }
    }

    // 3. Draw Auto-Candidate Preview Outline while scanning (before lock!)
    const pulse = 0.5 + 0.5 * Math.sin(time * 0.006);
    if (phase === 'scanning' && autoCandidateFrame) {
      const cPts = [
        tableToWebXrWorld(autoCandidateFrame, 0, 0, 0),
        tableToWebXrWorld(autoCandidateFrame, 1, 0, 0),
        tableToWebXrWorld(autoCandidateFrame, 1, 1, 0),
        tableToWebXrWorld(autoCandidateFrame, 0, 1, 0),
      ].map((pt) => projectWorldPointWithMat4(pt, viewProj, cssW, cssH));
      if (cPts.every((p) => p.visible)) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cPts[0].x, cPts[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(cPts[i].x, cPts[i].y);
        ctx.closePath();
        ctx.fillStyle = `rgba(16, 185, 129, ${0.08 + pulse * 0.08})`;
        ctx.fill();
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 4. Draw live hit-test reticle while anchoring
    if (latestReticle && phase !== 'locked') {
      const ringPts: Array<{ x: number; y: number }> = [];
      const rM = 0.04;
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
        ctx.lineWidth = 2.8;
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

    // Draw Corner 1 + tape line during 2-corner fallback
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

    // 5. Render Locked 6-DoF 3D Pool Table + Automatic GREEN/AMBER Target Rings + Shot Guides!
    if (tableFrame && phase === 'locked') {
      const corners = [
        tableToWebXrWorld(tableFrame, 0, 0, 0),
        tableToWebXrWorld(tableFrame, 1, 0, 0),
        tableToWebXrWorld(tableFrame, 1, 1, 0),
        tableToWebXrWorld(tableFrame, 0, 1, 0),
      ].map((wPt) => projectWorldPointWithMat4(wPt, viewProj, cssW, cssH));

      // Subtle glowing rail perimeter lines (draw each visible edge even when zoomed in!)
      ctx.save();
      ctx.strokeStyle = latestVerification?.allLocked
        ? 'rgba(16, 185, 129, 0.72)'
        : 'rgba(56, 189, 248, 0.5)';
      ctx.lineWidth = 2;
      for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % 4];
        if (a.visible && b.visible) {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
      ctx.restore();

      // Optional 3D AR shot guides projected flat on the cloth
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
          } else if (ann.type === 'zone') {
            const avgR = (ann.rx * tableFrame.bedWidthM + ann.ry * tableFrame.bedHeightM) * 0.5;
            const du = avgR / tableFrame.bedWidthM;
            const dv = avgR / tableFrame.bedHeightM;
            const zPts: Array<{ x: number; y: number }> = [];
            for (let k = 0; k < 24; k++) {
              const ang = (k / 24) * Math.PI * 2;
              const sp = projectWorldPointWithMat4(
                tableToWebXrWorld(
                  tableFrame,
                  ann.center.u + Math.cos(ang) * du,
                  ann.center.v + Math.sin(ang) * dv,
                  0.003
                ),
                viewProj,
                cssW,
                cssH
              );
              if (sp.visible) zPts.push({ x: sp.x, y: sp.y });
            }
            if (zPts.length > 3) {
              ctx.beginPath();
              ctx.moveTo(zPts[0].x, zPts[0].y);
              for (let k = 1; k < zPts.length; k++) ctx.lineTo(zPts[k].x, zPts[k].y);
              ctx.closePath();
              ctx.fillStyle =
                ann.variant === 'danger' ? 'rgba(244,63,94,0.18)' : 'rgba(16,185,129,0.18)';
              ctx.fill();
              ctx.setLineDash([6, 4]);
              ctx.strokeStyle = ann.variant === 'danger' ? '#fb7185' : '#34d399';
              ctx.lineWidth = 2;
              ctx.stroke();
              ctx.setLineDash([]);
            }
          }
        }
        ctx.restore();
      }

      // Render 3D target rings with live GREEN/AMBER/CYAN status!
      const targets = opts.getTargets();
      const manualSpotted = opts.getManualSpottedIds();
      const verifById = new Map(
        (latestVerification?.balls ?? []).map((b) => [b.ballId, b])
      );

      for (const ball of targets) {
        const cv = verifById.get(ball.id);
        const isLocked = manualSpotted.has(ball.id) || cv?.status === 'locked';
        const isClose = !isLocked && cv?.status === 'close';
        const isOccluded = !isLocked && cv?.status === 'occluded';
        const isWrong = !isLocked && cv?.status === 'wrong-ball';
        const meta = BALL_META[ball.ballType];

        const color = isLocked
          ? '#10b981'
          : isWrong
          ? '#f43f5e'
          : isClose
          ? '#f59e0b'
          : isOccluded
          ? '#60a5fa'
          : '#38bdf8';

        const ringR = tableFrame.ballRadiusM * (isLocked ? 1.24 : 1.12 + pulse * 0.07);
        const du = ringR / tableFrame.bedWidthM;
        const dv = ringR / tableFrame.bedHeightM;

        // 5a. Flat cloth placement ring at Z = 0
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
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(ringPts[0].x, ringPts[0].y);
          for (let i = 1; i < ringPts.length; i++) ctx.lineTo(ringPts[i].x, ringPts[i].y);
          ctx.closePath();
          ctx.fillStyle = isLocked
            ? 'rgba(16, 185, 129, 0.28)'
            : isWrong
            ? `rgba(244, 63, 94, ${0.16 + pulse * 0.14})`
            : isClose
            ? 'rgba(245, 158, 11, 0.18)'
            : 'rgba(56, 189, 248, 0.14)';
          ctx.fill();
          if (!isLocked && !isClose && !isWrong) ctx.setLineDash([6, 4]);
          ctx.strokeStyle = color;
          ctx.lineWidth = isLocked ? 4 : 2.8;
          ctx.stroke();
          ctx.restore();
        }

        // 5b. 3D Sphere halo at Z = +R (wraps right around the physical ball when leaned over!)
        const spherePt = projectWorldPointWithMat4(
          tableToWebXrWorld(tableFrame, ball.u, ball.v, tableFrame.ballRadiusM),
          viewProj,
          cssW,
          cssH
        );
        const edgePt = projectWorldPointWithMat4(
          tableToWebXrWorld(
            tableFrame,
            ball.u + tableFrame.ballRadiusM / tableFrame.bedWidthM,
            ball.v,
            tableFrame.ballRadiusM
          ),
          viewProj,
          cssW,
          cssH
        );
        const screenR = Math.max(10, Math.min(72, Math.hypot(edgePt.x - spherePt.x, edgePt.y - spherePt.y) || 14));

        if (spherePt.visible) {
          ctx.save();
          if (isLocked) {
            ctx.beginPath();
            ctx.arc(spherePt.x, spherePt.y, screenR * 1.35, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(52, 211, 153, 0.5)';
            ctx.lineWidth = 4.5;
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(spherePt.x, spherePt.y, screenR * 1.15, 0, Math.PI * 2);
            ctx.strokeStyle = '#10b981';
            ctx.lineWidth = 3.2;
            ctx.stroke();
          } else if (isClose && cv?.detectedPx && lastCamW > 0 && lastCamH > 0) {
            // Directional nudge arrow in screen space
            const detX = (cv.detectedPx.x / lastCamW) * cssW;
            const detY = (cv.detectedPx.y / lastCamH) * cssH;
            const dx = spherePt.x - detX;
            const dy = spherePt.y - detY;
            if (Math.hypot(dx, dy) > 8) {
              ctx.beginPath();
              ctx.moveTo(detX, detY);
              ctx.lineTo(spherePt.x, spherePt.y);
              ctx.strokeStyle = '#fbbf24';
              ctx.lineWidth = 3.2;
              ctx.stroke();
            }
          }

          // Compact floating ball badge (Cue / 1 / 8 + ✓ or nudge)
          const label = meta.isCue ? 'Cue' : getBallLabel(ball.ballType);
          const badgeText = isLocked
            ? `${label} ✓`
            : isWrong && cv?.colorWarning
            ? `✕ ${cv.colorWarning}`
            : isClose && cv?.nudgeText
            ? cv.nudgeText.startsWith(`${getBallLabel(ball.ballType)} `)
              ? cv.nudgeText
              : `${label} ${cv.nudgeText}`
            : label;
          const badgeY = spherePt.y - screenR * 1.35 - 12;

          ctx.font = '700 11px system-ui, -apple-system, sans-serif';
          const tw = ctx.measureText(badgeText).width;
          const pw = Math.max(28, tw + 16);
          const ph = 22;

          ctx.beginPath();
          ctx.roundRect(spherePt.x - pw * 0.5, badgeY - ph * 0.5, pw, ph, 11);
          ctx.fillStyle = isLocked
            ? 'rgba(5, 150, 105, 0.95)'
            : isWrong
            ? 'rgba(190, 18, 60, 0.95)'
            : isClose
            ? 'rgba(180, 83, 9, 0.94)'
            : 'rgba(15, 23, 42, 0.88)';
          ctx.fill();
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.6;
          ctx.stroke();

          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(badgeText, spherePt.x, badgeY + 0.5);
          ctx.restore();
        }
      }
    }
  };

  emitState();
  session.requestAnimationFrame(onXrFrame);

  return {
    pinCornerOrLock: () => {
      // If auto-detector already found the full table, 1 tap locks immediately!
      if (phase === 'scanning' && autoCandidateFrame) {
        lockFrame(autoCandidateFrame);
        return true;
      }
      if (!latestReticle) return false;
      if (!anchor1) {
        anchor1 = { ...latestReticle };
        phase = 'anchor-2';
        emitState();
        return true;
      }
      if (!anchor2) {
        anchor2 = { ...latestReticle };
        recomputeTwoCornerFrame();
        return true;
      }
      return false;
    },
    flipTableSide: () => {
      if (anchor1 && anchor2) {
        flipSideOverride = !(flipSideOverride ?? false);
        recomputeTwoCornerFrame();
      } else if (tableFrame) {
        // Flip vAxis around uAxis if auto-locked
        const flipped: WebXrTableFrame = {
          ...tableFrame,
          vAxis: {
            x: -tableFrame.vAxis.x,
            y: 0,
            z: -tableFrame.vAxis.z,
          },
        };
        lockFrame(flipped);
      }
    },
    resetAnchors: () => {
      anchor1 = null;
      anchor2 = null;
      flipSideOverride = undefined;
      autoCandidateFrame = null;
      autoAgreeStreak = 0;
      tableFrame = null;
      latestVerification = null;
      trackMemory.clear();
      phase = 'scanning';
      emitState();
    },
    updateConfig: (cfg) => {
      tableSizeId = cfg.tableSizeId;
      toleranceId = cfg.toleranceId;
    },
    screenTapToFelt: (clientX, clientY) => {
      if (!tableFrame || !lastViewMat || !lastProjMat) return null;
      const rect = opts.overlayCanvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const worldPt = unprojectWebXrPixelToPlane(
        clientX - rect.left,
        clientY - rect.top,
        rect.width,
        rect.height,
        lastViewMat,
        lastProjMat,
        tableFrame.origin.y
      );
      if (!worldPt) return null;
      const felt = webXrWorldToTable(tableFrame, worldPt);
      if (felt.u < -0.05 || felt.u > 1.05 || felt.v < -0.05 || felt.v > 1.05) return null;
      return {
        u: Math.max(0.03, Math.min(0.97, felt.u)),
        v: Math.max(0.05, Math.min(0.95, felt.v)),
      };
    },
    captureTableSnapshot: () => {
      if (!tableFrame || !lastCamPixels || !lastViewProjMat || lastCamW <= 0 || lastCamH <= 0) {
        return null;
      }
      const corners = [
        tableToWebXrWorld(tableFrame, 0, 0, 0),
        tableToWebXrWorld(tableFrame, 1, 0, 0),
        tableToWebXrWorld(tableFrame, 1, 1, 0),
        tableToWebXrWorld(tableFrame, 0, 1, 0),
      ].map((pt) => projectWorldPointWithMat4(pt, lastViewProjMat!, lastCamW, lastCamH));

      const quad: QuadCorners = [
        { x: corners[0].x, y: corners[0].y },
        { x: corners[1].x, y: corners[1].y },
        { x: corners[2].x, y: corners[2].y },
        { x: corners[3].x, y: corners[3].y },
      ];
      return snapshotTableFromCameraPixels(
        lastCamPixels,
        lastCamW,
        lastCamH,
        quad,
        tableFrame.tableSizeId
      );
    },
    stop: async () => {
      if (ended) return;
      ended = true;
      session.removeEventListener('end', handleEnd);
      cameraBlit?.dispose();
      try {
        await session.end();
      } catch {
        // ignore if already closed
      }
      opts.onSessionEnd();
    },
  };
}
