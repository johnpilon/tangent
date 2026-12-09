import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Camera,
  CheckCircle2,
  Crosshair,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Layers,
  Lock,
  Move,
  Play,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  ScanEye,
  Target,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import type {
  Annotation,
  BallType,
  ClothColorId,
  Drill,
  PlacedBall,
  TableSizeId,
} from '@/types/tangent';
import { BALL_META, getBallLabel, TABLE_SIZES } from '@/lib/table-spec';
import { BUILT_IN_DRILLS } from '@/lib/drills';
import {
  detectTableCornersAuto,
  type ImagePoint,
  type QuadCorners,
} from '@/lib/table-scanner';
import {
  createOrbitTablePose,
  projectTable3D,
  projectTableCircle,
  smoothTrackingCorners,
  solveTablePoseFromCorners,
  unprojectPixelToHeight,
  type TableCameraPose,
} from '@/lib/ar-pose';
import {
  AR_TOLERANCES,
  createInitialSimPhysicalBalls,
  renderSimulatedArCameraFrame,
  snapshotTableFromCameraPixels,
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
import type { ArEntryIntent } from './RadialNavWheel';

/** Feature flag: hide wallet-card scale sanity tool from main AR UI for simplicity */
const ENABLE_CARD_SCALE_CHECK = false;

type ArEngine = 'idle' | 'webxr' | 'camera' | 'sim';

const QUICK_PLACE_BALLS: BallType[] = ['cue', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const CORNER_LABELS = ['TL', 'TR', 'BR', 'BL'] as const;

export interface ArSnapshotImport {
  balls: PlacedBall[];
  warpedPhotoUrl: string;
  detectedClothColor: ClothColorId;
  mode: 'replace' | 'append-frame' | 'grade-drill';
  drill?: Drill | null;
}

export interface ArSpotterHandle {
  /** Must be called directly inside a user click event so Android WebXR starts in 1 tap! */
  launch: (intent: ArEntryIntent) => void;
}

interface ArSpotterModalProps {
  balls: readonly PlacedBall[];
  annotations: readonly Annotation[];
  tableSizeId: TableSizeId;
  clothColorId: ClothColorId;
  activeDrill: Drill | null;
  onImportSnapshot: (payload: ArSnapshotImport) => void;
  onSelectDrillFromAr?: (drill: Drill) => void;
  onSyncVirtualBalls?: (balls: PlacedBall[]) => void;
}

interface PendingSnapshot {
  balls: PlacedBall[];
  warpedPhotoUrl: string;
  detectedClothColor: ClothColorId;
}

const ArSpotterModal = forwardRef<ArSpotterHandle, ArSpotterModalProps>(function ArSpotterModal(
  {
    balls,
    annotations,
    tableSizeId,
    clothColorId,
    activeDrill,
    onImportSnapshot,
    onSelectDrillFromAr,
    onSyncVirtualBalls,
  },
  ref
) {
  const [open, setOpen] = useState(false);
  const [intent, setIntent] = useState<ArEntryIntent>('spot');
  const [engine, setEngine] = useState<ArEngine>('idle');
  const [webXrSupported, setWebXrSupported] = useState(false);

  // Target virtual balls being projected onto the real table (can be edited live via + Ball or Drill!)
  const [arTargets, setArTargets] = useState<PlacedBall[]>([]);
  const [arAnnotations, setArAnnotations] = useState<Annotation[]>([]);
  const [arDrill, setArDrill] = useState<Drill | null>(null);

  const [toleranceId, setToleranceId] = useState<ArToleranceId>('league');
  const [showGuides, setShowGuides] = useState(true);
  const [placingBallType, setPlacingBallType] = useState<BallType | null>(null);
  const [drillPickerOpen, setDrillPickerOpen] = useState(false);
  const [pendingSnapshot, setPendingSnapshot] = useState<PendingSnapshot | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Live Camera (iOS / Vision fallback) state
  const [cornersLocked, setCornersLocked] = useState(false);
  const [adjustingCorners, setAdjustingCorners] = useState(false);
  const [activeCornerIdx, setActiveCornerIdx] = useState<number | null>(null);
  const [tableMapped, setTableMapped] = useState(false);
  const [verification, setVerification] = useState<ArFrameVerificationResult | null>(null);

  // Interactive 3D Simulator state (desktop / no-camera fallback)
  const [simAzimuthDeg, setSimAzimuthDeg] = useState(14);
  const [simElevationDeg, setSimElevationDeg] = useState(37);
  const [simBalls, setSimBalls] = useState<SimPhysicalBall[]>([]);
  const [draggingSimBallId, setDraggingSimBallId] = useState<string | null>(null);

  // WebXR Android 6-DoF state
  const [xrState, setXrState] = useState<WebXrSessionState>({
    phase: 'idle',
    hasReticleHit: false,
    hasCameraAccess: false,
    autoLockCandidate: false,
    anchor1: null,
    anchor2: null,
    tableFrame: null,
    verification: null,
    error: null,
  });
  const [xrManualSpotted, setXrManualSpotted] = useState<Set<string>>(() => new Set());

  // Persistent DOM refs (mounted eagerly so WebXR domOverlay root exists synchronously on click!)
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const xrOverlayRootRef = useRef<HTMLDivElement | null>(null);
  const xrOverlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const xrSessionRef = useRef<WebXrSessionHandle | null>(null);

  // Real-time loop refs
  const cornersRef = useRef<QuadCorners | null>(null);
  const consecutiveJumpsRef = useRef(0);
  const poseRef = useRef<TableCameraPose | null>(null);
  const lastCamFrameRef = useRef<{ pixels: Uint8ClampedArray; w: number; h: number } | null>(null);
  const memoryRef = useRef<Map<string, BallSpotTrackMemory>>(new Map());
  const verificationRef = useRef<ArFrameVerificationResult | null>(null);

  const arTargetsRef = useRef<PlacedBall[]>(arTargets);
  const arAnnotationsRef = useRef<Annotation[]>(arAnnotations);
  const simBallsRef = useRef<SimPhysicalBall[]>(simBalls);
  const simAzRef = useRef(simAzimuthDeg);
  const simElRef = useRef(simElevationDeg);
  const cornersLockedRef = useRef(cornersLocked);
  const adjustingCornersRef = useRef(adjustingCorners);
  const showGuidesRef = useRef(showGuides);
  const toleranceRef = useRef(toleranceId);
  const xrManualSpottedRef = useRef(xrManualSpotted);
  const webXrSupportedRef = useRef(webXrSupported);

  arTargetsRef.current = arTargets;
  arAnnotationsRef.current = arAnnotations;
  simBallsRef.current = simBalls;
  simAzRef.current = simAzimuthDeg;
  simElRef.current = simElevationDeg;
  cornersLockedRef.current = cornersLocked;
  adjustingCornersRef.current = adjustingCorners;
  showGuidesRef.current = showGuides;
  toleranceRef.current = toleranceId;
  xrManualSpottedRef.current = xrManualSpotted;
  webXrSupportedRef.current = webXrSupported;

  // Probe Android Chrome WebXR once on mount so launch() knows synchronously on user click!
  useEffect(() => {
    let alive = true;
    checkWebXrArSupport().then((ok) => {
      if (alive) {
        setWebXrSupported(ok);
        webXrSupportedRef.current = ok;
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  const flashStatus = useCallback((msg: string) => {
    setStatusBanner(msg);
  }, []);

  useEffect(() => {
    if (!statusBanner) return;
    const t = setTimeout(() => setStatusBanner(null), 2400);
    return () => clearTimeout(t);
  }, [statusBanner]);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const closeAll = useCallback(() => {
    stopCameraStream();
    if (xrSessionRef.current) {
      xrSessionRef.current.stop();
      xrSessionRef.current = null;
    }
    setOpen(false);
    setEngine('idle');
    setPlacingBallType(null);
    setDrillPickerOpen(false);
    setPendingSnapshot(null);
    setAdjustingCorners(false);
    setCornersLocked(false);
    setTableMapped(false);
    setVerification(null);
    memoryRef.current.clear();
    cornersRef.current = null;
    poseRef.current = null;
    consecutiveJumpsRef.current = 0;
  }, [stopCameraStream]);

  useEffect(() => {
    return () => {
      stopCameraStream();
      xrSessionRef.current?.stop();
    };
  }, [stopCameraStream]);

  const startSimFallback = useCallback(
    (targets: PlacedBall[]) => {
      stopCameraStream();
      memoryRef.current.clear();
      setVerification(null);
      setTableMapped(true);
      setSimAzimuthDeg(14);
      setSimElevationDeg(37);
      const demoTargets =
        targets.length > 0
          ? targets
          : [
              { id: 'ar-sim-cue', ballType: 'cue' as BallType, u: 0.28, v: 0.56 },
              { id: 'ar-sim-1', ballType: '1' as BallType, u: 0.56, v: 0.36 },
              { id: 'ar-sim-8', ballType: '8' as BallType, u: 0.72, v: 0.64 },
            ];
      if (targets.length === 0) {
        setArTargets(demoTargets);
        arTargetsRef.current = demoTargets;
      }
      const initial = createInitialSimPhysicalBalls(demoTargets, tableSizeId);
      setSimBalls(initial);
      simBallsRef.current = initial;
      setEngine('sim');
    },
    [stopCameraStream, tableSizeId]
  );

  const startLiveCameraFallback = useCallback(
    async (targets: PlacedBall[]) => {
      memoryRef.current.clear();
      cornersRef.current = null;
      poseRef.current = null;
      consecutiveJumpsRef.current = 0;
      setVerification(null);
      setTableMapped(false);
      setCornersLocked(false);
      setAdjustingCorners(false);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        startSimFallback(targets);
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
        setEngine('camera');
      } catch {
        startSimFallback(targets);
      }
    },
    [startSimFallback]
  );

  // Prepare initial balls/annotations for chosen intent and launch BEST AR engine IMMEDIATELY!
  const launch = useCallback(
    (nextIntent: ArEntryIntent) => {
      setIntent(nextIntent);
      setPendingSnapshot(null);
      setPlacingBallType(null);
      setDrillPickerOpen(nextIntent === 'drill' && !activeDrill);
      setXrManualSpotted(new Set());
      memoryRef.current.clear();

      let initialTargets: PlacedBall[] = [];
      let initialAnns: Annotation[] = [...annotations];
      let initialDrill: Drill | null = activeDrill;

      if (nextIntent === 'drill') {
        const drillToUse = activeDrill ?? BUILT_IN_DRILLS[0];
        const step = drillToUse.steps[0];
        initialDrill = drillToUse;
        initialTargets = step.balls.map((b) => ({ ...b }));
        initialAnns = [...step.guideAnnotations];
        onSelectDrillFromAr?.(drillToUse);
      } else if (nextIntent === 'capture') {
        // Capture mode starts with clean table view (no distracting target rings)
        initialTargets = [];
        initialAnns = [];
        initialDrill = null;
      } else {
        // Spot mode: use existing diagram balls if present; if empty table, ready for tap-to-place + Ball!
        initialTargets = balls.map((b) => ({ ...b }));
        if (initialTargets.length === 0) {
          setPlacingBallType('cue');
        }
      }

      setArTargets(initialTargets);
      arTargetsRef.current = initialTargets;
      setArAnnotations(initialAnns);
      arAnnotationsRef.current = initialAnns;
      setArDrill(initialDrill);
      setOpen(true);

      // Android Chrome: launch native 6-DoF WebXR directly inside this exact user gesture!
      if (webXrSupportedRef.current && xrOverlayRootRef.current && xrOverlayCanvasRef.current) {
        setEngine('webxr');
        startWebXrArSession({
          overlayRoot: xrOverlayRootRef.current,
          overlayCanvas: xrOverlayCanvasRef.current,
          tableSizeId,
          toleranceId: toleranceRef.current,
          getTargets: () => arTargetsRef.current,
          getAnnotations: () => arAnnotationsRef.current,
          getShowGuides: () => showGuidesRef.current,
          getManualSpottedIds: () => xrManualSpottedRef.current,
          onStateChange: (next) => setXrState(next),
          onSessionEnd: () => {
            xrSessionRef.current = null;
            setOpen(false);
            setEngine('idle');
          },
        })
          .then((handle) => {
            xrSessionRef.current = handle;
          })
          .catch(() => {
            // Seamlessly fall back to full-screen Live Camera 3D Vision if WebXR declines!
            startLiveCameraFallback(initialTargets);
          });
      } else {
        startLiveCameraFallback(initialTargets);
      }
    },
    [
      activeDrill,
      annotations,
      balls,
      onSelectDrillFromAr,
      startLiveCameraFallback,
      tableSizeId,
    ]
  );

  useImperativeHandle(ref, () => ({ launch }), [launch]);

  // Keep WebXR config synced
  useEffect(() => {
    if (engine === 'webxr' && xrSessionRef.current) {
      xrSessionRef.current.updateConfig({ tableSizeId, toleranceId });
    }
  }, [engine, tableSizeId, toleranceId]);

  // Attach MediaStream to <video> in live camera mode
  useEffect(() => {
    if (engine !== 'camera') return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    video.srcObject = stream;
    video.play().catch(() => {});
  }, [engine]);

  // ---------- Unified Actions Once Table Is Mapped ----------

  const handleLoadDrillInAr = useCallback(
    (drill: Drill) => {
      const step = drill.steps[0];
      const nextBalls = step.balls.map((b) => ({ ...b }));
      setArDrill(drill);
      setArTargets(nextBalls);
      arTargetsRef.current = nextBalls;
      setArAnnotations([...step.guideAnnotations]);
      arAnnotationsRef.current = [...step.guideAnnotations];
      setDrillPickerOpen(false);
      setPlacingBallType(null);
      setXrManualSpotted(new Set());
      memoryRef.current.clear();
      if (engine === 'sim') {
        const freshSim = createInitialSimPhysicalBalls(nextBalls, tableSizeId);
        setSimBalls(freshSim);
        simBallsRef.current = freshSim;
      }
      onSelectDrillFromAr?.(drill);
      flashStatus(`Drill: ${drill.name}`);
    },
    [engine, flashStatus, onSelectDrillFromAr, tableSizeId]
  );

  const handlePlaceVirtualBall = useCallback(
    (u: number, v: number) => {
      if (!placingBallType) return;
      const clampedU = Math.max(0.03, Math.min(0.97, u));
      const clampedV = Math.max(0.05, Math.min(0.95, v));
      const nextBall: PlacedBall = {
        id: `ar-v-${placingBallType}-${Date.now()}`,
        ballType: placingBallType,
        u: clampedU,
        v: clampedV,
      };

      setArTargets((prev) => {
        // Replace existing ball of same type (so placing Cue moves Cue cleanly)
        const filtered = prev.filter((b) => b.ballType !== placingBallType);
        const updated = [...filtered, nextBall];
        arTargetsRef.current = updated;
        onSyncVirtualBalls?.(updated);
        return updated;
      });
      memoryRef.current.clear();

      // Advance convenience selection Cue -> 1 -> 2 -> 8 cleanly
      const idx = QUICK_PLACE_BALLS.indexOf(placingBallType);
      if (idx >= 0 && idx < QUICK_PLACE_BALLS.length - 1) {
        setPlacingBallType(QUICK_PLACE_BALLS[idx + 1]);
      }

      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate(14);
        } catch {
          // ignore
        }
      }
    },
    [onSyncVirtualBalls, placingBallType]
  );

  const handleTriggerSnapshot = useCallback(() => {
    if (engine === 'webxr' && xrSessionRef.current) {
      const snap = xrSessionRef.current.captureTableSnapshot();
      if (!snap) {
        flashStatus('Step back slightly so full table is in frame');
        return;
      }
      setPendingSnapshot(snap);
      playArLockChime();
      return;
    }

    if ((engine === 'camera' || engine === 'sim') && lastCamFrameRef.current && cornersRef.current) {
      const { pixels, w, h } = lastCamFrameRef.current;
      const snap = snapshotTableFromCameraPixels(
        pixels,
        w,
        h,
        cornersRef.current,
        tableSizeId
      );
      if (!snap) {
        flashStatus('Align table corners first');
        return;
      }
      setPendingSnapshot(snap);
      playArLockChime();
    }
  }, [engine, flashStatus, tableSizeId]);

  const handleCommitSnapshot = useCallback(
    (mode: 'replace' | 'append-frame' | 'grade-drill') => {
      if (!pendingSnapshot) return;
      onImportSnapshot({
        ...pendingSnapshot,
        mode,
        drill: arDrill,
      });
      setPendingSnapshot(null);
      if (mode === 'append-frame') {
        flashStatus(`Saved shot frame (${pendingSnapshot.balls.length} balls) — shoot next!`);
      } else {
        closeAll();
      }
    },
    [arDrill, closeAll, flashStatus, onImportSnapshot, pendingSnapshot]
  );

  const cycleTolerance = () => {
    setToleranceId((prev) => (prev === 'league' ? 'tight' : prev === 'tight' ? 'pro' : 'league'));
  };

  // ---------- 3D AR Overlay Renderer (Full-Screen Live Camera & Interactive Sim) ----------

  const drawVisionOverlay = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      pose: TableCameraPose,
      verif: ArFrameVerificationResult | null,
      corners: QuadCorners | null,
      timeMs: number
    ) => {
      const pulse = 0.5 + 0.5 * Math.sin(timeMs * 0.006);

      // 1. Subtle 3D table inner cushion outline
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
          ? 'rgba(16, 185, 129, 0.8)'
          : 'rgba(56, 189, 248, 0.6)';
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.restore();
      }

      // 2. Projected 3D Shot Guides (lines & target zones)
      const anns = arAnnotationsRef.current;
      if (showGuidesRef.current && anns.length > 0) {
        ctx.save();
        for (const ann of anns) {
          if (ann.type === 'line' && ann.points.length >= 2) {
            ctx.beginPath();
            ann.points.forEach((pt, idx) => {
              const sp = projectTable3D(pose, pt.u, pt.v, 0.003);
              if (idx === 0) ctx.moveTo(sp.x, sp.y);
              else ctx.lineTo(sp.x, sp.y);
            });
            ctx.setLineDash(ann.strokeStyle === 'solid' ? [] : [8, 6]);
            ctx.strokeStyle = ann.color;
            ctx.lineWidth = 3;
            ctx.stroke();
            ctx.setLineDash([]);
          } else if (ann.type === 'zone') {
            const avgR = (ann.rx * pose.bedWidthM + ann.ry * pose.bedHeightM) * 0.5;
            const poly = projectTableCircle(pose, ann.center.u, ann.center.v, avgR, 0.002, 28);
            if (poly.length > 3) {
              ctx.beginPath();
              ctx.moveTo(poly[0].x, poly[0].y);
              for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
              ctx.closePath();
              ctx.fillStyle =
                ann.variant === 'danger' ? 'rgba(244,63,94,0.2)' : 'rgba(16,185,129,0.2)';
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

      // 3. Per-Ball 3D Target Rings (Z = 0 felt ellipse + Z = +R sphere ring + GREEN/AMBER status!)
      const items = verif?.balls ?? [];
      for (const item of items) {
        const { projection, status, ballType } = item;
        const meta = BALL_META[ballType];
        const sc = projection.sphereCenter;
        if (!sc.visible) continue;
        const rPx = Math.max(8, projection.radiusPx);

        const color =
          status === 'locked'
            ? '#10b981'
            : status === 'close'
            ? '#f59e0b'
            : status === 'occluded'
            ? '#60a5fa'
            : '#38bdf8';

        // Felt contact ellipse (Z = 0)
        if (projection.feltRing.length > 3) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(projection.feltRing[0].x, projection.feltRing[0].y);
          for (let i = 1; i < projection.feltRing.length; i++) {
            ctx.lineTo(projection.feltRing[i].x, projection.feltRing[i].y);
          }
          ctx.closePath();
          ctx.fillStyle =
            status === 'locked'
              ? 'rgba(16,185,129,0.26)'
              : status === 'close'
              ? 'rgba(245,158,11,0.16)'
              : `rgba(56,189,248,${0.12 + pulse * 0.08})`;
          ctx.fill();
          if (status === 'missing' || status === 'occluded') ctx.setLineDash([6, 4]);
          ctx.strokeStyle = color;
          ctx.lineWidth = status === 'locked' ? 3.5 : 2.4;
          ctx.stroke();
          ctx.restore();
        }

        // Sphere halo (Z = +R)
        ctx.save();
        if (status === 'locked') {
          ctx.beginPath();
          ctx.arc(sc.x, sc.y, rPx * 1.44, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(52,211,153,0.48)';
          ctx.lineWidth = 4;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(sc.x, sc.y, rPx * 1.2, 0, Math.PI * 2);
          ctx.strokeStyle = '#10b981';
          ctx.lineWidth = 3.2;
          ctx.stroke();
        } else if (status === 'close' && item.detectedPx) {
          ctx.beginPath();
          ctx.arc(sc.x, sc.y, rPx * 1.2, 0, Math.PI * 2);
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 2.6;
          ctx.stroke();

          const dx = sc.x - item.detectedPx.x;
          const dy = sc.y - item.detectedPx.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 6) {
            ctx.beginPath();
            ctx.moveTo(item.detectedPx.x, item.detectedPx.y);
            ctx.lineTo(sc.x, sc.y);
            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 3;
            ctx.stroke();
          }
        } else {
          ctx.beginPath();
          ctx.arc(sc.x, sc.y, rPx * (1.1 + pulse * 0.12), 0, Math.PI * 2);
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = color;
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
        ctx.restore();

        // Compact ball badge
        const badgeY = sc.y - rPx * 1.4 - 12;
        const label = meta.isCue ? 'Cue' : getBallLabel(ballType);
        const pillText =
          status === 'locked'
            ? `${label} ✓`
            : item.nudgeText
            ? `${label} ${item.nudgeText}`
            : label;

        ctx.save();
        ctx.font = '700 11px system-ui, -apple-system, sans-serif';
        const pw = Math.max(28, ctx.measureText(pillText).width + 16);
        const ph = 22;
        ctx.beginPath();
        ctx.roundRect(sc.x - pw * 0.5, badgeY - ph * 0.5, pw, ph, 11);
        ctx.fillStyle =
          status === 'locked'
            ? 'rgba(5,150,105,0.95)'
            : status === 'close'
            ? 'rgba(180,83,9,0.92)'
            : 'rgba(15,23,42,0.88)';
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pillText, sc.x, badgeY + 0.5);
        ctx.restore();
      }

      // 4. Draggable corner handles when user taps Adjust Corners
      if (adjustingCornersRef.current && corners) {
        ctx.save();
        for (let i = 0; i < 4; i++) {
          const c = corners[i];
          ctx.beginPath();
          ctx.arc(c.x, c.y, 16, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(14,165,233,0.35)';
          ctx.fill();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2.6;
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
    []
  );

  // ---------- Main 60fps Loop for Full-Screen Live Camera & Interactive 3D Simulator ----------

  useEffect(() => {
    if (!open || (engine !== 'camera' && engine !== 'sim')) return;

    let rafId = 0;
    let frameCount = 0;
    let lastCvTime = 0;
    let lastHudSync = 0;

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      const canvas = stageCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      // Full-screen dynamic resolution matching the phone's actual portrait or landscape viewport!
      let W = 800;
      let H = 520;
      if (engine === 'camera') {
        const rect = canvas.getBoundingClientRect();
        const aspect = rect.width > 0 && rect.height > 0 ? rect.width / rect.height : 9 / 16;
        if (aspect < 1) {
          W = 480;
          H = Math.round(480 / Math.max(0.4, aspect));
        } else {
          H = 480;
          W = Math.round(480 * Math.min(2.4, aspect));
        }
      }
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
        cornersRef.current = null;
        poseRef.current = null;
      }

      let currentPose: TableCameraPose | null = null;

      if (engine === 'sim') {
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

        renderSimulatedArCameraFrame(ctx, W, H, currentPose, simBallsRef.current, clothColorId);

        if (now - lastCvTime >= 70) {
          lastCvTime = now;
          const imgData = ctx.getImageData(0, 0, W, H);
          lastCamFrameRef.current = { pixels: imgData.data, w: W, h: H };
          const targets = arTargetsRef.current;
          const verif = verifyTargetBallsInFrame(imgData.data, W, H, currentPose, targets, {
            toleranceId: toleranceRef.current,
            previousMemory: memoryRef.current,
            requiredLockFrames: 2,
          });
          let chime = false;
          for (const b of verif.balls) {
            memoryRef.current.set(b.ballId, b.nextMemory);
            if (b.justLocked) chime = true;
          }
          if (chime) playArLockChime();
          verificationRef.current = verif;
          if (now - lastHudSync >= 110) {
            lastHudSync = now;
            setVerification(verif);
          }
        }
      } else if (engine === 'camera') {
        const video = videoRef.current;
        if (!video || video.readyState < 2 || video.videoWidth === 0) {
          ctx.fillStyle = '#09090b';
          ctx.fillRect(0, 0, W, H);
          return;
        }

        // Cover-fill full vertical or horizontal viewport with live rear camera
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const scale = Math.max(W / vw, H / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        ctx.drawImage(video, (W - dw) * 0.5, (H - dh) * 0.5, dw, dh);

        if (now - lastCvTime >= 90) {
          lastCvTime = now;
          frameCount++;
          const imgData = ctx.getImageData(0, 0, W, H);
          lastCamFrameRef.current = { pixels: imgData.data, w: W, h: H };

          const shouldDetect =
            !adjustingCornersRef.current &&
            (!cornersLockedRef.current || !cornersRef.current) &&
            (!cornersRef.current || frameCount % 2 === 0);

          if (shouldDetect) {
            const det = detectTableCornersAuto(imgData.data, W, H);
            if (det.autoDetected) {
              if (!cornersRef.current) {
                cornersRef.current = det.corners;
                consecutiveJumpsRef.current = 0;
                setTableMapped(true);
              } else {
                const smoothed = smoothTrackingCorners(
                  cornersRef.current,
                  det.corners,
                  W,
                  H,
                  0.34,
                  0.22,
                  consecutiveJumpsRef.current
                );
                if (smoothed.jumped) {
                  consecutiveJumpsRef.current++;
                } else {
                  consecutiveJumpsRef.current = 0;
                  cornersRef.current = smoothed.corners;
                }
              }
            }
          }

          if (cornersRef.current) {
            currentPose = solveTablePoseFromCorners(cornersRef.current, W, H, tableSizeId);
            poseRef.current = currentPose;
          }

          if (currentPose) {
            const targets = arTargetsRef.current;
            const verif = verifyTargetBallsInFrame(imgData.data, W, H, currentPose, targets, {
              toleranceId: toleranceRef.current,
              previousMemory: memoryRef.current,
              requiredLockFrames: 2,
            });
            let chime = false;
            for (const b of verif.balls) {
              memoryRef.current.set(b.ballId, b.nextMemory);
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
            verificationRef.current = verif;
            if (now - lastHudSync >= 140) {
              lastHudSync = now;
              setVerification(verif);
            }
          }
        } else {
          currentPose = poseRef.current;
        }
      }

      if (currentPose) {
        drawVisionOverlay(ctx, currentPose, verificationRef.current, cornersRef.current, now);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [clothColorId, drawVisionOverlay, engine, open, tableSizeId]);

  // ---------- Stage Pointer Handlers (Tap to Place Virtual Balls / Drag Corners / Sim Balls) ----------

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

    // 1. Adjust corners in camera mode
    if (engine === 'camera' && adjustingCorners && cornersRef.current) {
      let closest = -1;
      let bestDist = 48;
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

    // 2. Tap directly on the real table to place a virtual target ball!
    if (placingBallType && poseRef.current) {
      const felt = unprojectPixelToHeight(poseRef.current, pt.x, pt.y, 0);
      if (felt && felt.u >= -0.05 && felt.u <= 1.05 && felt.v >= -0.05 && felt.v <= 1.05) {
        handlePlaceVirtualBall(felt.u, felt.v);
        return;
      }
    }

    // 3. Interactive Sim: grab simulated real ball to roll into AR ring
    if (engine === 'sim' && poseRef.current) {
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

    if (activeCornerIdx !== null && cornersRef.current && stageCanvasRef.current) {
      const next: QuadCorners = [...cornersRef.current] as QuadCorners;
      next[activeCornerIdx] = {
        x: Math.max(0, Math.min(stageCanvasRef.current.width, pt.x)),
        y: Math.max(0, Math.min(stageCanvasRef.current.height, pt.y)),
      };
      cornersRef.current = next;
      poseRef.current = solveTablePoseFromCorners(
        next,
        stageCanvasRef.current.width,
        stageCanvasRef.current.height,
        tableSizeId
      );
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
        const u = Math.max(0.03, Math.min(0.97, felt.u));
        const v = Math.max(0.05, Math.min(0.95, felt.v));
        setSimBalls((prev) =>
          prev.map((b) => (b.id === draggingSimBallId ? { ...b, u, v } : b))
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

  // WebXR tap-on-table to place virtual balls directly in 3D ARCore space!
  const handleWebXrTapSurface = (e: React.PointerEvent<HTMLDivElement>) => {
    if (engine !== 'webxr' || xrState.phase !== 'locked' || !placingBallType) return;
    const felt = xrSessionRef.current?.screenTapToFelt(e.clientX, e.clientY);
    if (felt) {
      handlePlaceVirtualBall(felt.u, felt.v);
    }
  };

  // Computed live HUD stats
  const isLocked = engine === 'webxr' ? xrState.phase === 'locked' : tableMapped;
  const activeVerif = engine === 'webxr' ? xrState.verification : verification;
  const lockedCount = useMemo(() => {
    if (engine === 'webxr') {
      return arTargets.filter(
        (b) =>
          xrManualSpotted.has(b.id) ||
          activeVerif?.balls.some((vb) => vb.ballId === b.id && vb.status === 'locked')
      ).length;
    }
    return activeVerif?.lockedCount ?? 0;
  }, [activeVerif, arTargets, engine, xrManualSpotted]);
  const totalTargets = arTargets.length;
  const allLocked = totalTargets > 0 && lockedCount >= totalTargets;

  // Shared minimal bottom magic action bar (renders identically inside WebXR & Camera/Sim!)
  const renderLockedActionBar = () => (
    <div className="w-full max-w-md mx-auto space-y-2 pointer-events-auto">
      {/* Compact Pop-Over 1: Quick Virtual Ball Picker (+ Ball -> tap felt!) */}
      {placingBallType && (
        <div className="px-2 py-1.5 rounded-2xl bg-zinc-950/88 border border-emerald-400/40 backdrop-blur-xl shadow-2xl flex items-center gap-1 overflow-x-auto no-scrollbar">
          {QUICK_PLACE_BALLS.map((bt) => {
            const meta = BALL_META[bt];
            const active = placingBallType === bt;
            return (
              <button
                key={bt}
                type="button"
                onClick={() => setPlacingBallType(bt)}
                className={`flex-shrink-0 w-9 h-9 rounded-xl flex items-center justify-center border transition-all ${
                  active
                    ? 'bg-emerald-500/30 border-emerald-300 scale-105'
                    : 'bg-zinc-900/80 border-white/10'
                }`}
              >
                <span
                  className="w-6 h-6 rounded-full border border-white/40 text-[10px] font-extrabold flex items-center justify-center shadow"
                  style={{
                    backgroundColor: meta.isCue ? '#f8fafc' : meta.color,
                    color: meta.isCue || bt === '1' || bt === '9' ? '#111' : '#fff',
                  }}
                >
                  {meta.isCue ? 'C' : getBallLabel(bt)}
                </span>
              </button>
            );
          })}
          {arTargets.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setArTargets([]);
                arTargetsRef.current = [];
                memoryRef.current.clear();
              }}
              aria-label="Clear virtual balls"
              className="flex-shrink-0 w-9 h-9 rounded-xl bg-rose-500/20 border border-rose-400/40 text-rose-300 flex items-center justify-center"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* Compact Pop-Over 2: Instant Drill Selector */}
      {drillPickerOpen && (
        <div className="px-2 py-1.5 rounded-2xl bg-zinc-950/90 border border-amber-400/40 backdrop-blur-xl shadow-2xl flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {BUILT_IN_DRILLS.map((d) => {
            const active = arDrill?.id === d.id;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => handleLoadDrillInAr(d)}
                className={`flex-shrink-0 h-8 px-3 rounded-xl text-xs font-bold border whitespace-nowrap ${
                  active
                    ? 'bg-amber-400 text-zinc-950 border-amber-200'
                    : 'bg-zinc-900 text-zinc-200 border-white/10 hover:bg-zinc-800'
                }`}
              >
                {d.name}
              </button>
            );
          })}
        </div>
      )}

      {/* Snapshot Confirmation Strip (appears immediately after tapping Snapshot!) */}
      {pendingSnapshot && (
        <div className="p-2.5 rounded-2xl bg-zinc-950/95 border border-sky-400/50 backdrop-blur-xl shadow-2xl flex items-center justify-between gap-2">
          <div className="text-xs font-bold text-white pl-1">
            {pendingSnapshot.balls.length} balls captured
          </div>
          <div className="flex items-center gap-1.5">
            {arDrill && (
              <button
                type="button"
                onClick={() => handleCommitSnapshot('grade-drill')}
                className="h-8 px-3 rounded-xl bg-amber-400 text-zinc-950 text-xs font-bold"
              >
                Grade Drill
              </button>
            )}
            <button
              type="button"
              onClick={() => handleCommitSnapshot('append-frame')}
              className="h-8 px-2.5 rounded-xl bg-sky-500/25 border border-sky-400/50 text-sky-200 text-xs font-bold flex items-center gap-1"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>+ Shot</span>
            </button>
            <button
              type="button"
              onClick={() => handleCommitSnapshot('replace')}
              className="h-8 px-3 rounded-xl bg-emerald-500 text-zinc-950 text-xs font-bold"
            >
              Open Virtual
            </button>
            <button
              type="button"
              onClick={() => setPendingSnapshot(null)}
              aria-label="Cancel snapshot"
              className="w-8 h-8 rounded-xl bg-white/10 text-zinc-300 flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Simulator Quick Controls (only shown in desktop simulator mode) */}
      {engine === 'sim' && (
        <div className="px-3 py-1.5 rounded-2xl bg-zinc-950/88 border border-white/12 backdrop-blur-xl flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-2">
            <input
              type="range"
              aria-label="Walk Angle"
              min={-50}
              max={50}
              value={simAzimuthDeg}
              onChange={(e) => setSimAzimuthDeg(Number(e.target.value))}
              className="w-20 accent-sky-400"
            />
            <input
              type="range"
              aria-label="Tilt"
              min={24}
              max={64}
              value={simElevationDeg}
              onChange={(e) => setSimElevationDeg(Number(e.target.value))}
              className="w-20 accent-sky-400"
            />
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                const target = arTargets.find(
                  (t) =>
                    !verificationRef.current?.balls.some(
                      (vb) => vb.ballId === t.id && vb.status === 'locked'
                    )
                );
                if (!target) return;
                const simId = `sim-${target.id}`;
                setSimBalls((prev) =>
                  prev.map((b) => (b.id === simId ? { ...b, u: target.u, v: target.v } : b))
                );
              }}
              className="h-7 px-2.5 rounded-lg bg-emerald-500/25 border border-emerald-400/40 text-emerald-200 font-bold"
            >
              Spot Next
            </button>
            <button
              type="button"
              onClick={() => {
                memoryRef.current.clear();
                setSimBalls(createInitialSimPhysicalBalls(arTargets, tableSizeId));
              }}
              aria-label="Scatter"
              className="w-7 h-7 rounded-lg bg-white/10 text-zinc-200 flex items-center justify-center"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main 4-Button Magic Bar (Zero Reading!) */}
      <div className="p-1.5 rounded-2xl bg-zinc-950/88 border border-white/15 backdrop-blur-xl shadow-2xl flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => {
            setDrillPickerOpen(false);
            setPlacingBallType((prev) => (prev ? null : 'cue'));
          }}
          className={`flex-1 h-10 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
            placingBallType
              ? 'bg-emerald-500 text-zinc-950'
              : 'bg-white/8 text-zinc-100 hover:bg-white/15'
          }`}
        >
          <PlusCircle className="w-4 h-4" />
          <span>+ Ball</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setPlacingBallType(null);
            setDrillPickerOpen((v) => !v);
          }}
          className={`flex-1 h-10 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
            drillPickerOpen || arDrill
              ? 'bg-amber-400 text-zinc-950'
              : 'bg-white/8 text-zinc-100 hover:bg-white/15'
          }`}
        >
          <Target className="w-4 h-4" />
          <span>Drill</span>
        </button>

        <button
          type="button"
          data-testid="ar-snapshot-btn"
          onClick={handleTriggerSnapshot}
          className={`flex-1 h-10 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
            intent === 'capture'
              ? 'bg-sky-500 text-zinc-950 shadow-lg'
              : 'bg-sky-500/20 border border-sky-400/40 text-sky-200 hover:bg-sky-500/30'
          }`}
        >
          <Camera className="w-4 h-4" />
          <span>Snapshot</span>
        </button>

        <button
          type="button"
          onClick={() => setShowGuides((v) => !v)}
          aria-label="Toggle 3D guides"
          className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${
            showGuides
              ? 'bg-white/15 text-sky-300'
              : 'bg-white/5 text-zinc-500'
          }`}
        >
          {showGuides ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );

  // Guard unused feature flag constant cleanly
  void ENABLE_CARD_SCALE_CHECK;

  return (
    <>
      {/* Eagerly mounted hidden video for instant iOS/Camera fallback */}
      <video ref={videoRef} playsInline muted className="hidden" />

      {/* EAGERLY MOUNTED WEBXR DOM OVERLAY ROOT (hidden until engine === 'webxr' so requestSession starts on 1st click!) */}
      <div
        ref={xrOverlayRootRef}
        onPointerDown={handleWebXrTapSurface}
        className={`fixed inset-0 z-[70] flex flex-col justify-between select-none ${
          open && engine === 'webxr' ? 'pointer-events-auto' : 'hidden pointer-events-none'
        }`}
      >
        <canvas
          ref={xrOverlayCanvasRef}
          className="absolute inset-0 w-full h-full pointer-events-none"
        />

        {/* Minimal Floating Top Pill */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="relative z-10 px-3 pt-[max(0.6rem,env(safe-area-inset-top))] flex items-center justify-between gap-2"
        >
          <div className="px-3 py-1.5 rounded-2xl bg-zinc-950/80 border border-white/15 backdrop-blur-xl flex items-center gap-2 text-xs font-bold text-white shadow-xl">
            <ScanEye className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            <span>
              {xrState.phase === 'scanning'
                ? xrState.autoLockCandidate
                  ? 'Table Found!'
                  : 'Point at table…'
                : xrState.phase === 'anchor-2'
                ? 'Tap 2nd corner'
                : totalTargets > 0
                ? allLocked
                  ? `All ${totalTargets} Locked ✓`
                  : `${lockedCount}/${totalTargets} Spotted`
                : `${TABLE_SIZES[xrState.tableFrame?.tableSizeId ?? tableSizeId].shortLabel} Mapped ✓`}
            </span>
            {xrState.phase === 'locked' && (
              <button
                type="button"
                onClick={cycleTolerance}
                className="px-1.5 py-0.5 rounded-lg bg-white/10 text-[10px] text-emerald-300"
              >
                {AR_TOLERANCES[toleranceId].shortLabel}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {xrState.phase === 'locked' && (
              <>
                <button
                  type="button"
                  onClick={() => xrSessionRef.current?.flipTableSide()}
                  aria-label="Flip table side"
                  className="w-9 h-9 rounded-2xl bg-zinc-950/80 border border-white/15 text-zinc-200 flex items-center justify-center backdrop-blur-xl"
                >
                  <FlipHorizontal2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => xrSessionRef.current?.resetAnchors()}
                  aria-label="Re-map table"
                  className="w-9 h-9 rounded-2xl bg-zinc-950/80 border border-white/15 text-amber-300 flex items-center justify-center backdrop-blur-xl"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={closeAll}
              aria-label="Exit AR"
              className="w-9 h-9 rounded-2xl bg-zinc-950/85 border border-white/20 text-white flex items-center justify-center backdrop-blur-xl"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Transient status toast inside WebXR */}
        {statusBanner && (
          <div className="relative z-10 self-center px-3.5 py-1.5 rounded-full bg-zinc-950/90 border border-emerald-400/45 text-xs font-bold text-emerald-200 shadow-2xl">
            {statusBanner}
          </div>
        )}

        {/* Bottom Area: Auto-Lock / 2-Corner Pin OR Magic 4-Button Action Bar */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="relative z-10 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        >
          {xrState.phase !== 'locked' ? (
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                disabled={!xrState.hasReticleHit && !xrState.autoLockCandidate}
                onClick={() => xrSessionRef.current?.pinCornerOrLock()}
                className="h-12 px-7 rounded-2xl bg-emerald-500 disabled:bg-zinc-800/90 text-zinc-950 disabled:text-zinc-400 font-bold text-sm shadow-2xl flex items-center gap-2"
              >
                <Crosshair className="w-4 h-4" />
                <span>
                  {xrState.autoLockCandidate
                    ? 'Lock Table ✓'
                    : xrState.phase === 'anchor-2'
                    ? 'Pin Corner 2'
                    : xrState.hasReticleHit
                    ? 'Pin Corner 1'
                    : 'Scanning surface…'}
                </span>
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {/* If camera-access wasn't exposed on older Android, keep tiny 1-tap manual check chips */}
              {!xrState.hasCameraAccess && arTargets.length > 0 && (
                <div className="flex items-center justify-center gap-1.5 overflow-x-auto">
                  {arTargets.map((b) => {
                    const done = xrManualSpotted.has(b.id);
                    const meta = BALL_META[b.ballType];
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => {
                          setXrManualSpotted((prev) => {
                            const next = new Set(prev);
                            if (next.has(b.id)) next.delete(b.id);
                            else next.add(b.id);
                            return next;
                          });
                        }}
                        className={`h-7 px-2.5 rounded-full text-[11px] font-bold border flex items-center gap-1 ${
                          done
                            ? 'bg-emerald-500 text-zinc-950 border-emerald-300'
                            : 'bg-zinc-950/85 text-white border-white/15'
                        }`}
                      >
                        <span>{meta.isCue ? 'Cue' : getBallLabel(b.ballType)}</span>
                        {done && <CheckCircle2 className="w-3 h-3" />}
                      </button>
                    );
                  })}
                </div>
              )}
              {renderLockedActionBar()}
            </div>
          )}
        </div>
      </div>

      {/* FULL-SCREEN LIVE CAMERA (iOS / Non-WebXR) OR INTERACTIVE 3D SIMULATOR */}
      {open && (engine === 'camera' || engine === 'sim') && (
        <div
          className="fixed inset-0 z-[70] bg-zinc-950 flex flex-col select-none"
          role="dialog"
          aria-modal="true"
          aria-label="Live AR Table"
        >
          {/* Full-Bleed Edge-to-Edge Live Camera Canvas! */}
          <canvas
            ref={stageCanvasRef}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            onPointerCancel={handleStagePointerUp}
            className="absolute inset-0 w-full h-full object-cover touch-none"
          />

          {/* Floating Minimal Top Bar */}
          <div className="relative z-10 px-3 pt-[max(0.6rem,env(safe-area-inset-top))] flex items-center justify-between gap-2 pointer-events-none">
            <div className="pointer-events-auto px-3 py-1.5 rounded-2xl bg-zinc-950/80 border border-white/15 backdrop-blur-xl flex items-center gap-2 text-xs font-bold text-white shadow-xl">
              <ScanEye className="w-4 h-4 text-emerald-400" />
              <span>
                {!isLocked
                  ? 'Point at table…'
                  : totalTargets > 0
                  ? allLocked
                    ? `All ${totalTargets} Locked ✓`
                    : `${lockedCount}/${totalTargets} Spotted`
                  : engine === 'sim'
                  ? '3D AR Sim'
                  : `${TABLE_SIZES[tableSizeId].shortLabel} Locked ✓`}
              </span>
              {isLocked && (
                <button
                  type="button"
                  onClick={cycleTolerance}
                  className="px-1.5 py-0.5 rounded-lg bg-white/10 text-[10px] text-emerald-300"
                >
                  {AR_TOLERANCES[toleranceId].shortLabel}
                </button>
              )}
            </div>

            <div className="pointer-events-auto flex items-center gap-1.5">
              {engine === 'camera' && (
                <>
                  <button
                    type="button"
                    onClick={() => setAdjustingCorners((v) => !v)}
                    aria-label="Adjust corners"
                    className={`w-9 h-9 rounded-2xl border flex items-center justify-center backdrop-blur-xl ${
                      adjustingCorners
                        ? 'bg-sky-500 text-zinc-950 border-sky-300'
                        : 'bg-zinc-950/80 text-zinc-200 border-white/15'
                    }`}
                  >
                    <Move className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCornersLocked((v) => !v)}
                    aria-label="Freeze camera lock"
                    className={`w-9 h-9 rounded-2xl border flex items-center justify-center backdrop-blur-xl ${
                      cornersLocked
                        ? 'bg-amber-400 text-zinc-950 border-amber-200'
                        : 'bg-zinc-950/80 text-zinc-200 border-white/15'
                    }`}
                  >
                    {cornersLocked ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      cornersRef.current = null;
                      consecutiveJumpsRef.current = 0;
                      setCornersLocked(false);
                      setAdjustingCorners(false);
                      setTableMapped(false);
                    }}
                    aria-label="Re-scan table"
                    className="w-9 h-9 rounded-2xl bg-zinc-950/80 border border-white/15 text-zinc-200 flex items-center justify-center backdrop-blur-xl"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => startSimFallback(arTargets)}
                    title="Switch to 3D Simulator"
                    aria-label="3D Simulator"
                    className="w-9 h-9 rounded-2xl bg-zinc-950/80 border border-white/15 text-amber-300 flex items-center justify-center backdrop-blur-xl"
                  >
                    <Play className="w-4 h-4" />
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={closeAll}
                aria-label="Exit AR"
                className="w-9 h-9 rounded-2xl bg-zinc-950/85 border border-white/20 text-white flex items-center justify-center backdrop-blur-xl"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {statusBanner && (
            <div className="relative z-10 mt-2 self-center px-3.5 py-1.5 rounded-full bg-zinc-950/90 border border-emerald-400/45 text-xs font-bold text-emerald-200 shadow-2xl">
              {statusBanner}
            </div>
          )}

          {/* Bottom Magic Action Bar */}
          <div className="relative z-10 mt-auto px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pointer-events-none">
            {renderLockedActionBar()}
          </div>
        </div>
      )}
    </>
  );
});

export default ArSpotterModal;
