import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Compass,
  CreditCard,
  Crosshair,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Hand,
  Lock,
  Move,
  Play,
  RefreshCw,
  RotateCcw,
  ScanEye,
  SlidersHorizontal,
  Sparkles,
  Unlock,
  X,
} from 'lucide-react';
import type { Annotation, ClothColorId, PlacedBall, TableSizeId } from '@/types/tangent';
import { BALL_META, getBallLabel, TABLE_SIZES } from '@/lib/table-spec';
import {
  detectTableCornersAuto,
  type ImagePoint,
  type QuadCorners,
} from '@/lib/table-scanner';
import {
  checkWalletCardScale,
  createOrbitTablePose,
  projectTable3D,
  projectTableCircle,
  smoothTrackingCorners,
  solveTablePoseFromCorners,
  unprojectPixelToHeight,
  type TableCameraPose,
  type WebXrRailAnchorMode,
} from '@/lib/ar-pose';
import {
  AR_TOLERANCES,
  createInitialSimPhysicalBalls,
  renderSimulatedArCameraFrame,
  verifyTargetBallsInFrame,
  type ArFrameVerificationResult,
  type ArToleranceId,
  type BallSpotTrackMemory,
  type SimPhysicalBall,
} from '@/lib/ar-spotter';
import {
  checkWebXrArSupport,
  startWebXrArSession,
  type WebXrSessionHandle,
  type WebXrSessionState,
} from '@/lib/webxr-ar';
import { playArLockChime } from '@/lib/pool-audio';

type ArMode = 'launcher' | 'camera' | 'sim' | 'webxr';

interface ArSpotterModalProps {
  open: boolean;
  balls: readonly PlacedBall[];
  annotations: readonly Annotation[];
  tableSizeId: TableSizeId;
  clothColorId: ClothColorId;
  activeDrillName?: string | null;
  onClose: () => void;
}

const FALLBACK_DEMO_BALLS: PlacedBall[] = [
  { id: 'ar-demo-cue', ballType: 'cue', u: 0.28, v: 0.56 },
  { id: 'ar-demo-1', ballType: '1', u: 0.56, v: 0.36 },
  { id: 'ar-demo-8', ballType: '8', u: 0.72, v: 0.64 },
];

const CORNER_LABELS = ['TL', 'TR', 'BR', 'BL'] as const;

export default function ArSpotterModal({
  open,
  balls,
  annotations,
  tableSizeId,
  clothColorId,
  activeDrillName,
  onClose,
}: ArSpotterModalProps) {
  const effectiveBalls = useMemo<readonly PlacedBall[]>(
    () => (balls.length > 0 ? balls : FALLBACK_DEMO_BALLS),
    [balls]
  );
  const usingDemoTargets = balls.length === 0;

  const [mode, setMode] = useState<ArMode>('launcher');
  const [webXrSupported, setWebXrSupported] = useState(false);
  const [toleranceId, setToleranceId] = useState<ArToleranceId>('league');
  const [showGuides, setShowGuides] = useState(true);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Vision camera tracking controls
  const [cornersLocked, setCornersLocked] = useState(false);
  const [adjustingCorners, setAdjustingCorners] = useState(false);
  const [activeCornerIdx, setActiveCornerIdx] = useState<number | null>(null);
  const [trackingStatus, setTrackingStatus] = useState<string>('Scanning table...');
  const [cameraTiltDeg, setCameraTiltDeg] = useState<number | null>(null);

  // Optional Wallet-Card Scale Sanity Check (ISO 85.6mm)
  const [cardCheckActive, setCardCheckActive] = useState(false);
  const [cardPts, setCardPts] = useState<ImagePoint[]>([]);
  const [cardResult, setCardResult] = useState<{
    measuredMm: number;
    expectedMm: number;
    accuracyPct: number;
  } | null>(null);

  // Live CV verification HUD summary
  const [verification, setVerification] = useState<ArFrameVerificationResult | null>(null);

  // Interactive 3D AR Simulator controls
  const [simAzimuthDeg, setSimAzimuthDeg] = useState(14);
  const [simElevationDeg, setSimElevationDeg] = useState(37);
  const [simBalls, setSimBalls] = useState<SimPhysicalBall[]>([]);
  const [draggingSimBallId, setDraggingSimBallId] = useState<string | null>(null);

  // WebXR Android Walk-Up 6-DoF state
  const [xrRailMode, setXrRailMode] = useState<WebXrRailAnchorMode>('short-rail');
  const [xrFlipSide, setXrFlipSide] = useState(false);
  const [xrState, setXrState] = useState<WebXrSessionState>({
    phase: 'idle',
    hasReticleHit: false,
    anchor1: null,
    anchor2: null,
    tableFrame: null,
    error: null,
  });
  const [xrSpottedIds, setXrSpottedIds] = useState<Set<string>>(() => new Set());

  // Refs for real-time 60fps loop (no React re-render overhead per frame)
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const xrOverlayRootRef = useRef<HTMLDivElement | null>(null);
  const xrOverlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const xrSessionRef = useRef<WebXrSessionHandle | null>(null);

  const cornersRef = useRef<QuadCorners | null>(null);
  const poseRef = useRef<TableCameraPose | null>(null);
  const memoryRef = useRef<Map<string, BallSpotTrackMemory>>(new Map());
  const verificationRef = useRef<ArFrameVerificationResult | null>(null);
  const simBallsRef = useRef<SimPhysicalBall[]>([]);
  const simAzRef = useRef(simAzimuthDeg);
  const simElRef = useRef(simElevationDeg);
  const cornersLockedRef = useRef(cornersLocked);
  const adjustingCornersRef = useRef(adjustingCorners);
  const showGuidesRef = useRef(showGuides);
  const toleranceRef = useRef(toleranceId);
  const cardPtsRef = useRef(cardPts);
  const xrSpottedRef = useRef(xrSpottedIds);

  simBallsRef.current = simBalls;
  simAzRef.current = simAzimuthDeg;
  simElRef.current = simElevationDeg;
  cornersLockedRef.current = cornersLocked;
  adjustingCornersRef.current = adjustingCorners;
  showGuidesRef.current = showGuides;
  toleranceRef.current = toleranceId;
  cardPtsRef.current = cardPts;
  xrSpottedRef.current = xrSpottedIds;

  // Probe Android Chrome WebXR support once when modal opens
  useEffect(() => {
    if (!open) return;
    let alive = true;
    checkWebXrArSupport().then((ok) => {
      if (alive) setWebXrSupported(ok);
    });
    return () => {
      alive = false;
    };
  }, [open]);

  // Stop active camera stream helper
  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  // Cleanup everything on modal close / unmount
  useEffect(() => {
    if (!open) {
      stopCameraStream();
      if (xrSessionRef.current) {
        xrSessionRef.current.stop();
        xrSessionRef.current = null;
      }
      setMode('launcher');
      setCameraError(null);
      setVerification(null);
      setAdjustingCorners(false);
      setCardCheckActive(false);
      setCardPts([]);
      setCardResult(null);
      memoryRef.current.clear();
      cornersRef.current = null;
      poseRef.current = null;
    }
  }, [open, stopCameraStream]);

  useEffect(() => {
    return () => {
      stopCameraStream();
      xrSessionRef.current?.stop();
    };
  }, [stopCameraStream]);

  // ---------- Launchers ----------

  const startLiveCameraMode = useCallback(async () => {
    setCameraError(null);
    memoryRef.current.clear();
    cornersRef.current = null;
    poseRef.current = null;
    setVerification(null);
    setCornersLocked(false);
    setAdjustingCorners(false);
    setCardCheckActive(false);
    setCardPts([]);
    setCardResult(null);
    setTrackingStatus('Opening rear camera...');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Camera API unavailable (needs HTTPS or localhost). Try the Interactive 3D AR Simulator below!'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;
      setMode('camera');
      setTrackingStatus('Looking for table rails...');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Camera permission denied';
      setCameraError(
        `Could not access camera (${msg}). You can still test everything in Interactive 3D AR Sim!`
      );
    }
  }, []);

  const startSimMode = useCallback(() => {
    stopCameraStream();
    setCameraError(null);
    memoryRef.current.clear();
    setVerification(null);
    setCardCheckActive(false);
    setCardPts([]);
    setCardResult(null);
    setSimAzimuthDeg(14);
    setSimElevationDeg(37);
    const initial = createInitialSimPhysicalBalls(effectiveBalls, tableSizeId);
    setSimBalls(initial);
    simBallsRef.current = initial;
    setTrackingStatus('3D Pose Locked (Live CV Sim)');
    setMode('sim');
  }, [effectiveBalls, stopCameraStream, tableSizeId]);

  const startWebXrMode = useCallback(async () => {
    stopCameraStream();
    setCameraError(null);
    setXrSpottedIds(new Set());
    setMode('webxr');

    // Wait a tick for the overlay root & canvas to mount in DOM
    await new Promise((r) => setTimeout(r, 40));
    const root = xrOverlayRootRef.current;
    const canvas = xrOverlayCanvasRef.current;
    if (!root || !canvas) {
      setCameraError('Could not prepare WebXR overlay container.');
      setMode('launcher');
      return;
    }

    try {
      const handle = await startWebXrArSession({
        overlayRoot: root,
        overlayCanvas: canvas,
        tableSizeId,
        railMode: xrRailMode,
        flipSide: xrFlipSide,
        getTargets: () => effectiveBalls,
        getAnnotations: () => annotations,
        getShowGuides: () => showGuidesRef.current,
        getSpottedIds: () => xrSpottedRef.current,
        onStateChange: (next) => setXrState(next),
        onSessionEnd: () => {
          xrSessionRef.current = null;
          setMode('launcher');
        },
      });
      xrSessionRef.current = handle;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'WebXR launch failed';
      setCameraError(`WebXR AR could not start (${msg}). Switching to Live Camera AR works on any phone!`);
      setMode('launcher');
    }
  }, [annotations, effectiveBalls, stopCameraStream, tableSizeId, xrFlipSide, xrRailMode]);

  // Sync WebXR anchor settings live
  useEffect(() => {
    if (mode === 'webxr' && xrSessionRef.current) {
      xrSessionRef.current.updateConfig({
        tableSizeId,
        railMode: xrRailMode,
        flipSide: xrFlipSide,
      });
    }
  }, [mode, tableSizeId, xrRailMode, xrFlipSide]);

  // Attach MediaStream to hidden <video> when entering camera mode
  useEffect(() => {
    if (mode !== 'camera') return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    video.srcObject = stream;
    video.play().catch(() => {});
  }, [mode]);

  // ---------- 3D AR Overlay Renderer (Shared by Live Camera & Interactive Sim!) ----------

  const drawArOverlay = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      pose: TableCameraPose,
      verif: ArFrameVerificationResult | null,
      corners: QuadCorners | null,
      timeMs: number
    ) => {
      const pulse = 0.5 + 0.5 * Math.sin(timeMs * 0.006);

      // 1. Subtle 3D table inner-cushion wireframe & diamond ticks
      const cPts = [
        projectTable3D(pose, 0, 0, 0),
        projectTable3D(pose, 1, 0, 0),
        projectTable3D(pose, 1, 1, 0),
        projectTable3D(pose, 0, 1, 0),
      ];
      if (cPts.every((p) => p.visible)) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cPts[0].x, cPts[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(cPts[i].x, cPts[i].y);
        ctx.closePath();
        ctx.strokeStyle = verif?.allLocked
          ? 'rgba(16, 185, 129, 0.72)'
          : 'rgba(56, 189, 248, 0.52)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Subtle head string guide
        const hs0 = projectTable3D(pose, 0.25, 0, 0);
        const hs1 = projectTable3D(pose, 0.25, 1, 0);
        if (hs0.visible && hs1.visible) {
          ctx.setLineDash([5, 6]);
          ctx.beginPath();
          ctx.moveTo(hs0.x, hs0.y);
          ctx.lineTo(hs1.x, hs1.y);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2. Optional 3D AR Shot Guides (arrows, ghost balls, target zones projected onto real table!)
      if (showGuidesRef.current && annotations.length > 0) {
        ctx.save();
        for (const ann of annotations) {
          if (ann.type === 'line' && ann.points.length >= 2) {
            ctx.beginPath();
            ann.points.forEach((pt, idx) => {
              const sp = projectTable3D(pose, pt.u, pt.v, 0.003);
              if (idx === 0) ctx.moveTo(sp.x, sp.y);
              else ctx.lineTo(sp.x, sp.y);
            });
            ctx.setLineDash(ann.strokeStyle === 'solid' ? [] : [8, 6]);
            ctx.strokeStyle = ann.color;
            ctx.lineWidth = 2.8;
            ctx.stroke();
            ctx.setLineDash([]);

            // Arrowhead on last segment
            if (ann.arrowEnd) {
              const a = projectTable3D(pose, ann.points[ann.points.length - 2].u, ann.points[ann.points.length - 2].v, 0.003);
              const b = projectTable3D(pose, ann.points[ann.points.length - 1].u, ann.points[ann.points.length - 1].v, 0.003);
              const ang = Math.atan2(b.y - a.y, b.x - a.x);
              const head = 10;
              ctx.beginPath();
              ctx.moveTo(b.x, b.y);
              ctx.lineTo(b.x - head * Math.cos(ang - 0.42), b.y - head * Math.sin(ang - 0.42));
              ctx.lineTo(b.x - head * Math.cos(ang + 0.42), b.y - head * Math.sin(ang + 0.42));
              ctx.closePath();
              ctx.fillStyle = ann.color;
              ctx.fill();
            }
          } else if (ann.type === 'zone') {
            const avgR = ((ann.rx * pose.bedWidthM + ann.ry * pose.bedHeightM) * 0.5);
            const poly = projectTableCircle(pose, ann.center.u, ann.center.v, avgR, 0.002, 28);
            if (poly.length > 3) {
              ctx.beginPath();
              ctx.moveTo(poly[0].x, poly[0].y);
              for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
              ctx.closePath();
              ctx.fillStyle =
                ann.variant === 'danger'
                  ? 'rgba(244, 63, 94, 0.2)'
                  : 'rgba(16, 185, 129, 0.2)';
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

      // 3. Per-ball 3D Target Rings (Z = 0 felt ellipse + Z = +R sphere reticle + live GREEN/AMBER status!)
      const items = verif?.balls ?? [];
      for (const item of items) {
        const { projection, status, ballType } = item;
        const meta = BALL_META[ballType];
        const sc = projection.sphereCenter;
        if (!sc.visible) continue;

        const rPx = Math.max(8, projection.radiusPx);

        const primaryColor =
          status === 'locked'
            ? '#10b981' // Glowing EMERALD GREEN lock!
            : status === 'close'
            ? '#f59e0b' // Amber nudge!
            : status === 'occluded'
            ? '#60a5fa' // Soft blue hand-in-view!
            : '#38bdf8'; // Cyan target waiting for ball

        const glowFill =
          status === 'locked'
            ? 'rgba(16, 185, 129, 0.24)'
            : status === 'close'
            ? 'rgba(245, 158, 11, 0.16)'
            : status === 'occluded'
            ? 'rgba(96, 165, 250, 0.14)'
            : `rgba(56, 189, 248, ${0.12 + pulse * 0.1})`;

        // 3a. True 3D perspective ring flat on the cloth (Z = 0)
        if (projection.feltRing.length > 3) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(projection.feltRing[0].x, projection.feltRing[0].y);
          for (let i = 1; i < projection.feltRing.length; i++) {
            ctx.lineTo(projection.feltRing[i].x, projection.feltRing[i].y);
          }
          ctx.closePath();
          ctx.fillStyle = glowFill;
          ctx.fill();
          if (status === 'missing' || status === 'occluded') {
            ctx.setLineDash([6, 4]);
          }
          ctx.strokeStyle = primaryColor;
          ctx.lineWidth = status === 'locked' ? 3.2 : 2.3;
          ctx.stroke();
          ctx.restore();
        }

        // 3b. Parallax-corrected 3D sphere ring at Z = +R (wraps around the physical ball!)
        ctx.save();
        if (status === 'locked') {
          // Outer celebratory halo + crisp emerald lock-on ring!
          ctx.beginPath();
          ctx.arc(sc.x, sc.y, rPx * 1.48, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
          ctx.lineWidth = 4;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(sc.x, sc.y, rPx * 1.24, 0, Math.PI * 2);
          ctx.strokeStyle = '#10b981';
          ctx.lineWidth = 3.2;
          ctx.stroke();
        } else if (status === 'close') {
          ctx.beginPath();
          ctx.arc(sc.x, sc.y, rPx * 1.22, 0, Math.PI * 2);
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 2.6;
          ctx.stroke();

          // Directional nudge arrow from physical ball -> target spot!
          if (item.detectedPx) {
            const dx = sc.x - item.detectedPx.x;
            const dy = sc.y - item.detectedPx.y;
            const dist = Math.hypot(dx, dy);
            if (dist > 6) {
              // Subtle dashed ring around detected physical ball
              ctx.beginPath();
              ctx.arc(item.detectedPx.x, item.detectedPx.y, rPx * 1.08, 0, Math.PI * 2);
              ctx.setLineDash([4, 3]);
              ctx.strokeStyle = 'rgba(251, 191, 36, 0.8)';
              ctx.lineWidth = 1.8;
              ctx.stroke();
              ctx.setLineDash([]);

              // Crisp arrow toward target
              const ux = dx / dist;
              const uy = dy / dist;
              const startX = item.detectedPx.x + ux * (rPx * 0.55);
              const startY = item.detectedPx.y + uy * (rPx * 0.55);
              const endX = sc.x - ux * (rPx * 0.4);
              const endY = sc.y - uy * (rPx * 0.4);

              ctx.beginPath();
              ctx.moveTo(startX, startY);
              ctx.lineTo(endX, endY);
              ctx.strokeStyle = '#fbbf24';
              ctx.lineWidth = 3;
              ctx.stroke();

              const ang = Math.atan2(dy, dx);
              const ah = 9;
              ctx.beginPath();
              ctx.moveTo(endX, endY);
              ctx.lineTo(endX - ah * Math.cos(ang - 0.48), endY - ah * Math.sin(ang - 0.48));
              ctx.lineTo(endX - ah * Math.cos(ang + 0.48), endY - ah * Math.sin(ang + 0.48));
              ctx.closePath();
              ctx.fillStyle = '#fbbf24';
              ctx.fill();
            }
          }
        } else {
          // Waiting for ball (pulsing ghost ring at Z = +R)
          ctx.beginPath();
          ctx.arc(sc.x, sc.y, rPx * (1.1 + pulse * 0.14), 0, Math.PI * 2);
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = primaryColor;
          ctx.lineWidth = 2.2;
          ctx.stroke();
          ctx.setLineDash([]);

          // Tiny crosshair in target center
          ctx.beginPath();
          ctx.moveTo(sc.x - 4, sc.y);
          ctx.lineTo(sc.x + 4, sc.y);
          ctx.moveTo(sc.x, sc.y - 4);
          ctx.lineTo(sc.x, sc.y + 4);
          ctx.strokeStyle = 'rgba(255,255,255,0.75)';
          ctx.lineWidth = 1.3;
          ctx.stroke();
        }
        ctx.restore();

        // 3c. Floating Callout Badge above sphere (Ball label + live nudge / checkmark)
        const badgeY = sc.y - rPx * 1.45 - 12;
        const label = meta.isCue ? 'Cue' : getBallLabel(ballType);
        const pillText =
          status === 'locked'
            ? `${label} ✓`
            : item.nudgeText
            ? `${label} · ${item.nudgeText}`
            : `Spot ${label}`;

        ctx.save();
        ctx.font = '700 11px system-ui, -apple-system, sans-serif';
        const textW = ctx.measureText(pillText).width;
        const pillW = textW + 16;
        const pillH = 21;
        const px = sc.x - pillW * 0.5;
        const py = badgeY - pillH * 0.5;

        ctx.beginPath();
        ctx.roundRect(px, py, pillW, pillH, 10);
        ctx.fillStyle =
          status === 'locked'
            ? 'rgba(5, 150, 105, 0.94)'
            : status === 'close'
            ? 'rgba(180, 83, 9, 0.92)'
            : 'rgba(15, 23, 42, 0.88)';
        ctx.fill();
        ctx.strokeStyle = primaryColor;
        ctx.lineWidth = 1.4;
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pillText, sc.x, badgeY + 0.5);

        // Optional wrong-ball color warning below ring
        if (item.colorWarning) {
          const warnY = sc.y + rPx * 1.55 + 10;
          ctx.font = '600 10px system-ui, sans-serif';
          const ww = ctx.measureText(item.colorWarning).width + 12;
          ctx.beginPath();
          ctx.roundRect(sc.x - ww * 0.5, warnY - 9, ww, 18, 8);
          ctx.fillStyle = 'rgba(225, 29, 72, 0.92)';
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.fillText(item.colorWarning, sc.x, warnY + 0.5);
        }
        ctx.restore();
      }

      // 4. Optional Wallet-Card Scale Check points
      const cpts = cardPtsRef.current;
      if (cpts.length > 0) {
        ctx.save();
        for (const pt of cpts) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
          ctx.fillStyle = '#a855f7';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        if (cpts.length === 2) {
          ctx.beginPath();
          ctx.moveTo(cpts[0].x, cpts[0].y);
          ctx.lineTo(cpts[1].x, cpts[1].y);
          ctx.strokeStyle = '#c084fc';
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
        ctx.restore();
      }

      // 5. Draggable Corner Handles when adjusting corners manually in Live Camera mode
      if (adjustingCornersRef.current && corners) {
        ctx.save();
        for (let i = 0; i < 4; i++) {
          const c = corners[i];
          ctx.beginPath();
          ctx.arc(c.x, c.y, 14, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(14, 165, 233, 0.35)';
          ctx.fill();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2.5;
          ctx.stroke();

          ctx.fillStyle = '#ffffff';
          ctx.font = '700 10px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(CORNER_LABELS[i], c.x, c.y + 0.5);
        }
        ctx.restore();
      }
    },
    [annotations]
  );

  // ---------- Main Real-Time Loop (Live Camera AR & Interactive 3D CV Simulator) ----------

  useEffect(() => {
    if (!open || (mode !== 'camera' && mode !== 'sim')) return;

    let rafId = 0;
    let frameCount = 0;
    let lastCvTime = 0;
    let lastHudSync = 0;

    if (!workCanvasRef.current) {
      workCanvasRef.current = document.createElement('canvas');
    }

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      const canvas = stageCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      const W = 800;
      const H = 520;
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }

      let currentPose: TableCameraPose | null = null;

      if (mode === 'sim') {
        // Compute true 3D oblique camera pose from live orbit controls
        currentPose = createOrbitTablePose(tableSizeId, W, H, {
          azimuthDeg: simAzRef.current,
          elevationDeg: simElRef.current,
        });
        poseRef.current = currentPose;
        const c0 = projectTable3D(currentPose, 0, 0, 0);
        const c1 = projectTable3D(currentPose, 1, 0, 0);
        const c2 = projectTable3D(currentPose, 1, 1, 0);
        const c3 = projectTable3D(currentPose, 0, 1, 0);
        cornersRef.current = [
          { x: c0.x, y: c0.y },
          { x: c1.x, y: c1.y },
          { x: c2.x, y: c2.y },
          { x: c3.x, y: c3.y },
        ];

        // Render simulated physical camera feed (real 3D balls at Z=+R + shadows at Z=0)
        renderSimulatedArCameraFrame(
          ctx,
          W,
          H,
          currentPose,
          simBallsRef.current,
          clothColorId
        );

        // Run the EXACT SAME real pixel-level CV ball verifier at ~15 Hz!
        if (now - lastCvTime >= 65) {
          lastCvTime = now;
          const imgData = ctx.getImageData(0, 0, W, H);
          const verif = verifyTargetBallsInFrame(
            imgData.data,
            W,
            H,
            currentPose,
            effectiveBalls,
            {
              toleranceId: toleranceRef.current,
              previousMemory: memoryRef.current,
              requiredLockFrames: 2,
            }
          );

          let triggeredHaptic = false;
          for (const b of verif.balls) {
            memoryRef.current.set(b.ballId, b.nextMemory);
            if (b.justLocked) triggeredHaptic = true;
          }
          if (triggeredHaptic) {
            playArLockChime();
            if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
              try {
                navigator.vibrate(25);
              } catch {
                // ignore unsupported vibration
              }
            }
          }
          verificationRef.current = verif;
          if (now - lastHudSync >= 110) {
            lastHudSync = now;
            setVerification(verif);
            setCameraTiltDeg(Math.round(currentPose.cameraElevationDeg));
          }
        }
      } else if (mode === 'camera') {
        const video = videoRef.current;
        if (!video || video.readyState < 2 || video.videoWidth === 0) {
          ctx.fillStyle = '#09090b';
          ctx.fillRect(0, 0, W, H);
          return;
        }

        // Draw live rear camera frame scaled with cover-aspect into 800x520
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const scale = Math.max(W / vw, H / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        const ox = (W - dw) * 0.5;
        const oy = (H - dh) * 0.5;
        ctx.drawImage(video, ox, oy, dw, dh);

        // Run CV table-corner lock & ball verification at ~10-12 Hz so UI stays silky 60fps
        if (now - lastCvTime >= 85) {
          lastCvTime = now;
          frameCount++;

          const imgData = ctx.getImageData(0, 0, W, H);

          // Auto-track 4 cushion corners unless user locked tripod cam or is dragging corners
          const shouldDetectCorners =
            !adjustingCornersRef.current &&
            (!cornersLockedRef.current || !cornersRef.current) &&
            (!cornersRef.current || frameCount % 4 === 0);

          if (shouldDetectCorners) {
            const det = detectTableCornersAuto(imgData.data, W, H);
            if (det.autoDetected) {
              if (!cornersRef.current) {
                cornersRef.current = det.corners;
                setTrackingStatus(`3D Auto-Lock (${Math.round(det.confidence * 100)}%)`);
              } else {
                const smoothed = smoothTrackingCorners(
                  cornersRef.current,
                  det.corners,
                  W,
                  H,
                  0.26,
                  0.09
                );
                cornersRef.current = smoothed.corners;
                setTrackingStatus(
                  smoothed.jumped
                    ? 'Holding table lock (occlusion)'
                    : `3D Live Lock (${Math.round(det.confidence * 100)}%)`
                );
              }
            } else if (!cornersRef.current) {
              cornersRef.current = det.corners;
              setTrackingStatus('Tap "Adjust Corners" to align rails');
            }
          }

          if (cornersRef.current) {
            currentPose = solveTablePoseFromCorners(cornersRef.current, W, H, tableSizeId);
            poseRef.current = currentPose;
          }

          if (currentPose) {
            const verif = verifyTargetBallsInFrame(
              imgData.data,
              W,
              H,
              currentPose,
              effectiveBalls,
              {
                toleranceId: toleranceRef.current,
                previousMemory: memoryRef.current,
                requiredLockFrames: 2,
              }
            );
            let triggeredHaptic = false;
            for (const b of verif.balls) {
              memoryRef.current.set(b.ballId, b.nextMemory);
              if (b.justLocked) triggeredHaptic = true;
            }
            if (triggeredHaptic) {
              playArLockChime();
              if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
                try {
                  navigator.vibrate(25);
                } catch {
                  // ignore
                }
              }
            }
            verificationRef.current = verif;
            if (now - lastHudSync >= 140) {
              lastHudSync = now;
              setVerification(verif);
              setCameraTiltDeg(Math.round(currentPose.cameraElevationDeg));
            }
          }
        } else {
          currentPose = poseRef.current;
        }
      }

      if (currentPose) {
        drawArOverlay(ctx, currentPose, verificationRef.current, cornersRef.current, now);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [clothColorId, drawArOverlay, effectiveBalls, mode, open, tableSizeId]);

  // ---------- Pointer Interaction on AR Stage (Drag Corners / Drag Sim Balls / Card Check) ----------

  const getCanvasPoint = useCallback((clientX: number, clientY: number): ImagePoint | null => {
    const canvas = stageCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  }, []);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getCanvasPoint(e.clientX, e.clientY);
    if (!pt) return;

    // 1. Optional Wallet-Card Scale Sanity Check (tap 2 ends of an 85.6mm card on cloth)
    if (cardCheckActive && poseRef.current) {
      const nextPts = cardPts.length >= 2 ? [pt] : [...cardPts, pt];
      setCardPts(nextPts);
      if (nextPts.length === 2) {
        const res = checkWalletCardScale(poseRef.current, nextPts[0], nextPts[1]);
        setCardResult(res);
      } else {
        setCardResult(null);
      }
      return;
    }

    // 2. Manual corner adjustment in Live Camera mode
    if (mode === 'camera' && adjustingCorners && cornersRef.current) {
      let closest = -1;
      let bestDist = 42;
      for (let i = 0; i < 4; i++) {
        const d = Math.hypot(cornersRef.current[i].x - pt.x, cornersRef.current[i].y - pt.y);
        if (d < bestDist) {
          bestDist = d;
          closest = i;
        }
      }
      if (closest >= 0) {
        e.currentTarget.setPointerCapture(e.pointerId);
        setActiveCornerIdx(closest);
        setCornersLocked(true);
      }
      return;
    }

    // 3. Interactive AR Simulator: grab any simulated physical ball to roll it into its AR ring!
    if (mode === 'sim' && poseRef.current) {
      const pose = poseRef.current;
      let hitId: string | null = null;
      let bestDist = 36;
      for (const b of simBallsRef.current) {
        const sc = projectTable3D(pose, b.u, b.v, pose.ballRadiusM);
        const d = Math.hypot(sc.x - pt.x, sc.y - pt.y);
        if (d < bestDist) {
          bestDist = d;
          hitId = b.id;
        }
      }
      if (hitId) {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDraggingSimBallId(hitId);
      }
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getCanvasPoint(e.clientX, e.clientY);
    if (!pt) return;

    if (activeCornerIdx !== null && cornersRef.current) {
      const next: QuadCorners = [...cornersRef.current] as QuadCorners;
      next[activeCornerIdx] = {
        x: Math.max(0, Math.min(800, pt.x)),
        y: Math.max(0, Math.min(520, pt.y)),
      };
      cornersRef.current = next;
      poseRef.current = solveTablePoseFromCorners(next, 800, 520, tableSizeId);
      setTrackingStatus('Manual 3D Corner Lock');
      return;
    }

    if (draggingSimBallId && poseRef.current) {
      const felt = unprojectPixelToHeight(
        poseRef.current,
        pt.x,
        pt.y,
        poseRef.current.ballRadiusM
      );
      if (felt) {
        const clampedU = Math.max(0.03, Math.min(0.97, felt.u));
        const clampedV = Math.max(0.05, Math.min(0.95, felt.v));
        setSimBalls((prev) =>
          prev.map((b) =>
            b.id === draggingSimBallId ? { ...b, u: clampedU, v: clampedV } : b
          )
        );
      }
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setActiveCornerIdx(null);
    setDraggingSimBallId(null);
  };

  // Helper in Sim mode: smoothly slide the next unspotted physical ball right into its target ring!
  const handleAutoSpotNextSimBall = () => {
    const verif = verificationRef.current;
    const unspotted =
      verif?.balls.find((b) => b.status !== 'locked') ??
      effectiveBalls.find(() => true);
    if (!unspotted) return;
    const targetId = 'ballId' in unspotted ? unspotted.ballId : unspotted.id;
    const target = effectiveBalls.find((b) => b.id === targetId);
    if (!target) return;

    const simId = `sim-${target.id}`;
    const startBall = simBallsRef.current.find((b) => b.id === simId);
    if (!startBall) return;

    const startU = startBall.u;
    const startV = startBall.v;
    const endU = target.u;
    const endV = target.v;
    const t0 = performance.now();
    const dur = 480;

    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / dur);
      const ease = 1 - Math.pow(1 - p, 3);
      const u = startU + (endU - startU) * ease;
      const v = startV + (endV - startV) * ease;
      setSimBalls((prev) => prev.map((b) => (b.id === simId ? { ...b, u, v } : b)));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  if (!open) return null;

  const lockedCount =
    mode === 'webxr' ? xrSpottedIds.size : verification?.lockedCount ?? 0;
  const totalCount = effectiveBalls.length;
  const allLocked = totalCount > 0 && lockedCount >= totalCount;

  return (
    <div
      className="fixed inset-0 z-50 bg-zinc-950/95 backdrop-blur-md flex flex-col text-zinc-100 select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Live 3D AR Ball Spotter"
    >
      {/* Hidden video element backing Live Camera 3D AR */}
      <video
        ref={videoRef}
        playsInline
        muted
        className="hidden"
      />

      {/* Top HUD Bar */}
      <div className="flex-shrink-0 px-3 py-2.5 border-b border-white/10 bg-zinc-950/90 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-emerald-300 flex-shrink-0">
            <ScanEye className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-white truncate">
                AR Ball Spotter
              </h2>
              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-white/10 text-zinc-300">
                {TABLE_SIZES[tableSizeId].shortLabel}
              </span>
              {activeDrillName && (
                <span className="hidden sm:inline text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 truncate max-w-[160px]">
                  {activeDrillName}
                </span>
              )}
            </div>
            <p className="text-[11px] text-zinc-400 truncate">
              {mode === 'launcher'
                ? 'Project virtual rings onto a real table & verify ball spots live'
                : mode === 'sim'
                ? `Drag physical balls into target rings · ${cameraTiltDeg ?? simElevationDeg}° 3D view`
                : `${trackingStatus}${cameraTiltDeg ? ` · ${cameraTiltDeg}° tilt` : ''}`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          {mode !== 'launcher' && (
            <div
              className={`px-2.5 py-1 rounded-full text-xs font-bold border flex items-center gap-1.5 transition-colors ${
                allLocked
                  ? 'bg-emerald-500 text-zinc-950 border-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.5)]'
                  : 'bg-zinc-900 text-zinc-200 border-white/15'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {allLocked
                  ? `All ${totalCount} Locked!`
                  : `${lockedCount}/${totalCount} Spotted`}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Close AR Spotter"
            className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/15 flex items-center justify-center text-zinc-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 min-h-0 relative flex flex-col items-center justify-center overflow-hidden p-2 sm:p-4">
        {/* LAUNCHER VIEW */}
        {mode === 'launcher' && (
          <div className="w-full max-w-lg rounded-2xl bg-zinc-900/90 border border-white/10 p-4 sm:p-5 space-y-4 shadow-2xl overflow-y-auto max-h-full">
            {usingDemoTargets && (
              <div className="px-3 py-2 rounded-xl bg-sky-500/12 border border-sky-400/30 text-xs text-sky-200 flex items-center gap-2">
                <Sparkles className="w-4 h-4 flex-shrink-0 text-sky-300" />
                <span>
                  Your table is empty, so AR Spotter loaded a quick <strong>3-ball shot</strong> (Cue, 1, 8). Load any drill or diagram first to spot your own layout!
                </span>
              </div>
            )}

            {cameraError && (
              <div className="px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-400/35 text-xs text-amber-200">
                {cameraError}
              </div>
            )}

            <div className="space-y-2.5">
              {/* Primary Option 1: Live Camera 3D AR (Works on iPhone + Android!) */}
              <button
                type="button"
                data-testid="ar-start-camera-btn"
                onClick={startLiveCameraMode}
                className="w-full p-3.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-zinc-950 text-left flex items-center gap-3.5 shadow-lg transition-all"
              >
                <div className="w-10 h-10 rounded-xl bg-zinc-950/15 flex items-center justify-center flex-shrink-0">
                  <Camera className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold flex items-center gap-2">
                    Live Camera 3D Ball Spotter
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-zinc-950/20">
                      iOS &amp; Android
                    </span>
                  </div>
                  <p className="text-xs text-zinc-900/85 mt-0.5">
                    Auto-locks 3D table rails, corrects ball-height parallax &amp; turns rings{' '}
                    <strong>green</strong> in real time as you place balls.
                  </p>
                </div>
              </button>

              {/* Option 2: Android Chrome WebXR Walk-Up 6-DoF AR */}
              <button
                type="button"
                data-testid="ar-start-webxr-btn"
                onClick={startWebXrMode}
                disabled={!webXrSupported}
                className={`w-full p-3.5 rounded-xl border text-left flex items-center gap-3.5 transition-all ${
                  webXrSupported
                    ? 'bg-sky-500/15 hover:bg-sky-500/25 border-sky-400/40 text-white'
                    : 'bg-zinc-950/60 border-white/10 text-zinc-400 opacity-75 cursor-not-allowed'
                }`}
              >
                <div className="w-10 h-10 rounded-xl bg-sky-500/20 flex items-center justify-center flex-shrink-0 text-sky-300">
                  <Compass className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold flex items-center gap-2 flex-wrap">
                    Walk-Up 6-DoF AR (WebXR)
                    <span
                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                        webXrSupported
                          ? 'bg-emerald-500/25 text-emerald-300'
                          : 'bg-white/10 text-zinc-400'
                      }`}
                    >
                      {webXrSupported ? 'Ready on this device' : 'Android Chrome ARCore'}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Tap just 2 corner pockets along one rail, then walk right up close to any pocket with full 3D world lock.
                  </p>
                </div>
              </button>

              {/* Option 3: Interactive Live 3D CV Simulator (Works on Desktop & Anywhere!) */}
              <button
                type="button"
                data-testid="ar-start-sim-btn"
                onClick={startSimMode}
                className="w-full p-3.5 rounded-xl bg-zinc-800/80 hover:bg-zinc-800 border border-white/15 text-left flex items-center gap-3.5 transition-all"
              >
                <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/30 flex items-center justify-center flex-shrink-0 text-amber-300">
                  <Play className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-white flex items-center gap-2">
                    Try Interactive 3D AR Simulator
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200">
                      Live CV Engine
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Away from a table? Orbit the 3D camera, drag real balls into AR rings &amp; watch live amber nudges lock green.
                  </p>
                </div>
              </button>
            </div>

            {/* Spot Tolerance Selector */}
            <div className="pt-1 border-t border-white/10">
              <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider mb-2">
                Green-Ring Lock Tolerance
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(['league', 'tight', 'pro'] as ArToleranceId[]).map((tid) => {
                  const p = AR_TOLERANCES[tid];
                  const active = toleranceId === tid;
                  return (
                    <button
                      key={tid}
                      type="button"
                      onClick={() => setToleranceId(tid)}
                      className={`px-2 py-2 rounded-xl border text-center transition-colors ${
                        active
                          ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                          : 'bg-zinc-950/60 border-white/10 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <div className="text-xs font-bold">{p.shortLabel}</div>
                      <div className="text-[10px] opacity-75">
                        {tid === 'league' ? 'League' : tid === 'tight' ? 'Drill' : 'Pro'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* LIVE CAMERA AR OR INTERACTIVE 3D CV SIMULATOR STAGE */}
        {(mode === 'camera' || mode === 'sim') && (
          <div className="w-full h-full max-w-5xl flex flex-col items-center justify-center gap-2 min-h-0">
            <div className="relative w-full flex-1 min-h-0 flex items-center justify-center">
              <canvas
                ref={stageCanvasRef}
                width={800}
                height={520}
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerUp}
                onPointerCancel={handleStagePointerUp}
                className="max-w-full max-h-full aspect-[800/520] rounded-2xl border border-white/15 shadow-2xl bg-zinc-900 touch-none cursor-grab active:cursor-grabbing"
              />

              {/* Floating Top-Left Helper Pill inside viewport */}
              {mode === 'sim' && !cardCheckActive && (
                <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-xl bg-zinc-950/85 border border-amber-400/35 text-[11px] text-amber-200 backdrop-blur-md flex items-center gap-1.5 pointer-events-none">
                  <Hand className="w-3.5 h-3.5 text-amber-300" />
                  <span>Drag balls into the 3D rings to lock green</span>
                </div>
              )}

              {/* Optional Wallet-Card Scale Sanity Banner */}
              {cardCheckActive && (
                <div className="absolute top-2.5 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-xl bg-purple-950/92 border border-purple-400/50 text-xs text-purple-100 backdrop-blur-md shadow-xl flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-purple-300 flex-shrink-0" />
                  {cardResult ? (
                    <span>
                      Card measured <strong>{cardResult.measuredMm} mm</strong> vs 85.6 mm (
                      <strong className="text-emerald-300">{cardResult.accuracyPct}% match</strong>)
                    </span>
                  ) : (
                    <span>
                      Tap both ends of a wallet card&apos;s long edge ({cardPts.length}/2)
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setCardCheckActive(false);
                      setCardPts([]);
                      setCardResult(null);
                    }}
                    className="ml-1 px-1.5 py-0.5 rounded bg-white/15 hover:bg-white/25 text-[11px]"
                  >
                    Done
                  </button>
                </div>
              )}

              {/* All Balls Locked Celebration Pill */}
              {allLocked && !cardCheckActive && (
                <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-4 py-2 rounded-2xl bg-emerald-500 text-zinc-950 font-bold text-xs sm:text-sm shadow-[0_0_24px_rgba(16,185,129,0.55)] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>All {totalCount} balls spotted within {AR_TOLERANCES[toleranceId].shortLabel} — Ready to shoot!</span>
                </div>
              )}
            </div>

            {/* Simulator Camera Walk-Around & Demo Controls */}
            {mode === 'sim' && (
              <div className="w-full max-w-3xl px-3 py-2 rounded-xl bg-zinc-900/90 border border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-3 flex-wrap">
                  <label className="flex items-center gap-1.5 text-zinc-300">
                    <span className="text-[11px] font-medium whitespace-nowrap">Walk Angle</span>
                    <input
                      type="range"
                      min={-55}
                      max={55}
                      step={1}
                      value={simAzimuthDeg}
                      onChange={(e) => setSimAzimuthDeg(Number(e.target.value))}
                      className="w-20 sm:w-24 accent-sky-400"
                    />
                    <span className="text-[10px] text-zinc-400 tabular-nums w-7">
                      {simAzimuthDeg}°
                    </span>
                  </label>

                  <label className="flex items-center gap-1.5 text-zinc-300">
                    <span className="text-[11px] font-medium whitespace-nowrap">Height Tilt</span>
                    <input
                      type="range"
                      min={22}
                      max={68}
                      step={1}
                      value={simElevationDeg}
                      onChange={(e) => setSimElevationDeg(Number(e.target.value))}
                      className="w-20 sm:w-24 accent-sky-400"
                    />
                    <span className="text-[10px] text-zinc-400 tabular-nums w-7">
                      {simElevationDeg}°
                    </span>
                  </label>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="ar-sim-spot-next-btn"
                    onClick={handleAutoSpotNextSimBall}
                    disabled={allLocked}
                    className="h-7 px-2.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                    <span>Spot Next Ball</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      memoryRef.current.clear();
                      const fresh = createInitialSimPhysicalBalls(effectiveBalls, tableSizeId);
                      setSimBalls(fresh);
                    }}
                    className="h-7 px-2 rounded-lg bg-white/10 hover:bg-white/15 text-zinc-200 text-xs font-medium flex items-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Scatter</span>
                  </button>
                </div>
              </div>
            )}

            {/* Bottom Control Dock */}
            <div className="w-full max-w-3xl flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl bg-zinc-900/95 border border-white/10">
              {/* Tolerance pills */}
              <div className="flex items-center gap-1">
                <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-400 mr-0.5 hidden sm:block" />
                {(['league', 'tight', 'pro'] as ArToleranceId[]).map((tid) => (
                  <button
                    key={tid}
                    type="button"
                    onClick={() => setToleranceId(tid)}
                    className={`h-7 px-2 rounded-lg text-[11px] font-semibold transition-colors ${
                      toleranceId === tid
                        ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40'
                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/10'
                    }`}
                  >
                    {AR_TOLERANCES[tid].shortLabel}
                  </button>
                ))}
              </div>

              {/* Camera & Overlay Action Controls */}
              <div className="flex items-center gap-1 flex-wrap">
                {mode === 'camera' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setAdjustingCorners((v) => !v)}
                      className={`h-7 px-2 rounded-lg text-[11px] font-semibold flex items-center gap-1 ${
                        adjustingCorners
                          ? 'bg-sky-500 text-zinc-950'
                          : 'bg-white/10 text-zinc-200 hover:bg-white/15'
                      }`}
                    >
                      <Move className="w-3.5 h-3.5" />
                      <span>{adjustingCorners ? 'Done Corners' : 'Adjust Corners'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setCornersLocked((v) => !v)}
                      title="Lock corners steady (best for tripod / steady hand)"
                      className={`h-7 px-2 rounded-lg text-[11px] font-semibold flex items-center gap-1 ${
                        cornersLocked
                          ? 'bg-amber-500/25 text-amber-200 border border-amber-400/40'
                          : 'bg-white/10 text-zinc-200 hover:bg-white/15'
                      }`}
                    >
                      {cornersLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                      <span className="hidden sm:inline">{cornersLocked ? 'Locked' : 'Live Lock'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        cornersRef.current = null;
                        setCornersLocked(false);
                        setAdjustingCorners(false);
                        setTrackingStatus('Re-scanning table rails...');
                      }}
                      title="Re-detect 4 corners automatically"
                      className="h-7 px-2 rounded-lg bg-white/10 hover:bg-white/15 text-zinc-200 text-[11px] font-medium flex items-center gap-1"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setCardCheckActive((v) => !v);
                    setCardPts([]);
                    setCardResult(null);
                  }}
                  title="Optional wallet-card scale verification (85.6mm)"
                  className={`h-7 px-2 rounded-lg text-[11px] font-semibold flex items-center gap-1 ${
                    cardCheckActive
                      ? 'bg-purple-500/30 text-purple-200 border border-purple-400/50'
                      : 'bg-white/10 text-zinc-200 hover:bg-white/15'
                  }`}
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Card Check</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowGuides((v) => !v)}
                  title="Toggle 3D shot aiming lines & zones"
                  className={`h-7 px-2 rounded-lg text-[11px] font-semibold flex items-center gap-1 ${
                    showGuides
                      ? 'bg-sky-500/20 text-sky-200 border border-sky-400/35'
                      : 'bg-white/10 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {showGuides ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span className="hidden sm:inline">Guides</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    stopCameraStream();
                    setMode('launcher');
                  }}
                  className="h-7 px-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-zinc-200 text-[11px] font-semibold"
                >
                  Modes
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ANDROID CHROME WEBXR WALK-UP 6-DOF DOM OVERLAY ROOT */}
        {mode === 'webxr' && (
          <div
            ref={xrOverlayRootRef}
            className="fixed inset-0 z-50 pointer-events-none flex flex-col justify-between"
          >
            <canvas
              ref={xrOverlayCanvasRef}
              className="absolute inset-0 w-full h-full pointer-events-none"
            />

            {/* Top WebXR HUD */}
            <div className="relative z-10 p-3 flex items-center justify-between gap-2 pointer-events-auto">
              <div className="px-3 py-1.5 rounded-xl bg-zinc-950/85 border border-sky-400/40 backdrop-blur-md text-xs">
                <div className="font-bold text-white flex items-center gap-1.5">
                  <Compass className="w-3.5 h-3.5 text-sky-300" />
                  <span>
                    {xrState.phase === 'anchor-1'
                      ? `Step 1/2: Aim at 1st Corner Pocket (${xrRailMode === 'short-rail' ? 'Short Rail' : 'Long Rail'})`
                      : xrState.phase === 'anchor-2'
                      ? 'Step 2/2: Aim at 2nd Corner Pocket on same rail'
                      : `6-DoF Walk-Up Locked · ${xrState.tableFrame?.scaleMatchPct ?? 100}% scale match`}
                  </span>
                </div>
                {xrState.tableFrame && (
                  <div className="text-[11px] text-zinc-300 mt-0.5">
                    Measured {xrState.tableFrame.measuredRailM.toFixed(2)}m vs{' '}
                    {TABLE_SIZES[tableSizeId].shortLabel} ({xrState.tableFrame.expectedRailM.toFixed(2)}m)
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => xrSessionRef.current?.stop()}
                className="h-9 px-3 rounded-xl bg-zinc-950/85 border border-white/20 text-white text-xs font-bold flex items-center gap-1"
              >
                <X className="w-4 h-4" />
                <span>Exit AR</span>
              </button>
            </div>

            {/* Bottom WebXR Controls */}
            <div className="relative z-10 p-3 space-y-2 pointer-events-auto">
              {xrState.phase !== 'locked' ? (
                <div className="flex flex-col items-center gap-2">
                  <div className="flex items-center gap-1.5 p-1 rounded-xl bg-zinc-950/85 border border-white/15">
                    <button
                      type="button"
                      onClick={() => setXrRailMode('short-rail')}
                      className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                        xrRailMode === 'short-rail'
                          ? 'bg-sky-500 text-zinc-950'
                          : 'text-zinc-300'
                      }`}
                    >
                      Short Rail (2 corners)
                    </button>
                    <button
                      type="button"
                      onClick={() => setXrRailMode('long-rail')}
                      className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                        xrRailMode === 'long-rail'
                          ? 'bg-sky-500 text-zinc-950'
                          : 'text-zinc-300'
                      }`}
                    >
                      Long Rail (2 corners)
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={!xrState.hasReticleHit}
                    onClick={() => xrSessionRef.current?.placeAnchorAtReticle()}
                    className="h-12 px-6 rounded-2xl bg-emerald-500 disabled:bg-zinc-700 text-zinc-950 disabled:text-zinc-400 font-bold text-sm shadow-xl"
                  >
                    {xrState.hasReticleHit
                      ? xrState.phase === 'anchor-1'
                        ? 'Pin Corner 1'
                        : 'Pin Corner 2 & Lock Table'
                      : 'Move phone slowly over table felt...'}
                  </button>
                </div>
              ) : (
                <div className="rounded-2xl bg-zinc-950/85 border border-white/15 backdrop-blur-md p-2.5 space-y-2">
                  {/* Quick per-ball checklist so you can walk up & tap green as you place each ball */}
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                    {effectiveBalls.map((b) => {
                      const done = xrSpottedIds.has(b.id);
                      const meta = BALL_META[b.ballType];
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => {
                            setXrSpottedIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(b.id)) next.delete(b.id);
                              else next.add(b.id);
                              return next;
                            });
                          }}
                          className={`h-8 px-2.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 flex-shrink-0 ${
                            done
                              ? 'bg-emerald-500 text-zinc-950 border-emerald-300'
                              : 'bg-zinc-900 text-white border-white/15'
                          }`}
                        >
                          <span
                            className="w-3 h-3 rounded-full border border-white/50"
                            style={{ backgroundColor: meta.isCue ? '#f8fafc' : meta.color }}
                          />
                          <span>{meta.isCue ? 'Cue' : getBallLabel(b.ballType)}</span>
                          {done && <CheckCircle2 className="w-3.5 h-3.5" />}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setXrFlipSide((v) => !v)}
                        className="h-8 px-2.5 rounded-lg bg-white/10 text-xs font-semibold text-white flex items-center gap-1"
                      >
                        <FlipHorizontal2 className="w-3.5 h-3.5" />
                        <span>Flip Side</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowGuides((v) => !v)}
                        className="h-8 px-2.5 rounded-lg bg-white/10 text-xs font-semibold text-white flex items-center gap-1"
                      >
                        {showGuides ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        <span>Guides</span>
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => xrSessionRef.current?.resetAnchors()}
                      className="h-8 px-2.5 rounded-lg bg-amber-500/20 border border-amber-400/40 text-amber-200 text-xs font-semibold flex items-center gap-1"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Re-Anchor</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
