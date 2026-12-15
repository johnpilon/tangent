import DiamondGuide from './DiamondGuide';
import { freeBall, groupOf, rackBalls, reviewScan } from '@/lib/game';
import type { Game } from '@/types/tangent';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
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
  Flashlight,
  Footprints,
  Image as ImageIcon,
  ChevronDown,
  Layers,
  Move,
  Play,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  ScanEye,
  Sun,
  Target,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import CueIcon from '@/components/CueIcon';
import Ball from './Ball';
import BallRack from './BallRack';
import { resolveBallPlaceFelt } from '@/lib/ball-placement';
import { drawSpot } from '@/lib/ar-target';
import type {
  Annotation,
  BallStyleId,
  BallType,
  ClothColorId,
  Drill,
  PlacedBall,
  TableSizeId,
} from '@/types/tangent';
import { BALL_META, getBallLabel, TABLE_SIZES } from '@/lib/table-spec';
import { BUILT_IN_DRILLS } from '@/lib/drills';
import ShotStepper from './ShotStepper';
import { LevelPips, MiniTablePreview } from './StudioDrawer';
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
  solveTablePoseAutoOrient,
  solveTablePoseFromCorners,
  unprojectPixelToHeight,
  type TableCameraPose,
  type TableCornerKind,
  halfTurnCorners,
} from '@/lib/ar-pose';
import {
  alignCornerLabels,
  applyCameraSetting,
  cameraResolution,
  cameraStep,
  cameraViewAspect,
  coverSourceRect,
  DIGITAL_ZOOM_RANGE,
  NO_CAMERA_CAPABILITIES,
  readCameraCapabilities,
  requestCameraResolution,
  requestNativeCameraFrame,
  scaleQuad,
  snapCornerToDetected,
  type CameraCapabilities,
  type CameraSettings,
} from '@/lib/ar-camera';
import {
  AR_TOLERANCES,
  createInitialSimPhysicalBalls,
  detectBallsInCameraFrame,
  renderSimulatedArCameraFrame,
  snapshotTableFromCameraPixels,
  trackCameraBalls,
  type CameraBallTrack,
  type ArFrameVerificationResult,
  type BallSpotVerification,
  type ArToleranceId,
  type BallSpotTrackMemory,
  type SimPhysicalBall,
  layoutFitsBetterHalfTurned,
  measureBallHighlights,
  measureClothExposure,
  verifyTargetsByDetection,
} from '@/lib/ar-spotter';
import {
  checkWebXrArSupport,
  startWebXrArSession,
  type WebXrSessionHandle,
  type WebXrSessionState,
} from '@/lib/webxr-ar';
import { playArLockChime, playArProximityTick, playArWrongBallTone } from '@/lib/pool-audio';
import { BACK_PRIORITY, useBackDismiss } from '@/lib/back-stack';
import type { ArEntryIntent } from './RadialNavWheel';

/** Feature flag: hide wallet-card scale sanity tool from main AR UI for simplicity */
const ENABLE_CARD_SCALE_CHECK = false;

type ArEngine = 'idle' | 'webxr' | 'camera' | 'sim';


export interface ArSnapshotImport {
  balls: PlacedBall[];
  warpedPhotoUrl: string;
  detectedClothColor: ClothColorId;
  mode: 'replace' | 'append-frame' | 'grade-drill' | 'simulate';
  drill?: Drill | null;
}

export interface ArSpotterHandle {
  /** Must be called directly inside a user click event so Android WebXR starts in 1 tap! */
  launch: (intent: ArEntryIntent) => void;
}

interface ArSpotterModalProps {
  game: Game;
  ballStyleId: BallStyleId;
  balls: readonly PlacedBall[];
  annotations: readonly Annotation[];
  tableSizeId: TableSizeId;
  clothColorId: ClothColorId;
  activeDrill: Drill | null;
  activeDrillStepIndex?: number;
  onBack: (intent: ArEntryIntent) => void;
  onImportSnapshot: (payload: ArSnapshotImport) => void;
  onSelectDrillFromAr?: (drill: Drill, stepIndex?: number) => void;
  onSyncVirtualBalls?: (balls: PlacedBall[]) => void;
  onOpenPhotoScanner?: () => void;
}

type PendingSnapshot = NonNullable<ReturnType<typeof snapshotTableFromCameraPixels>>;
type SnapshotBall = PendingSnapshot['balls'][number];

type TableStatus = 'searching' | 'clipped' | 'low-angle' | 'locked';

/** Drills in the order the Library lists them, bucketed by category for the in-camera picker */
const AR_DRILL_GROUPS: Array<{ category: Drill['category']; drills: Drill[] }> = [];
for (const d of BUILT_IN_DRILLS) {
  const group = AR_DRILL_GROUPS.find((g) => g.category === d.category);
  if (group) group.drills.push(d);
  else AR_DRILL_GROUPS.push({ category: d.category, drills: [d] });
}

/**
 * The stage is laid out in a small fixed size (the vision works at it too) and drawn on a canvas
 * backed by `data-scale` times as many pixels each way, which is what keeps the camera picture
 * sharp. This is the layout size: the one corners, balls and taps are measured in.
 */
function stageLogicalSize(canvas: HTMLCanvasElement): { w: number; h: number } {
  const scale = Number(canvas.dataset.scale) || 1;
  return { w: canvas.width / scale, h: canvas.height / scale };
}

function SnapshotBallPicker({ ball, balls, types, poolSet, frame, center, radius, onChoose, onClose, onRemove }: {
  ball: SnapshotBall;
  balls: SnapshotBall[];
  types: BallType[];
  poolSet: PendingSnapshot['poolSet'];
  frame: FrozenFrame;
  center: ImagePoint;
  radius: number;
  onChoose: (type: BallType) => void;
  onClose: () => void;
  onRemove: () => void;
}) {
  const preview = useRef<HTMLCanvasElement>(null);
  const x = center.x * frame.k;
  const y = center.y * frame.k;
  useLayoutEffect(() => {
    const r = radius * frame.k * 1.45;
    preview.current?.getContext('2d')?.drawImage(frame.canvas, x - r, y - r, 2 * r, 2 * r, 0, 0, 120, 120);
  }, [frame, radius, x, y]);

  // Keep the full grid opposite the chosen ball. Nothing moves under the user's finger.
  return (
    <div className={`fixed inset-0 z-30 flex p-3 bg-black/25 portrait:justify-center landscape:items-center
      ${x < frame.w / 2 ? 'landscape:justify-end' : 'landscape:justify-start'}
      ${y < frame.h / 2 ? 'portrait:items-end' : 'portrait:items-start'}`}>
      <button type="button" aria-label="Dismiss ball editor" className="absolute inset-0" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label="Edit ball"
        className="relative max-h-full overflow-y-auto overscroll-contain rounded-2xl border border-white/25 bg-zinc-950/95 p-2.5 text-white shadow-2xl">
        <div className="mb-2 flex items-center gap-2">
          <canvas ref={preview} width={120} height={120} aria-label="Captured ball" className="w-12 h-12 rounded-xl" />
          <div className="flex-1 text-sm font-bold">
            {ball.needsReview ? 'Which ball?' : 'Change ball'}
            <div className="text-[11px] font-medium text-zinc-300">↔ swaps labels</div>
          </div>
          <button type="button" onClick={onRemove} aria-label="Remove this ball" className="grid h-10 w-9 place-items-center text-rose-300"><Trash2 className="h-4 w-4" /></button>
          <button type="button" onClick={onClose} aria-label="Close ball choices" className="grid h-10 w-9 place-items-center"><X className="h-5 w-5" /></button>
        </div>
        <div className="grid grid-cols-4 gap-1">
          {types.map(bt => {
            const swap = bt !== 'red' && balls.some(b => b.id !== ball.id && b.ballType === bt);
            const name = bt === 'cue' ? 'cue ball' : `${getBallLabel(bt)} ball`;
            const current = bt === ball.ballType;
            const suggested = ball.alternatives?.includes(bt);
            return (
              <button key={bt} type="button" onClick={() => onChoose(bt)}
                aria-label={swap ? `Swap labels with ${name}` : `Use ${name}`}
                aria-pressed={current}
                className={`relative grid h-12 min-w-12 place-items-center rounded-xl border active:bg-white/25 ${current ? 'border-white bg-white/20' : suggested ? 'border-amber-300 bg-amber-300/15' : 'border-white/10 bg-white/5'}`}>
                <svg width="36" height="36" viewBox="-16 -16 32 32" aria-hidden="true">
                  <Ball ballType={bt} radius={15} ballStyle={poolSet === 'tv' ? 'tv-pro' : 'classic'} showShadow={false} />
                </svg>
                {swap && <span aria-hidden="true" className="absolute right-0 bottom-0 rounded bg-zinc-950 px-0.5 text-[10px] leading-tight">↔</span>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** 0 (far) .. 1 (on the spot) for the homing beacon's colour and beep rate */
function homingCloseness(errorMm: number): number {
  return 1 - Math.min(1, errorMm / 900);
}

/** Wrong-ball alert sound + buzz at most this often per ball */
const WRONG_BALL_ALERT_MS = 1800;

/** A still frame held on screen while the user confirms (or corrects) what was captured */
interface FrozenFrame {
  canvas: HTMLCanvasElement;
  pixels: Uint8ClampedArray;
  w: number;
  h: number;
  /** Frozen-frame pixels per live-canvas pixel */
  k: number;
  /** Corners the detector found on this still (frozen-frame pixels), for pocket snapping */
  detected: QuadCorners | null;
}

/** Draggable pocket-corner handles joined by a dashed outline of where the cloth ends. */
function drawCornerHandles(ctx: CanvasRenderingContext2D, corners: QuadCorners) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(corners[0].x, corners[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x, corners[i].y);
  ctx.closePath();
  ctx.setLineDash([5, 5]);
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.setLineDash([]);
  for (let i = 0; i < 4; i++) {
    const c = corners[i];
    ctx.beginPath();
    ctx.arc(c.x, c.y, 15, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(14,165,233,0.28)';
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c.x, c.y, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
  ctx.restore();
}

const ArSpotterModal = forwardRef<ArSpotterHandle, ArSpotterModalProps>(function ArSpotterModal(
  {
    balls,
    annotations,
    game,
    ballStyleId,
    tableSizeId,
    clothColorId,
    activeDrill,
    activeDrillStepIndex,
    onImportSnapshot,
    onBack,
    onSelectDrillFromAr,
    onSyncVirtualBalls,
    onOpenPhotoScanner,
  },
  ref
) {
  const fixTypes = useMemo(() => rackBalls(game), [game]);
  const [open, setOpen] = useState(false);
  const [intent, setIntent] = useState<ArEntryIntent>('spot');
  const [engine, setEngine] = useState<ArEngine>('idle');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [webXrSupported, setWebXrSupported] = useState(false);

  // Target virtual balls being projected onto the real table (can be edited live via + Ball or Drill!)
  const [arTargets, setArTargets] = useState<PlacedBall[]>([]);
  const [arAnnotations, setArAnnotations] = useState<Annotation[]>([]);
  const [arDrill, setArDrill] = useState<Drill | null>(null);

  const [toleranceId, setToleranceId] = useState<ArToleranceId>('easy');
  const [showMap, setShowMap] = useState(false);
  const [showGuides, setShowGuides] = useState(true);
  const [placingBallType, setPlacingBallType] = useState<BallType | null>(null);
  const [drillPickerOpen, setDrillPickerOpen] = useState(false);
  /** Which shot of the loaded drill is being set up, and which drill the picker has unfolded */
  const [arDrillStep, setArDrillStep] = useState(0);
  const [expandedDrillId, setExpandedDrillId] = useState<string | null>(null);
  const [pendingSnapshot, setPendingSnapshot] = useState<PendingSnapshot | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // Vision lock + freeze-frame capture + phone camera controls
  const [tableStatus, setTableStatus] = useState<TableStatus>('searching');
  const [frozen, setFrozen] = useState(false);
  /** Ball on the frozen snapshot currently being renamed / removed */
  const [fixBallId, setFixBallId] = useState<string | null>(null);
  const fixBallIdRef = useRef<string | null>(null);
  /**
   * Corrections made by hand on the frozen still, by where they sit in the picture: balls that
   * were renamed, moved or added (by id) and the spots a ball was removed from. Moving a corner
   * re-reads the still, and these have to survive that.
   */
  const handEdits = useRef({ kept: new Map<string, ImagePoint>(), removed: [] as ImagePoint[] });
  const draggedMarker = useRef(false);
  fixBallIdRef.current = fixBallId;
  const reviewGesture = useRef<{
    pointerId: number;
    ball: SnapshotBall | null;
    startX: number;
    startY: number;
    offset: ImagePoint;
    moved: boolean;
  } | null>(null);
  const [camPanelOpen, setCamPanelOpen] = useState(false);
  const [lenses, setLenses] = useState<MediaDeviceInfo[]>([]);
  const [lensId, setLensId] = useState('');
  const videoAspect = useRef(0);
  const [camCaps, setCamCaps] = useState<CameraCapabilities>(NO_CAMERA_CAPABILITIES);
  const [camSettings, setCamSettings] = useState<CameraSettings>({
    zoom: 1,
    exposure: 0,
    temperature: null,
    torch: false,
  });
  const [softBrightness, setSoftBrightness] = useState(1);
  /** Lighting follows the table automatically until the user moves the slider */
  const [autoLight, setAutoLight] = useState(true);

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
  const frozenRef = useRef<FrozenFrame | null>(null);
  /** What the tracked corners mark: the cloth outline (camera) or the exact bed (simulator) */
  const cornerKindRef = useRef<TableCornerKind>('cloth-edge');
  const clothHintRef = useRef<[number, number, number] | null>(null);
  const lostTicksRef = useRef(0);
  const tableStatusRef = useRef<TableStatus>('searching');
  const pendingSnapshotRef = useRef<PendingSnapshot | null>(null);
  const digitalZoomRef = useRef(1);
  const softBrightnessRef = useRef(1);
  const autoLightRef = useRef(true);
  const camCapsRef = useRef<CameraCapabilities>(NO_CAMERA_CAPABILITIES);
  const camSettingsRef = useRef<CameraSettings>(camSettings);
  const lastAutoLightAtRef = useRef(0);
  const lastFlipCheckRef = useRef(0);
  const cvCostMsRef = useRef(0);
  /** Set once the 4K stream proved too much for this phone and was dropped back to Full HD */
  const steppedDownRef = useRef(false);
  /** Follow the moving ball with a direction arrow and proximity beeps. */
  const homingRef = useRef<{
    activeId: string | null;
    anchor: Map<string, { u: number; v: number }>;
    movingUntil: Map<string, number>;
    lastTickAt: number;
  }>({ activeId: null, anchor: new Map(), movingUntil: new Map(), lastTickAt: 0 });
  /** Last wrong-ball alert per target, so the tone and buzz don't nag */
  const wrongAlertAtRef = useRef<Map<string, number>>(new Map());
  /** Temporal detection tracks: require 2+ consistent frames before triggering homing / alerts */
  const stableTracksRef = useRef<CameraBallTrack[]>([]);
  const activeCornerIdxRef = useRef<number | null>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ startDist: number; startZoom: number; lastAt: number } | null>(null);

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
  activeCornerIdxRef.current = activeCornerIdx;
  simBallsRef.current = simBalls;
  simAzRef.current = simAzimuthDeg;
  simElRef.current = simElevationDeg;
  cornersLockedRef.current = cornersLocked;
  adjustingCornersRef.current = adjustingCorners;
  showGuidesRef.current = showGuides;
  toleranceRef.current = toleranceId;
  xrManualSpottedRef.current = xrManualSpotted;
  webXrSupportedRef.current = webXrSupported;
  pendingSnapshotRef.current = pendingSnapshot;
  softBrightnessRef.current = softBrightness;
  autoLightRef.current = autoLight;
  camCapsRef.current = camCaps;
  camSettingsRef.current = camSettings;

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

  // Only the latest launch may attach a stream or change the visible view.
  const attemptRef = useRef(0);

  const closeAll = useCallback(() => {
    attemptRef.current++;
    stopCameraStream();
    if (xrSessionRef.current) {
      xrSessionRef.current.stop();
      xrSessionRef.current = null;
    }
    setOpen(false);
    setEngine('idle');
    setCameraError(null);
    setStatusBanner(null);
    setShowMap(false);
    pointersRef.current.clear();
    pinchRef.current = null;
    targetGesture.current = null;
    setActiveCornerIdx(null);
    setPlacingBallType(null);
    setDrillPickerOpen(false);
    setPendingSnapshot(null);
    setFixBallId(null);
    reviewGesture.current = null;
    setAdjustingCorners(false);
    setCornersLocked(false);
    setTableMapped(false);
    setVerification(null);
    memoryRef.current.clear();
    stableTracksRef.current = [];
    cornersRef.current = null;
    poseRef.current = null;
    consecutiveJumpsRef.current = 0;
    frozenRef.current = null;
    setFrozen(false);
    setCamPanelOpen(false);
    verificationRef.current = null;
    tableStatusRef.current = 'searching';
    setTableStatus('searching');
  }, [stopCameraStream]);

  useEffect(() => {
    return () => {
      attemptRef.current++;
      stopCameraStream();
      xrSessionRef.current?.stop();
    };
  }, [stopCameraStream]);

  const startSimFallback = useCallback(
    (targets: PlacedBall[]) => {
      attemptRef.current++;
      stopCameraStream();
      memoryRef.current.clear();
      setVerification(null);
      cornerKindRef.current = 'bed';
      frozenRef.current = null;
      setFrozen(false);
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

  const startCamera = useCallback(
    async (deviceId?: string) => {
      const id = ++attemptRef.current;
      setEngine('idle');
      setCameraError(null);
      setCamPanelOpen(false);
      stopCameraStream();
      setLensId('');
      setLenses([]);
      videoAspect.current = 0;
      lastCamFrameRef.current = null;
      clothHintRef.current = null;
      memoryRef.current.clear();
      stableTracksRef.current = [];
      cornersRef.current = null;
      poseRef.current = null;
      consecutiveJumpsRef.current = 0;
      setVerification(null);
      verificationRef.current = null;
      setTableMapped(false);
      setCornersLocked(false);
      setAdjustingCorners(false);
      frozenRef.current = null;
      setFrozen(false);
      cornerKindRef.current = 'cloth-edge';
      lostTicksRef.current = 0;
      tableStatusRef.current = 'searching';
      setTableStatus('searching');

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError('Live camera access is unavailable in this browser.');
        return;
      }

      try {
        // Full-HD stream: the live view tracks on a small copy, snapshots read the full frame
        const connect = (id?: string) => navigator.mediaDevices.getUserMedia({
          video: {
            ...(id ? { deviceId: { exact: id } } : { facingMode: { ideal: 'environment' } }),
            ...cameraResolution(1920, 1080),
          },
          audio: false,
        });
        const stream = await connect(deviceId).catch(async (error) => {
          if (attemptRef.current !== id) throw error;
          // A just-closed camera or AR session can still be releasing the lens.
          if (error.name === 'NotReadableError' || error.name === 'AbortError') {
            await new Promise(resolve => setTimeout(resolve, 350));
            if (attemptRef.current !== id) throw error;
            return connect(deviceId);
          }
          if (!deviceId || error.name === 'NotAllowedError') throw error;
          flashStatus('Lens unavailable. Using the default camera.');
          return connect();
        });
        if (attemptRef.current !== id) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        const video = videoRef.current;
        if (!video || !track || track.readyState === 'ended') throw new Error('No camera track');
        track.addEventListener('ended', () => {
          if (streamRef.current !== stream || frozenRef.current) return;
          attemptRef.current++;
          stopCameraStream();
          setEngine('idle');
          setCameraError('The camera disconnected. Try reconnecting.');
        }, { once: true });
        video.srcObject = stream;
        await video.play();
        if (attemptRef.current !== id) return;
        setLensId(track.getSettings?.().deviceId ?? '');
        // Some phones expose ultra-wide as a separate video input, even with a 1× zoom floor.
        void navigator.mediaDevices.enumerateDevices?.().then(devices => {
          if (streamRef.current === stream) setLenses(devices.filter(d => d.kind === 'videoinput' && d.deviceId));
        }).catch(() => {});
        // The snapshot is read from the stream at full size, so ask this lens for its sharpest
        // picture. The live view starts at once and simply gets sharper when the camera switches.
        steppedDownRef.current = false;
        void requestCameraResolution(track, 3840, 2160);
        const { capabilities, settings } = readCameraCapabilities(track);
        setCamCaps(capabilities);
        setCamSettings(settings);
        digitalZoomRef.current = 1;
        setSoftBrightness(1);
        setAutoLight(true);
        setEngine('camera');
      } catch (error) {
        if (attemptRef.current !== id) return;
        stopCameraStream();
        const name = error instanceof Error ? error.name : '';
        setCameraError(name === 'NotAllowedError'
          ? 'Allow camera access for Tangent in your browser settings, then try again.'
          : name === 'NotReadableError'
          ? 'The camera is busy. Close any other app using it and try again.'
          : 'The camera couldn’t start. Try again or use another option below.');
      }
    },
    [flashStatus, stopCameraStream]
  );

  // Place targets in a world coordinate system. Only a camera scan needs the lens controls.
  const startWalkUp = useCallback(() => {
    if (!xrOverlayRootRef.current || !xrOverlayCanvasRef.current) {
      void startCamera();
      return;
    }
    const launchId = ++attemptRef.current;
    let sawFrame = false;
    stopCameraStream();
    frozenRef.current = null;
    setFrozen(false);
    setPendingSnapshot(null);
    setCamPanelOpen(false);
    setEngine('webxr');
    setXrState({
      phase: 'idle', hasReticleHit: false, hasCameraAccess: false, autoLockCandidate: false,
      anchor1: null, anchor2: null, tableFrame: null, verification: null, error: null,
    });
    startWebXrArSession({
      overlayRoot: xrOverlayRootRef.current,
      overlayCanvas: xrOverlayCanvasRef.current,
      tableSizeId,
      ballStyleId,
      toleranceId: toleranceRef.current,
      getTargets: () => arTargetsRef.current,
      getAnnotations: () => arAnnotationsRef.current,
      getShowGuides: () => showGuidesRef.current,
      getManualSpottedIds: () => xrManualSpottedRef.current,
      onStateChange: (next) => {
        if (attemptRef.current !== launchId) return;
        if (next.phase !== 'idle') sawFrame = true;
        setXrState(next);
      },
      onSessionEnd: () => {
        if (attemptRef.current !== launchId) return;
        xrSessionRef.current = null;
        if (sawFrame) closeAll();
        else void startCamera();
      },
    })
      .then((handle) => {
        if (attemptRef.current !== launchId) void handle.stop();
        else xrSessionRef.current = handle;
      })
      .catch(() => {
        if (attemptRef.current === launchId) void startCamera();
      });
  }, [ballStyleId, closeAll, startCamera, stopCameraStream, tableSizeId]);

  const leaveWalkUp = useCallback(async () => {
    const session = xrSessionRef.current;
    const switchId = ++attemptRef.current;
    setEngine('idle');
    xrSessionRef.current = null;
    try {
      await session?.stop();
    } catch {
      // already ended
    }
    if (attemptRef.current === switchId) await startCamera();
  }, [startCamera]);

  // Prepare initial balls/annotations for chosen intent and launch BEST AR engine IMMEDIATELY!
  const launch = useCallback(
    (nextIntent: ArEntryIntent) => {
      if (open) return;
      setShowMap(false);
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
        const step =
          (activeDrill ? drillToUse.steps[activeDrillStepIndex ?? 0] : undefined) ??
          drillToUse.steps[0];
        initialDrill = drillToUse;
        initialTargets = step.balls.map((b) => ({ ...b }));
        initialAnns = [...step.guideAnnotations];
        const stepIdx = Math.max(0, drillToUse.steps.indexOf(step));
        setArDrillStep(stepIdx);
        setExpandedDrillId(drillToUse.id);
        onSelectDrillFromAr?.(drillToUse, stepIdx);
      } else if (nextIntent === 'capture' || nextIntent === 'simulate') {
        // Capture / Map & Shoot start with a clean table view (no target rings)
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

      if ((nextIntent === 'spot' || nextIntent === 'drill') && webXrSupportedRef.current) startWalkUp();
      else void startCamera();
    },
    [open, activeDrill, activeDrillStepIndex, annotations, balls, onSelectDrillFromAr, startCamera, startWalkUp]
  );

  useImperativeHandle(ref, () => ({ launch }), [launch]);

  // Android Back: close the topmost AR panel first, then the AR view itself.
  useBackDismiss(open, () => { closeAll(); onBack(intent); }, BACK_PRIORITY.fullView);
  const toolsVisible = open && engine !== 'idle' && (engine !== 'webxr' || xrState.phase === 'locked');
  useBackDismiss(toolsVisible && drillPickerOpen, () => setDrillPickerOpen(false), BACK_PRIORITY.fullViewPanel);
  useBackDismiss(open && camPanelOpen, () => setCamPanelOpen(false), BACK_PRIORITY.fullViewPanel);
  useBackDismiss(open && fixBallId !== null, () => setFixBallId(null), BACK_PRIORITY.fullViewPanel + 3);
  useBackDismiss(toolsVisible && !!placingBallType && !frozen && !pendingSnapshot, () => setPlacingBallType(null), BACK_PRIORITY.fullView + 1);
  useBackDismiss(open && showMap, () => setShowMap(false), BACK_PRIORITY.fullViewPanel + 2);

  // Keep WebXR config synced
  useEffect(() => {
    if (engine === 'webxr' && xrSessionRef.current) {
      xrSessionRef.current.updateConfig({ tableSizeId, toleranceId });
    }
  }, [engine, tableSizeId, toleranceId]);

  // ---------- Unified Actions Once Table Is Mapped ----------

  const handleLoadDrillInAr = useCallback(
    (drill: Drill, stepIdx = 0) => {
      const safeIdx = Math.max(0, Math.min(drill.steps.length - 1, stepIdx));
      const step = drill.steps[safeIdx];
      const nextBalls = step.balls.map((b) => ({ ...b }));
      setArDrill(drill);
      setArDrillStep(safeIdx);
      setExpandedDrillId(drill.id);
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
      onSelectDrillFromAr?.(drill, safeIdx);
      flashStatus(
        drill.steps.length > 1
          ? `${drill.name}: shot ${safeIdx + 1} of ${drill.steps.length}`
          : drill.name
      );
    },
    [engine, flashStatus, onSelectDrillFromAr, tableSizeId]
  );

  const targetGesture = useRef<{
    pointer: number; x: number; y: number; original?: PlacedBall; moved: boolean;
  } | null>(null);

  function syncTargets(next: PlacedBall[]) {
    arTargetsRef.current = next;
    setArTargets(next);
    if (engine !== 'sim') onSyncVirtualBalls?.(next);
  }

  // Both engines intersect the finger ray with the ball-centre plane. The sphere
  // then stays under the finger even from a low angle.
  function targetAt(e: { clientX: number; clientY: number }) {
    if (engine === 'webxr') return xrSessionRef.current?.screenTapToFelt(e.clientX, e.clientY);
    const pt = getCanvasPoint(e.clientX, e.clientY);
    const pose = poseRef.current;
    return pt && pose && unprojectPixelToHeight(pose, pt.x, pt.y, pose.ballRadiusM);
  }

  function beginTarget(e: React.PointerEvent<HTMLElement>) {
    if (!e.isPrimary || pendingSnapshot || (engine === 'webxr' && xrState.phase !== 'locked')) return;
    const pt = targetAt(e);
    if (!pt) return;
    const spec = TABLE_SIZES[tableSizeId];
    let nearest = spec.ballDiameterM;
    let original: PlacedBall | undefined;
    for (const ball of arTargetsRef.current) {
      const d = Math.hypot((ball.u - pt.u) * spec.bedWidthM, (ball.v - pt.v) * spec.bedHeightM);
      if (d < nearest) {
        nearest = d;
        original = ball;
      }
    }
    if (!original && !placingBallType) return;
    targetGesture.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, original, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function moveTarget(e: React.PointerEvent<HTMLElement>) {
    const gesture = targetGesture.current;
    if (!gesture || gesture.pointer !== e.pointerId) return;
    if (!gesture.moved && Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) < 6) return;
    gesture.moved = true;
    const ball = gesture.original;
    const pt = targetAt(e);
    if (!ball || !pt) return;
    const next = resolveBallPlaceFelt(pt, arTargetsRef.current, tableSizeId, ball.id);
    if (!next) return;
    memoryRef.current.delete(ball.id);
    arTargetsRef.current = arTargetsRef.current.map(b => b.id === ball.id ? { ...b, ...next } : b);
    setArTargets(arTargetsRef.current);
  }

  function endTarget(e: React.PointerEvent<HTMLElement>) {
    const gesture = targetGesture.current;
    if (!gesture || gesture.pointer !== e.pointerId) return;
    targetGesture.current = null;
    const original = gesture.original;
    const current = arTargetsRef.current;
    if (original && gesture.moved) {
      if (e.type !== 'pointerup') {
        arTargetsRef.current = current.map(b => b.id === original.id ? original : b);
        setArTargets(arTargetsRef.current);
        return;
      }
      // A new location needs a fresh lock. Leave all other verified balls alone.
      syncTargets(current.map(b => b.id === original.id ? { ...b, id: `ar-v-${Date.now()}` } : b));
      return;
    }
    if (original || gesture.moved || e.type !== 'pointerup' || !placingBallType) return;
    placeTarget(placingBallType, e.clientX, e.clientY);
  }

  function placeTarget(type: BallType, clientX: number, clientY: number) {
    const pt = targetAt({ clientX, clientY });
    if (!pt || pt.u < 0 || pt.u > 1 || pt.v < 0 || pt.v > 1) return;
    const current = arTargetsRef.current;
    if (type === 'red' && !freeBall(type, current)) return;
    const other = current.filter(b => type === 'red' || b.ballType !== type);
    const pos = resolveBallPlaceFelt(pt, other, tableSizeId);
    if (!pos) return;
    const next = [...other, { id: `ar-v-${Date.now()}`, ballType: type, ...pos }];
    syncTargets(next);
    setPlacingBallType(freeBall(type, next) ?? fixTypes.find(t => freeBall(t, next)) ?? null);
  }

  /** Note a ball corrected by hand (or, with no id, removed) at its place in the picture */
  const noteHandEdit = useCallback((ball: { u: number; v: number }, id?: string) => {
    const pose = poseRef.current;
    if (!pose) return;
    const spot = projectTable3D(pose, ball.u, ball.v, pose.ballRadiusM);
    if (id) handEdits.current.kept.set(id, spot);
    else handEdits.current.removed.push(spot);
  }, []);

  /** Re-read the balls from the frozen still using the current corner positions */
  const recomputeFrozenSnapshot = useCallback(() => {
    const fz = frozenRef.current;
    if (!fz || !cornersRef.current) return;
    const snap = snapshotTableFromCameraPixels(
      fz.pixels,
      fz.w,
      fz.h,
      scaleQuad(cornersRef.current, fz.k),
      tableSizeId,
      cornerKindRef.current
    );
    setFixBallId(null);
    if (!snap) {
      setPendingSnapshot(null);
      flashStatus('Drag the corners onto the pockets');
      return;
    }
    let balls: SnapshotBall[] = reviewScan(snap.balls, game);
    // The corners moved, the picture did not: whatever was corrected by hand stays on its spot
    // in the picture, and only the rest of the table is read again.
    const pose = poseRef.current;
    const before = pendingSnapshotRef.current;
    const { kept, removed } = handEdits.current;
    if (pose && before && (kept.size > 0 || removed.length > 0)) {
      const onTable = (spot: ImagePoint) => {
        const felt = unprojectPixelToHeight(pose, spot.x, spot.y, pose.ballRadiusM);
        return felt && felt.u >= 0 && felt.u <= 1 && felt.v >= 0 && felt.v <= 1 ? felt : null;
      };
      const sameSpot = (a: { u: number; v: number }, b: { u: number; v: number }) =>
        Math.hypot((a.u - b.u) * pose.bedWidthM, (a.v - b.v) * pose.bedHeightM) < pose.ballRadiusM * 1.8;
      const mine = before.balls.flatMap((b) => {
        const spot = kept.get(b.id);
        const felt = spot && onTable(spot);
        return felt ? [{ ...b, u: felt.u, v: felt.v }] : [];
      });
      const gone = removed.flatMap((spot) => onTable(spot) ?? []);
      const remaining = balls.filter((b) => ![...mine, ...gone].some((m) => sameSpot(m, b)));
      const named = new Set(mine.map((b) => b.ballType));
      const reread = remaining
        .map((b) => {
          // A name given by hand is taken: a re-read ball that claims it needs another look
          if (b.ballType === 'red' || !named.has(b.ballType)) return b;
          const free = fixTypes.find((t) => !named.has(t) && !remaining.some((o) => o.ballType === t));
          if (free) named.add(free);
          return free ? { ...b, ballType: free, groupOnly: false, alternatives: [], needsReview: true } : null;
        })
        .filter((b): b is SnapshotBall => b !== null);
      balls = [...mine, ...reread];
    }
    setPendingSnapshot({ ...snap, balls });
  }, [fixTypes, flashStatus, game, tableSizeId]);

  const unfreeze = useCallback(() => {
    frozenRef.current = null;
    reviewGesture.current = null;
    handEdits.current = { kept: new Map(), removed: [] };
    setFrozen(false);
    setFixBallId(null);
    setPendingSnapshot(null);
    setAdjustingCorners(false);
    setCornersLocked(false);
    setActiveCornerIdx(null);
    cornersRef.current = null;
    poseRef.current = null;
    verificationRef.current = null;
    setVerification(null);
    stableTracksRef.current = [];
    memoryRef.current.clear();
    consecutiveJumpsRef.current = 0;
    lostTicksRef.current = 0;
  }, []);

  useBackDismiss(open && (frozen || !!pendingSnapshot), () => {
    if (frozen) unfreeze();
    else setPendingSnapshot(null);
  }, BACK_PRIORITY.fullView + 2);
  useBackDismiss(open && adjustingCorners && (!frozen || !!pendingSnapshot), () => {
    setAdjustingCorners(false);
    setCornersLocked(false);
  }, BACK_PRIORITY.fullViewPanel + 1);

  /**
   * Snapshot = freeze the current camera frame at full resolution, find the table and every
   * ball on that still, and hold it on screen so the result can be checked before importing.
   */
  const freezeAndSnapshot = useCallback(() => {
    const video = videoRef.current;
    const canvas = stageCanvasRef.current;
    if (!video || !canvas || !video.videoWidth || video.videoWidth / video.videoHeight !== videoAspect.current) {
      flashStatus('Camera is still starting…');
      return;
    }
    const { w: W, h: H } = stageLogicalSize(canvas);
    const src = coverSourceRect(video.videoWidth, video.videoHeight, W, H, digitalZoomRef.current);
    const k = Math.max(1, Math.min(src.sw / W, 2400 / Math.max(W, H)));
    const fw = Math.round(W * k);
    const fh = Math.round(H * k);
    const fc = document.createElement('canvas');
    fc.width = fw;
    fc.height = fh;
    const fctx = fc.getContext('2d', { willReadFrequently: true });
    if (!fctx) return;
    fctx.drawImage(video, src.sx, src.sy, src.sw, src.sh, 0, 0, fw, fh);
    // Keep original channel values for recognition even if the preview is brightened.
    const img = fctx.getImageData(0, 0, fw, fh);

    const det = detectTableCornersAuto(img.data, fw, fh, clothHintRef.current);
    let detected: QuadCorners | null = null;
    if (det.autoDetected) {
      const oriented = solveTablePoseAutoOrient(
        det.corners,
        fw,
        fh,
        tableSizeId,
        'cloth-edge',
        det.longRailEdge
      );
      if (oriented) detected = oriented.corners;
    }
    const tracked = cornersRef.current ? scaleQuad(cornersRef.current, k) : null;
    const autoCorners = detected && tracked ? alignCornerLabels(tracked, detected) : detected;
    const cornersHi = (cornersLockedRef.current && tracked) || autoCorners || tracked;

    cornerKindRef.current = 'cloth-edge';
    frozenRef.current = { canvas: fc, pixels: img.data, w: fw, h: fh, k, detected };
    handEdits.current = { kept: new Map(), removed: [] };
    setFrozen(true);
    setAdjustingCorners(!cornersHi);
    setCamPanelOpen(false);
    setPlacingBallType(null);
    setDrillPickerOpen(false);

    if (!cornersHi) {
      // Could not find the table on its own: hand the user 4 corners to drop on the pockets
      cornersRef.current = [
        { x: W * 0.2, y: H * 0.32 },
        { x: W * 0.8, y: H * 0.32 },
        { x: W * 0.88, y: H * 0.68 },
        { x: W * 0.12, y: H * 0.68 },
      ];
      poseRef.current = solveTablePoseFromCorners(
        cornersRef.current,
        W,
        H,
        tableSizeId,
        undefined,
        'cloth-edge'
      );
      setPendingSnapshot(null);
      setTableMapped(true);
      flashStatus(
        det.clipped ? 'Table is cut off — retake with all 6 pockets in view' : 'Drag the corners onto the pockets'
      );
      return;
    }

    cornersRef.current = scaleQuad(cornersHi, 1 / k);
    poseRef.current = solveTablePoseFromCorners(
      cornersRef.current,
      W,
      H,
      tableSizeId,
      undefined,
      'cloth-edge'
    );
    setTableMapped(true);
    recomputeFrozenSnapshot();
    playArLockChime();
  }, [flashStatus, recomputeFrozenSnapshot, tableSizeId]);

  const handleTriggerSnapshot = useCallback(() => {
    if (engine === 'webxr') {
      const snap = xrSessionRef.current?.captureTableSnapshot() ?? null;
      if (snap && snap.balls.length > 0) {
        setPendingSnapshot({ ...snap, balls: reviewScan(snap.balls, game) });
        playArLockChime();
        return;
      }
      // Walk-up mode could not read the camera image on this phone: use the camera view instead
      flashStatus('Switching to camera view — tap Snapshot again');
      void leaveWalkUp();
      return;
    }

    if (engine === 'camera') {
      if (frozenRef.current) {
        unfreeze();
        return;
      }
      freezeAndSnapshot();
      return;
    }

    if (engine === 'sim' && lastCamFrameRef.current && cornersRef.current) {
      const { pixels, w, h } = lastCamFrameRef.current;
      const snap = snapshotTableFromCameraPixels(
        pixels,
        w,
        h,
        cornersRef.current,
        tableSizeId,
        'bed'
      );
      if (!snap) {
        flashStatus('Could not read the table');
        return;
      }
      setPendingSnapshot({ ...snap, balls: reviewScan(snap.balls, game) });
      playArLockChime();
    }
  }, [engine, flashStatus, freezeAndSnapshot, game, leaveWalkUp, tableSizeId, unfreeze]);

  const handleCommitSnapshot = useCallback(
    (mode: 'replace' | 'append-frame' | 'grade-drill' | 'simulate') => {
      if (!pendingSnapshot) return;
      onImportSnapshot({
        warpedPhotoUrl: pendingSnapshot.warpedPhotoUrl,
        detectedClothColor: pendingSnapshot.detectedClothColor,
        balls: pendingSnapshot.balls.map(({ id, ballType, groupOnly, u, v }) => ({ id, ballType, groupOnly, u, v })),
        mode,
        drill: arDrill,
      });
      if (mode === 'append-frame') {
        const count = pendingSnapshot.balls.length;
        if (frozenRef.current) unfreeze();
        else setPendingSnapshot(null);
        flashStatus(`Saved shot frame (${count} balls) — shoot the next one`);
      } else {
        setPendingSnapshot(null);
        closeAll();
      }
    },
    [arDrill, closeAll, flashStatus, onImportSnapshot, pendingSnapshot, unfreeze]
  );

  // ---------- Fix-ups on a frozen snapshot: rename, remove or add a ball ----------

  const handleFixBallType = useCallback(
    (nextType: BallType) => {
      const id = fixBallIdRef.current;
      if (!id) return;
      const renamed = pendingSnapshotRef.current?.balls.find((b) => b.id === id);
      if (renamed) noteHandEdit(renamed, id);
      const swapped = nextType !== 'red' && pendingSnapshotRef.current?.balls.find(b =>
        b.id !== id && b.ballType === nextType);
      if (swapped) noteHandEdit(swapped, swapped.id);
      setPendingSnapshot((prev) => {
        if (!prev) return prev;
        const target = prev.balls.find((b) => b.id === id);
        if (!target) return prev;
        const repeats = nextType === 'red'; // snooker reds are the only repeated ball
        return {
          ...prev,
          balls: prev.balls.map((b) => {
            if (b.id === id) return { ...b, groupOnly: false, ballType: nextType, alternatives: [], needsReview: false };
            // Each numbered ball exists once: hand the old name to whoever had this one
            if (!repeats && b.ballType === nextType && nextType !== target.ballType) {
              return { ...b, ballType: target.ballType, alternatives: [], needsReview: true };
            }
            return b;
          }),
        };
      });
      setFixBallId(null);
    },
    [noteHandEdit]
  );

  const handleFixBallRemove = useCallback(() => {
    const id = fixBallIdRef.current;
    if (!id) return;
    const removed = pendingSnapshotRef.current?.balls.find((b) => b.id === id);
    if (removed) noteHandEdit(removed);
    handEdits.current.kept.delete(id);
    setPendingSnapshot((prev) =>
      prev ? { ...prev, balls: prev.balls.filter((b) => b.id !== id) } : prev
    );
    setFixBallId(null);
  }, [noteHandEdit]);

  const addSnapshotBall = useCallback(
    (pt: ImagePoint) => {
      const pose = poseRef.current;
      const snap = pendingSnapshotRef.current;
      if (!pose || !snap) return;

      if (fixBallIdRef.current) {
        setFixBallId(null);
        return;
      }

      const felt = unprojectPixelToHeight(pose, pt.x, pt.y, pose.ballRadiusM);
      const ru = pose.ballRadiusM / pose.bedWidthM;
      const rv = pose.ballRadiusM / pose.bedHeightM;
      if (!felt || felt.u < 0 || felt.u > 1 || felt.v < 0 || felt.v > 1) return;
      const nextType = fixTypes.find((t) => freeBall(t, snap.balls));
      if (!nextType) return;
      const added: SnapshotBall = {
        id: `ar-snap-add-${Date.now()}`,
        ballType: nextType,
        u: Math.max(ru, Math.min(1 - ru, felt.u)),
        v: Math.max(rv, Math.min(1 - rv, felt.v)),
        needsReview: true,
      };
      noteHandEdit(added, added.id);
      setPendingSnapshot((prev) => (prev ? { ...prev, balls: [...prev.balls, added] } : prev));
      setFixBallId(added.id);
    },
    [fixTypes, noteHandEdit]
  );

  // ---------- Phone camera controls (zoom / exposure / torch) ----------

  const changeCamera = useCallback(<K extends keyof CameraSettings,>(key: K, value: CameraSettings[K]) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || camSettingsRef.current[key] === value) return;
    camSettingsRef.current = { ...camSettingsRef.current, [key]: value };
    setCamSettings(camSettingsRef.current);
    if (key === 'zoom' && !camCapsRef.current.zoom) {
      digitalZoomRef.current = Number(value);
      return;
    }
    void applyCameraSetting(track, key, value).then(ok => {
      if (ok || track !== streamRef.current?.getVideoTracks()[0] || camSettingsRef.current[key] !== value) return;
      const { settings } = readCameraCapabilities(track);
      setCamSettings(prev => ({ ...prev, [key]: settings[key] }));
      if (key === 'exposure') setAutoLight(false);
      flashStatus('This lens did not accept that setting.');
    });
  }, [flashStatus]);

  const zoomRange = camCaps.zoom ?? DIGITAL_ZOOM_RANGE;
  const handleZoomChange = (value: number) => changeCamera('zoom', cameraStep(zoomRange, value));

  const handleExposureChange = useCallback((value: number) => {
    setAutoLight(false);
    changeCamera('exposure', value);
  }, [changeCamera]);

  const handleTorchToggle = () => changeCamera('torch', !camSettings.torch);

  const cycleTolerance = () => {
    setToleranceId(prev => prev === 'easy' ? 'league' : prev === 'league' ? 'tight' : prev === 'tight' ? 'pro' : 'easy');
  };

  // ---------- 3D AR Overlay Renderer (Full-Screen Live Camera & Interactive Sim) ----------

  const drawVisionOverlay = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      pose: TableCameraPose,
      verif: ArFrameVerificationResult | null,
      corners: QuadCorners | null
    ) => {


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

      // 2. Projected 3D Drawings & Shot Guides (supports ALL drawing types: lines, curves, zones, ghost, freehand, labels!)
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
            ctx.setLineDash(ann.strokeStyle === 'solid' ? [] : ann.strokeStyle === 'dotted' ? [3, 5] : [8, 6]);
            ctx.strokeStyle = ann.color;
            ctx.lineWidth = 3;
            ctx.stroke();
            ctx.setLineDash([]);
            if (ann.arrowEnd) {
              const p1 = projectTable3D(pose, ann.points[ann.points.length - 2].u, ann.points[ann.points.length - 2].v, 0.003);
              const p2 = projectTable3D(pose, ann.points[ann.points.length - 1].u, ann.points[ann.points.length - 1].v, 0.003);
              const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
              const ah = 10;
              ctx.beginPath();
              ctx.moveTo(p2.x, p2.y);
              ctx.lineTo(p2.x - ah * Math.cos(ang - 0.45), p2.y - ah * Math.sin(ang - 0.45));
              ctx.moveTo(p2.x, p2.y);
              ctx.lineTo(p2.x - ah * Math.cos(ang + 0.45), p2.y - ah * Math.sin(ang + 0.45));
              ctx.strokeStyle = ann.color;
              ctx.lineWidth = 2.6;
              ctx.stroke();
            }
          } else if (ann.type === 'curve') {
            ctx.beginPath();
            for (let s = 0; s <= 24; s++) {
              const t = s / 24;
              const mt = 1 - t;
              const u = mt * mt * ann.start.u + 2 * mt * t * ann.control.u + t * t * ann.end.u;
              const v = mt * mt * ann.start.v + 2 * mt * t * ann.control.v + t * t * ann.end.v;
              const sp = projectTable3D(pose, u, v, 0.003);
              if (s === 0) ctx.moveTo(sp.x, sp.y);
              else ctx.lineTo(sp.x, sp.y);
            }
            ctx.setLineDash(ann.strokeStyle === 'solid' ? [] : ann.strokeStyle === 'dotted' ? [3, 5] : [8, 6]);
            ctx.strokeStyle = ann.color;
            ctx.lineWidth = 3;
            ctx.stroke();
            ctx.setLineDash([]);
          } else if (ann.type === 'freehand' && ann.points.length >= 2) {
            ctx.beginPath();
            ann.points.forEach((pt, idx) => {
              const sp = projectTable3D(pose, pt.u, pt.v, 0.003);
              if (idx === 0) ctx.moveTo(sp.x, sp.y);
              else ctx.lineTo(sp.x, sp.y);
            });
            ctx.strokeStyle = ann.color;
            ctx.lineWidth = 2.6;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.stroke();
          } else if (ann.type === 'ghost') {
            const objP = projectTable3D(pose, ann.objectPos.u, ann.objectPos.v, 0.003);
            const tgtP = projectTable3D(pose, ann.targetPos.u, ann.targetPos.v, 0.003);
            ctx.beginPath();
            ctx.moveTo(objP.x, objP.y);
            ctx.lineTo(tgtP.x, tgtP.y);
            ctx.setLineDash([6, 5]);
            ctx.strokeStyle = ann.color;
            ctx.lineWidth = 2.4;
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
          } else if (ann.type === 'text') {
            const sp = projectTable3D(pose, ann.position.u, ann.position.v, 0.015);
            if (sp.visible) {
              ctx.font = '700 11px system-ui, -apple-system, sans-serif';
              const tw = ctx.measureText(ann.text).width + 14;
              ctx.beginPath();
              ctx.roundRect(sp.x - tw * 0.5, sp.y - 10, tw, 20, 10);
              ctx.fillStyle = 'rgba(14, 13, 11, 0.85)';
              ctx.fill();
              ctx.strokeStyle = ann.color;
              ctx.lineWidth = 1.4;
              ctx.stroke();
              ctx.fillStyle = ann.color;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(ann.text, sp.x, sp.y + 0.5);
            }
          }
        }
        ctx.restore();
      }

      // 3. Anchored 3D Virtual Balls & Focused Homing Beacon
      //    Not while a snapshot is being checked.
      const items = pendingSnapshotRef.current ? [] : verif?.balls ?? [];
      for (const item of items) {
        const { sphereCenter, radiusPx } = item.projection;
        if (!sphereCenter.visible) continue;
        drawSpot(ctx, item.ballType, sphereCenter, radiusPx, item.status, item.detectedPx,
          item.errorMm, toleranceRef.current, homingRef.current.activeId === item.ballId,
          arTargetsRef.current.find(t => t.id === item.ballId)?.groupOnly, ballStyleId);
      }

      // 4. Balls read from a snapshot: ring + name on each one so the capture can be checked
      const snap = pendingSnapshotRef.current;
      if (snap && !frozenRef.current) {
        ctx.save();
        for (const b of snap.balls) {
          const sc = projectTable3D(pose, b.u, b.v, pose.ballRadiusM);
          if (!sc.visible) continue;
          const rPx = Math.max(7, (pose.K.fx * pose.ballRadiusM) / Math.max(0.1, sc.zCam));
          ctx.beginPath();
          ctx.arc(sc.x, sc.y, rPx * 1.25, 0, Math.PI * 2);
          const picked = fixBallIdRef.current === b.id;
          ctx.strokeStyle = picked ? '#ffffff' : '#34d399';
          ctx.lineWidth = picked ? 3.6 : 2.4;
          ctx.stroke();
          const meta = BALL_META[b.ballType];
          const label = b.groupOnly ? groupOf(b.ballType) : meta.isCue ? 'Cue' : getBallLabel(b.ballType);
          ctx.font = '700 10px system-ui, -apple-system, sans-serif';
          const pw = Math.max(20, ctx.measureText(label).width + 10);
          const by = sc.y - rPx * 1.25 - 10;
          ctx.beginPath();
          ctx.roundRect(sc.x - pw * 0.5, by - 8, pw, 16, 8);
          ctx.fillStyle = 'rgba(5,150,105,0.94)';
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, sc.x, by + 0.5);
        }
        ctx.restore();
      }

      // 5. Corner handles (always on a frozen snapshot, or when Adjust Corners is on).
      //    They mark where the cloth ends at each pocket; the inner outline above is the
      //    playing surface that follows from them.
      if ((adjustingCornersRef.current || (frozenRef.current && !snap)) && corners) {
        drawCornerHandles(ctx, corners);
      }

      // 6. Magnifier loupe while a corner is dragged on the frozen still: the finger hides the
      //    very spot being placed, so show it 2.5x in the opposite top corner.
      const fz = frozenRef.current;
      const dragIdx = activeCornerIdxRef.current;
      if (fz && corners && dragIdx !== null && corners[dragIdx]) {
        const { w: W, h: H } = stageLogicalSize(ctx.canvas);
        const p = corners[dragIdx];
        const size = Math.round(Math.min(W, H) * 0.3);
        const zoom = 2.5;
        const margin = 10;
        const lx = p.x < W * 0.5 ? W - size - margin : margin;
        const ly = margin;
        const sx = fz.canvas.width / W;
        const sy = fz.canvas.height / H;
        const half = size / zoom / 2;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(lx, ly, size, size, 14);
        ctx.fillStyle = '#09090b';
        ctx.fill();
        ctx.clip();
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(
          fz.canvas,
          (p.x - half) * sx,
          (p.y - half) * sy,
          half * 2 * sx,
          half * 2 * sy,
          lx,
          ly,
          size,
          size
        );
        // The two cushion edges meeting at this corner, magnified alongside the photo
        const toLoupe = (q: { x: number; y: number }) => ({
          x: lx + size / 2 + (q.x - p.x) * zoom,
          y: ly + size / 2 + (q.y - p.y) * zoom,
        });
        const prev = toLoupe(corners[(dragIdx + 3) % 4]);
        const next = toLoupe(corners[(dragIdx + 1) % 4]);
        const here = toLoupe(p);
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(here.x, here.y);
        ctx.lineTo(next.x, next.y);
        ctx.strokeStyle = 'rgba(56,189,248,0.85)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(here.x - 12, here.y);
        ctx.lineTo(here.x + 12, here.y);
        ctx.moveTo(here.x, here.y - 12);
        ctx.lineTo(here.x, here.y + 12);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(lx, ly, size, size, 14);
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    },
    [ballStyleId]
  );

  // ---------- Main 60fps Loop for Full-Screen Live Camera & Interactive 3D Simulator ----------

  useEffect(() => {
    if (!open || (engine !== 'camera' && engine !== 'sim')) return;

    let rafId = 0;
    let lastCvTime = 0;
    let lastHudSync = 0;

    /**
     * One verified frame, in camera or simulator: carries spot memory forward,
     * picks the ball to guide (one being rolled, else one recognised
     * as the right ball, else the nearest), beeps faster as it closes in, and sounds the
     * wrong-ball alert at most every 1.8 s per spot.
     */
    const absorbVerification = (
      verif: ArFrameVerificationResult,
      pose: TableCameraPose,
      now: number
    ) => {
      let chime = false;
      let wrongAlert = false;
      const homing = homingRef.current;
      let active: BallSpotVerification | null = null;
      let activeMoving = false;
      let activeScore = Infinity;
      for (const b of verif.balls) {
        memoryRef.current.set(b.ballId, b.nextMemory);
        if (b.justLocked) {
          chime = true;

        }
        if (b.status === 'wrong-ball') {
          const last = wrongAlertAtRef.current.get(b.ballId) ?? -Infinity;
          if (now - last >= WRONG_BALL_ALERT_MS) {
            wrongAlertAtRef.current.set(b.ballId, now);
            wrongAlert = true;
          }
          continue;
        }
        if (b.status !== 'close' || !b.detectedFelt || b.errorMm === null) continue;
        // "Moving" = has travelled more than ~half an inch since we last anchored it
        const anchor = homing.anchor.get(b.ballId);
        const movedM = anchor
          ? Math.hypot(
              (b.detectedFelt.u - anchor.u) * pose.bedWidthM,
              (b.detectedFelt.v - anchor.v) * pose.bedHeightM
            )
          : 0;
        if (!anchor || movedM > 0.013) {
          homing.anchor.set(b.ballId, { u: b.detectedFelt.u, v: b.detectedFelt.v });
          if (anchor) homing.movingUntil.set(b.ballId, now + 1400);
        }
        const moving = (homing.movingUntil.get(b.ballId) ?? 0) > now;
        const identified = !!b.nudgeText && b.nudgeText.startsWith(`${getBallLabel(b.ballType)} `);
        const score =
          b.errorMm -
          (moving ? 5000 : 0) -
          (identified ? 1500 : 0) -
          (homing.activeId === b.ballId ? 120 : 0); // a little stickiness: no hopping
        if (score < activeScore) {
          activeScore = score;
          active = b;
          activeMoving = moving;
        }
      }
      homing.activeId = active ? active.ballId : null;
      // Beeps only while the ball is actually being rolled, so a ball left near its spot is quiet
      if (active && activeMoving && active.errorMm !== null) {
        const closeness = homingCloseness(active.errorMm);
        if (now - homing.lastTickAt >= 560 - 460 * closeness) {
          homing.lastTickAt = now;
          playArProximityTick(closeness);
        }
      }
      const canVibrate = typeof navigator !== 'undefined' && 'vibrate' in navigator;
      if (wrongAlert) {
        playArWrongBallTone();
        if (canVibrate) {
          try {
            navigator.vibrate([35, 45, 35]);
          } catch {
            // ignore
          }
        }
      }
      if (chime) {
        playArLockChime();
        if (canVibrate) {
          try {
            navigator.vibrate(verif.allLocked ? [30, 60, 30, 60, 60] : 30);
          } catch {
            // ignore
          }
        }
      }
      verificationRef.current = verif;
    };

    // The vision reads its own small copy of each camera frame, so the picture on screen can be
    // drawn sharp and never has to be read back.
    const cvCanvas = document.createElement('canvas');
    const cvCtx = cvCanvas.getContext('2d', { willReadFrequently: true });
    const detailCanvas = document.createElement('canvas');
    const detailCtx = detailCanvas.getContext('2d', { willReadFrequently: true });
    let lastTickAt = 0;
    let slowFrames = 0;
    let viewAspect = 0;
    let mismatchSince = 0;
    let triedNativeFrame = false;
    /** Where the balls are in the live view, for metering their exposure */
    let liveBalls: ReadonlyArray<{ u: number; v: number }> = [];

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      const canvas = stageCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Full-screen dynamic resolution matching the phone's actual portrait or landscape viewport!
      // W x H is the layout size everything is measured in. The camera view is backed by up to
      // three times as many pixels each way, so it shows at the screen's own sharpness.
      let W = 800;
      let H = 520;
      let scale = 1;
      if (engine === 'camera') {
        const stage = canvas.parentElement!;
        const viewport = stage.parentElement!;
        const video = videoRef.current;
        const sourceAspect = video?.videoWidth && video.videoHeight
          ? video.videoWidth / video.videoHeight : 1;
        // Measure the dialog, not the stage: the latter still has the old
        // orientation when Android resizes the screen and camera separately.
        const aspect = navigator.maxTouchPoints > 0
          ? cameraViewAspect(sourceAspect, viewport.clientWidth, viewport.clientHeight)
          : sourceAspect;
        if (!frozenRef.current && (aspect !== viewAspect || sourceAspect !== videoAspect.current)) {
          viewAspect = aspect;
          videoAspect.current = sourceAspect;
          stage.style.width = `min(100%, ${100 * aspect}dvh)`;
          stage.style.height = `min(100%, ${100 / aspect}vw)`;
          cornersRef.current = null;
          poseRef.current = null;
          memoryRef.current.clear();
          consecutiveJumpsRef.current = 0;
          lostTicksRef.current = 0;
          setActiveCornerIdx(null);
          setAdjustingCorners(false);
          setCornersLocked(false);
          setTableMapped(false);
          verificationRef.current = null;
          setVerification(null);
          stableTracksRef.current = [];
          lastCvTime = 0;
        }
        // Give the camera time to rotate. Only renegotiate a persistent
        // mismatch, once per stream, without interrupting a frozen review.
        if (frozenRef.current || aspect === sourceAspect) {
          mismatchSince = 0;
        } else if (!triedNativeFrame) {
          if (!mismatchSince) mismatchSince = now;
          const track = streamRef.current?.getVideoTracks()[0];
          if (track && now - mismatchSince >= 750) {
            triedNativeFrame = true;
            void requestNativeCameraFrame(track);
          }
        }
        if (aspect < 1) {
          W = 480;
          H = Math.round(480 / Math.max(0.4, aspect));
        } else {
          H = 480;
          W = Math.round(480 * Math.min(2.4, aspect));
        }
        const screenPx = Math.min(stage.clientWidth, stage.clientHeight) * (window.devicePixelRatio || 1);
        scale = Math.max(1, Math.min(3, Math.round(screenPx / 480), Math.floor(2600 / Math.max(W, H))));
      }
      const laidOut = stageLogicalSize(canvas);
      // Keep the still's coordinate system across a phone rotation, including manual edits.
      if (frozenRef.current) {
        W = laidOut.w;
        H = laidOut.h;
        scale = Number(canvas.dataset.scale) || 1;
      }
      if (canvas.width !== W * scale || canvas.height !== H * scale) {
        canvas.dataset.scale = String(scale);
        canvas.width = W * scale;
        canvas.height = H * scale;
        if (laidOut.w !== W || laidOut.h !== H) {
          cornersRef.current = null;
          poseRef.current = null;
        }
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);

      // A 4K stream is there for the snapshot. If this phone cannot keep the live view moving
      // with it (under ~17 frames a second for a few seconds), drop back to Full HD for good.
      if (engine === 'camera' && !frozenRef.current && !steppedDownRef.current) {
        slowFrames = lastTickAt > 0 && now - lastTickAt > 60 ? slowFrames + 1 : 0;
        const video = videoRef.current;
        if (slowFrames >= 45 && video && Math.max(video.videoWidth, video.videoHeight) > 1920) {
          steppedDownRef.current = true;
          void requestCameraResolution(streamRef.current?.getVideoTracks()[0], 1920, 1080);
        }
      }
      lastTickAt = now;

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
          // The simulator knows which ball is which: hand the identified balls in view
          // straight to the same identity-aware matcher the camera uses, so homing, the
          // beacon and wrong-ball alerts behave exactly as they will at the table.
          const simPose = currentPose;
          const seen = simBallsRef.current
            .filter((b) => {
              const p = projectTable3D(simPose, b.u, b.v, simPose.ballRadiusM);
              return p.visible && p.x >= 0 && p.y >= 0 && p.x < W && p.y < H;
            })
            .map((b) => ({
              u: b.u,
              v: b.v,
              ballType: b.ballType,
              confidence: 1,
              typeCosts: { [b.ballType]: 0 } as Partial<Record<BallType, number>>,
            }));
          const verif = verifyTargetsByDetection(imgData.data, W, H, currentPose, targets, {
            toleranceId: toleranceRef.current,
            previousMemory: memoryRef.current,
            requiredLockFrames: 2,
            detections: seen,
          });
          absorbVerification(verif, currentPose, now);
          if (now - lastHudSync >= 110) {
            lastHudSync = now;
            setVerification(verif);
          }
        }
      } else if (engine === 'camera') {
        const fz = frozenRef.current;
        if (fz) {
          // Frozen snapshot: hold the still so corners and balls can be checked calmly
          ctx.save();
          if ('filter' in ctx && softBrightnessRef.current !== 1) {
            ctx.filter = `brightness(${softBrightnessRef.current})`;
          }
          ctx.drawImage(fz.canvas, 0, 0, W, H);
          ctx.restore();
          currentPose = poseRef.current;
        } else {
          const video = videoRef.current;
          if (!video || video.readyState < 2 || video.videoWidth === 0) {
            ctx.fillStyle = '#09090b';
            ctx.fillRect(0, 0, W, H);
            return;
          }

          // Cover-fill the viewport with the rear camera (plus digital zoom / brightness boost
          // on phones whose lens controls are not exposed to the browser)
          const src = coverSourceRect(
            video.videoWidth,
            video.videoHeight,
            W,
            H,
            digitalZoomRef.current
          );
          const canFilter = 'filter' in ctx;
          if (canFilter && softBrightnessRef.current !== 1) {
            ctx.filter = `brightness(${softBrightnessRef.current})`;
          }
          ctx.drawImage(video, src.sx, src.sy, src.sw, src.sh, 0, 0, W, H);
          if (canFilter) ctx.filter = 'none';

          // Vision runs ~10x a second, backing off on slower phones so the video never stutters
          if (now - lastCvTime >= Math.max(90, cvCostMsRef.current * 2.2)) {
            lastCvTime = now;
            const cvStart = performance.now();
            if (!cvCtx) return;
            if (cvCanvas.width !== W || cvCanvas.height !== H) {
              cvCanvas.width = W;
              cvCanvas.height = H;
            }
            // Brightened like the view: the lighting loop below steers by what it reads here
            const cvFilter = 'filter' in cvCtx && softBrightnessRef.current !== 1;
            if (cvFilter) cvCtx.filter = `brightness(${softBrightnessRef.current})`;
            cvCtx.drawImage(video, src.sx, src.sy, src.sw, src.sh, 0, 0, W, H);
            if (cvFilter) cvCtx.filter = 'none';
            const imgData = cvCtx.getImageData(0, 0, W, H);
            lastCamFrameRef.current = { pixels: imgData.data, w: W, h: H };

            if (!adjustingCornersRef.current && !cornersLockedRef.current) {
              const det = detectTableCornersAuto(imgData.data, W, H, clothHintRef.current);
              let nextStatus: TableStatus = cornersRef.current ? 'locked' : 'searching';
              const oriented = det.autoDetected
                ? solveTablePoseAutoOrient(
                    det.corners,
                    W,
                    H,
                    tableSizeId,
                    'cloth-edge',
                    det.longRailEdge
                  )
                : null;

              if (oriented) {
                lostTicksRef.current = 0;
                if (det.clothRgb) clothHintRef.current = det.clothRgb;
                if (!cornersRef.current) {
                  cornersRef.current = oriented.corners;
                  consecutiveJumpsRef.current = 0;
                  setTableMapped(true);
                } else {
                  const relabelled = alignCornerLabels(cornersRef.current, oriented.corners);
                  // Deadband stabilization: ignore tiny sub-3.5px camera jitter so anchored 3D
                  // virtual balls sit rock-solid on the real felt instead of stuttering!
                  let maxCornerDelta = 0;
                  for (let i = 0; i < 4; i++) {
                    maxCornerDelta = Math.max(
                      maxCornerDelta,
                      Math.hypot(
                        relabelled[i].x - cornersRef.current[i].x,
                        relabelled[i].y - cornersRef.current[i].y
                      )
                    );
                  }
                  if (maxCornerDelta >= 3.5) {
                    const smoothed = smoothTrackingCorners(
                      cornersRef.current,
                      relabelled,
                      W,
                      H,
                      0.55,
                      0.22,
                      consecutiveJumpsRef.current
                    );
                    if (smoothed.jumped) {
                      consecutiveJumpsRef.current++;
                    } else {
                      consecutiveJumpsRef.current = 0;
                      cornersRef.current = smoothed.corners;
                    }
                  } else {
                    consecutiveJumpsRef.current = 0;
                  }
                }
                const cutOff = oriented.corners.some((p) =>
                  p.x < -W * 0.03 || p.x > W * 1.03 || p.y < -H * 0.03 || p.y > H * 1.03);
                const minAngle = tableStatusRef.current === 'low-angle' ? 22 : 17;
                nextStatus = cutOff ? 'clipped' : oriented.pose.cameraElevationDeg < minAngle ? 'low-angle' : 'locked';
              } else {
                lostTicksRef.current++;
                if (det.clipped) nextStatus = 'clipped';
                if (lostTicksRef.current > 10) {
                  // ~1s without a table: drop the stale outline instead of leaving it floating
                  if (cornersRef.current) {
                    cornersRef.current = null;
                    poseRef.current = null;
                    verificationRef.current = null;
                    memoryRef.current.clear();
                    stableTracksRef.current = [];
                    setVerification(null);
                    setTableMapped(false);
                  }
                  if (!det.clipped) nextStatus = 'searching';
                }
              }
              if (nextStatus !== tableStatusRef.current) {
                tableStatusRef.current = nextStatus;
                setTableStatus(nextStatus);
              }
            }

            if (cornersRef.current) {
              currentPose = solveTablePoseFromCorners(
                cornersRef.current,
                W,
                H,
                tableSizeId,
                undefined,
                cornerKindRef.current
              );
              poseRef.current = currentPose;
            } else {
              poseRef.current = null;
            }

            if (currentPose && arTargetsRef.current.length > 0) {
              const targets = arTargetsRef.current;
              // Narrow overviews can lose a stripe at the rail. Read balls
              // once at higher detail when the sensor offers at least 50%
              // more pixels across, with the same pose and crop as the view.
              const k = Math.min(src.sw / W, 1080 / W);
              const dw = Math.round(W * k);
              const dh = Math.round(H * k);
              const detailPose = k >= 1.5 && cornersRef.current && detailCtx
                ? solveTablePoseFromCorners(scaleQuad(cornersRef.current, k), dw, dh,
                    tableSizeId, currentPose.K.fx * k, cornerKindRef.current)
                : null;
              let rawDets;
              if (detailPose && detailCtx) {
                if (detailCanvas.width !== dw || detailCanvas.height !== dh) {
                  detailCanvas.width = dw;
                  detailCanvas.height = dh;
                }
                detailCtx.drawImage(video, src.sx, src.sy, src.sw, src.sh, 0, 0, dw, dh);
                rawDets = detectBallsInCameraFrame(detailCtx.getImageData(0, 0, dw, dh).data, dw, dh, detailPose);
              } else {
                rawDets = detectBallsInCameraFrame(imgData.data, W, H, currentPose);
              }
              const tracks = trackCameraBalls(stableTracksRef.current, rawDets, currentPose);
              stableTracksRef.current = tracks;
              const confirmedDets = tracks.filter(track => track.hits >= 2 && track.missed === 0);

              const verifyOpts = {
                toleranceId: toleranceRef.current,
                previousMemory: memoryRef.current,
                requiredLockFrames: 2,
                detections: confirmedDets,
              };
              let verif = verifyTargetsByDetection(
                imgData.data,
                W,
                H,
                currentPose,
                targets,
                verifyOpts
              );

              // The table looks the same from either end. If nothing lines up but the layout
              // fits the balls on the table turned end-for-end, turn it.
              if (
                verif.lockedCount === 0 &&
                !targets.some(ball => ball.id.startsWith('ar-v-')) &&
                targets.length >= 2 &&
                cornersRef.current &&
                !cornersLockedRef.current &&
                now - lastFlipCheckRef.current > 1500
              ) {
                lastFlipCheckRef.current = now;
                if (layoutFitsBetterHalfTurned(targets, verif.detections, currentPose)) {
                  cornersRef.current = halfTurnCorners(cornersRef.current);
                  const turned = solveTablePoseFromCorners(
                    cornersRef.current,
                    W,
                    H,
                    tableSizeId,
                    undefined,
                    cornerKindRef.current
                  );
                  if (turned) {
                    currentPose = turned;
                    poseRef.current = turned;
                    memoryRef.current.clear();
                    stableTracksRef.current = [];
                    verif = verifyTargetsByDetection(imgData.data, W, H, turned, targets, {
                      ...verifyOpts,
                      previousMemory: memoryRef.current,
                      // Keep each ball's identity (type, confidence, costs): only its spot turns
                      detections: verif.detections.map((d) => ({ ...d, u: 1 - d.u, v: 1 - d.v })),
                    });
                  }
                }
              }

              liveBalls = verif.detections;
              absorbVerification(verif, currentPose, now);
              if (now - lastHudSync >= 140) {
                lastHudSync = now;
                setVerification(verif);
              }
            } else {
              liveBalls = [];
              stableTracksRef.current = [];
              memoryRef.current.clear();
              if (verificationRef.current) {
                verificationRef.current = null;
                setVerification(null);
              }
            }

            // Automatic lighting: meter the cloth itself (the camera meters the whole dark room,
            // which blows the table out), and nudge exposure until the cloth sits mid-range.
            // The balls come first: they are far lighter than the cloth, and once their tops burn
            // out to white a solid under the lamp can no longer be told from a stripe. So exposure
            // also comes down while more than a fifth of the balls is blown, and only goes back up
            // when hardly any of it is.
            if (autoLightRef.current && currentPose && now - lastAutoLightAtRef.current > 700) {
              lastAutoLightAtRef.current = now;
              const meter = measureClothExposure(imgData.data, W, H, currentPose);
              if (meter) {
                const hot =
                  measureBallHighlights(imgData.data, W, H, currentPose, liveBalls) ?? 0;
                const tooBright =
                  meter.median > 0.7 || meter.clipped > 0.06 || (hot > 0.2 && meter.median > 0.22);
                const tooDark = !tooBright && meter.median < 0.36 && hot < 0.08;
                const range = camCapsRef.current.exposure;
                if (range) {
                  const step = Math.max(range.step || 0.1, (range.max - range.min) / 16);
                  const cur = camSettingsRef.current.exposure;
                  const next = tooBright
                    ? Math.max(range.min, cur - step)
                    : tooDark
                    ? Math.min(range.max, cur + step)
                    : cur;
                  if (next !== cur) changeCamera('exposure', cameraStep(range, next));
                } else {
                  const cur = softBrightnessRef.current;
                  const next = tooDark
                    ? Math.min(2.4, cur * 1.08)
                    : tooBright && cur > 1
                    ? Math.max(1, cur * 0.93)
                    : cur;
                  if (Math.abs(next - cur) > 0.004) {
                    softBrightnessRef.current = next;
                    setSoftBrightness(next);
                  }
                }
              }
            }
            cvCostMsRef.current = performance.now() - cvStart;
          } else {
            currentPose = poseRef.current;
          }
        }
      }

      if (currentPose) {
        drawVisionOverlay(ctx, currentPose, verificationRef.current, cornersRef.current);
      } else if (cornersRef.current && (frozenRef.current || adjustingCornersRef.current)) {
        // Corners dragged into a shape no table can make: keep the handles so they can be fixed
        drawCornerHandles(ctx, cornersRef.current);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [changeCamera, clothColorId, drawVisionOverlay, engine, open, tableSizeId]);

  // ---------- Stage Pointer Handlers (Tap to Place Virtual Balls / Drag Corners / Sim Balls) ----------

  const getCanvasPoint = useCallback((clientX: number, clientY: number): ImagePoint | null => {
    const canvas = stageCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const size = stageLogicalSize(canvas);
    return {
      x: ((clientX - rect.left) / rect.width) * size.w,
      y: ((clientY - rect.top) / rect.height) * size.h,
    };
  }, []);

  const startReviewGesture = (e: React.PointerEvent<HTMLElement>, ball: SnapshotBall | null) => {
    if (!e.isPrimary || e.button !== 0 || reviewGesture.current) return;
    draggedMarker.current = false;
    const pt = getCanvasPoint(e.clientX, e.clientY);
    const pose = poseRef.current;
    if (!pt || !pose) return;
    const center = ball ? projectTable3D(pose, ball.u, ball.v, pose.ballRadiusM) : pt;
    reviewGesture.current = {
      pointerId: e.pointerId, ball, startX: e.clientX, startY: e.clientY,
      offset: { x: center.x - pt.x, y: center.y - pt.y }, moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const moveReviewGesture = (e: React.PointerEvent<HTMLElement>) => {
    const gesture = reviewGesture.current;
    if (!gesture || gesture.pointerId !== e.pointerId) return;
    if (!gesture.moved && Math.hypot(e.clientX - gesture.startX, e.clientY - gesture.startY) < 8) return;
    gesture.moved = true;
    draggedMarker.current = true;
    const pose = poseRef.current;
    const pt = getCanvasPoint(e.clientX, e.clientY);
    if (!gesture.ball || !pose || !pt) return;
    const felt = unprojectPixelToHeight(pose, pt.x + gesture.offset.x, pt.y + gesture.offset.y, pose.ballRadiusM);
    if (!felt) return;
    const ru = pose.ballRadiusM / pose.bedWidthM;
    const rv = pose.ballRadiusM / pose.bedHeightM;
    const u = Math.max(ru, Math.min(1 - ru, felt.u));
    const v = Math.max(rv, Math.min(1 - rv, felt.v));
    setFixBallId(null);
    noteHandEdit({ u, v }, gesture.ball.id);
    setPendingSnapshot((prev) => prev && ({
      ...prev, balls: prev.balls.map((b) => b.id === gesture.ball?.id ? { ...b, u, v } : b),
    }));
  };

  const endReviewGesture = (e: React.PointerEvent<HTMLElement>) => {
    const gesture = reviewGesture.current;
    if (!gesture || gesture.pointerId !== e.pointerId) return;
    if (e.type === 'pointerup') {
      moveReviewGesture(e);
      // Otherwise a subsequent corner adjustment can restore the original
      // detection as a second ball after the marker was dragged away.
      if (gesture.moved && gesture.ball) noteHandEdit(gesture.ball);
    } else if (gesture.moved && gesture.ball) {
      const original = gesture.ball;
      noteHandEdit(original, original.id);
      setPendingSnapshot((prev) => prev && ({
        ...prev, balls: prev.balls.map((b) => b.id === original.id ? original : b),
      }));
    }
    reviewGesture.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // Two fingers = pinch to zoom, like the phone's own camera
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (engine === 'camera' && !frozenRef.current && pointersRef.current.size === 2) {
      if (targetGesture.current?.original) {
        const original = targetGesture.current.original;
        arTargetsRef.current = arTargetsRef.current.map(b => b.id === original.id ? original : b);
        setArTargets(arTargetsRef.current);
      }
      targetGesture.current = null;
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = {
        startDist: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)),
        startZoom: camSettings.zoom,
        lastAt: 0,
      };
      setActiveCornerIdx(null);
      return;
    }

    const pt = getCanvasPoint(e.clientX, e.clientY);
    if (!pt) return;

    // 1. Adjust corners in camera mode (always available on a frozen snapshot)
    if (engine === 'camera' && (adjustingCorners || (frozenRef.current && !pendingSnapshot)) && cornersRef.current) {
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

    if (frozenRef.current) return;

    if (engine === 'camera' || placingBallType) {
      beginTarget(e);
      return;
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
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const pinch = pinchRef.current;
    if (pinch && pointersRef.current.size >= 2) {
      const [a, b] = [...pointersRef.current.values()];
      const ratio = Math.hypot(a.x - b.x, a.y - b.y) / pinch.startDist;
      const t = performance.now();
      if (t - pinch.lastAt > 50) {
        pinch.lastAt = t;
        handleZoomChange(pinch.startZoom * ratio);
      }
      return;
    }

    const pt = getCanvasPoint(e.clientX, e.clientY);
    if (!pt) return;

    if (activeCornerIdx !== null && cornersRef.current && stageCanvasRef.current) {
      const size = stageLogicalSize(stageCanvasRef.current);
      const next: QuadCorners = [...cornersRef.current] as QuadCorners;
      next[activeCornerIdx] = {
        x: Math.max(0, Math.min(size.w, pt.x)),
        y: Math.max(0, Math.min(size.h, pt.y)),
      };
      cornersRef.current = next;
      poseRef.current = solveTablePoseFromCorners(
        next,
        size.w,
        size.h,
        tableSizeId,
        undefined,
        cornerKindRef.current
      );
      return;
    }

    moveTarget(e);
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
    endTarget(e);
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    // Pocket snap: a dropped corner jumps to where the two cushion edges really meet
    const canvas = stageCanvasRef.current;
    if (activeCornerIdx !== null && cornersRef.current && canvas) {
      const { w: W, h: H } = stageLogicalSize(canvas);
      const fz = frozenRef.current;
      let detected: QuadCorners | null = null;
      if (fz) {
        detected = fz.detected ? scaleQuad(fz.detected, 1 / fz.k) : null;
      } else if (lastCamFrameRef.current) {
        const frame = lastCamFrameRef.current;
        const det = detectTableCornersAuto(frame.pixels, frame.w, frame.h, clothHintRef.current);
        if (det.autoDetected) detected = det.corners;
      }
      const snapped = snapCornerToDetected(
        cornersRef.current[activeCornerIdx],
        detected,
        Math.hypot(W, H) * 0.09
      );
      if (snapped.snapped) {
        const next: QuadCorners = [...cornersRef.current] as QuadCorners;
        next[activeCornerIdx] = snapped.point;
        cornersRef.current = next;
        poseRef.current = solveTablePoseFromCorners(
          next,
          W,
          H,
          tableSizeId,
          undefined,
          cornerKindRef.current
        );
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          try {
            navigator.vibrate(12);
          } catch {
            // ignore
          }
        }
      }
      if (fz) recomputeFrozenSnapshot();
    }

    setActiveCornerIdx(null);
    setDraggingSimBallId(null);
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
  const showPlacementHelp = engine === 'camera' && isLocked && !frozen && !adjustingCorners &&
    !drillPickerOpen && !camPanelOpen && !placingBallType && !showMap;
  const toleranceMm = AR_TOLERANCES[toleranceId].maxErrorMm;
  const disputed = showPlacementHelp && verification?.balls.find(b =>
    b.status === 'wrong-ball' && b.errorMm !== null && b.errorMm <= toleranceMm);
  const disputedTarget = disputed && arTargets.find(b => b.id === disputed.ballId);
  // At a shallow angle the projected centres can overlap while the ball
  // is still short of the spot. Show the remaining movement in that gap.
  const nearSpot = showPlacementHelp && verification?.balls.find(b =>
    b.ballId === homingRef.current.activeId && b.status === 'close' && b.errorMm !== null &&
    b.errorMm > toleranceMm && Math.hypot(b.nudgeDxPx, b.nudgeDyPx) <= Math.max(8, b.projection.radiusPx) * 2.6);

  function confirmOccupant(ballId: string) {
    // The live frame can be newer than the HUD by the time the tap arrives.
    const current = verificationRef.current?.balls.find(b => b.ballId === ballId);
    if (!current || current.status !== 'wrong-ball' || current.errorMm === null || current.errorMm > toleranceMm) return;
    memoryRef.current.set(ballId, { ...current.nextMemory, confirmedByUser: true });
  }

  const stage = stageCanvasRef.current;
  const stageSize = stage ? stageLogicalSize(stage) : { w: 1, h: 1 };
  const reviewPose = frozen && !adjustingCorners && pendingSnapshot ? poseRef.current : null;
  const markers = reviewPose ? pendingSnapshot!.balls.flatMap((ball) => {
    const p = projectTable3D(reviewPose, ball.u, ball.v, reviewPose.ballRadiusM);
    if (!p.visible) return [];
    const radius = reviewPose.K.fx * reviewPose.ballRadiusM / p.zCam;
    return [{ ball, p, radius }];
  }) : [];
  // Keep numbers off neighbouring balls and labels.
  const scale = stage && markers.length ? stage.clientWidth / stageSize.w : 1;
  const occupied = markers.map(({ p }) => ({ x: p.x * scale, y: p.y * scale }));
  const badgeOffsets = markers.map(({ p, radius, ball }) => {
    const gap = Math.max(11, radius * scale * 1.15) + 12;
    const side = gap + (ball.needsReview || ball.ballType === 'cue' ? 11 : 3);
    const offsets = [[0, -gap], [0, gap], [side, 0], [-side, 0]];
    const [x, y] = offsets.find(([dx, dy]) => occupied.every(pt =>
      Math.abs(pt.x - p.x * scale - dx) >= side - 1 || Math.abs(pt.y - p.y * scale - dy) >= gap - 1
    )) ?? offsets[0];
    occupied.push({ x: p.x * scale + x, y: p.y * scale + y });
    return { transform: `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))` };
  });
  const selected = markers.find(({ ball }) => ball.id === fixBallId);
  const toReview = markers.filter(({ ball }) => ball.needsReview);

  // Shared minimal bottom magic action bar (renders identically inside WebXR & Camera/Sim!)
  const mapGuide = open && showMap && arTargets.length > 0 && (
    <DiamondGuide balls={arTargets} close={() => setShowMap(false)} locked={engine === 'sim' ? new Set() : new Set([
      ...xrManualSpotted, ...activeVerif?.balls.filter(b => b.status === 'locked').map(b => b.ballId) ?? [],
    ])} />
  );
  const renderLockedActionBar = () => (
    <div className="w-full max-w-md mx-auto space-y-2 pointer-events-auto">
      {placingBallType && !pendingSnapshot && (
        <div className="rounded-2xl bg-zinc-950/95 shadow-xl">
          <BallRack game={game} balls={arTargets} pick={placingBallType} ballStyleId={ballStyleId}
            onPick={setPlacingBallType} onDropFromRack={placeTarget} />
          <div className="flex items-center gap-2 py-1 pl-3 pr-1 text-xs text-zinc-300">
            <span className="flex-1">{isLocked ? 'Tap the felt or drag a ball' : 'Fit the table inside the frame'}</span>
            {arTargets.length > 0 && (
              <button type="button" onClick={() => {
                const last = arTargetsRef.current.at(-1);
                syncTargets(arTargetsRef.current.slice(0, -1));
                if (last && fixTypes.includes(last.ballType)) setPlacingBallType(last.ballType);
              }} aria-label="Remove last ball" className="flex h-9 items-center gap-1 font-semibold text-emerald-300">
                <RotateCcw className="h-4 w-4" /> Remove last
              </button>
            )}
            <button type="button" onClick={() => setPlacingBallType(null)}
              className="h-9 rounded-xl bg-emerald-500 px-3 font-bold text-zinc-950">Done</button>
          </div>
        </div>
      )}

      {/* Loaded drill: step through its shots without opening the list */}
      {arDrill && arDrill.steps.length > 1 && !drillPickerOpen && !pendingSnapshot && (
        <div data-testid="ar-drill-stepper" className="flex items-center justify-center gap-2">
          <ShotStepper
            index={arDrillStep}
            count={arDrill.steps.length}
            onPrev={() => handleLoadDrillInAr(arDrill, arDrillStep - 1)}
            onNext={() => handleLoadDrillInAr(arDrill, arDrillStep + 1)}
            onOpenList={() => setDrillPickerOpen(true)}
          />
          <span className="min-w-0 truncate px-2.5 h-10 inline-flex items-center rounded-xl bg-zinc-950/90 border border-zinc-600 text-[12.5px] font-semibold text-zinc-100">
            <span className="truncate">{arDrill.steps[arDrillStep]?.label.replace(/^\d+\s*·\s*/, '')}</span>
          </span>
        </div>
      )}

      {/* Drill and shot picker: every drill at a glance, its shots listed under it */}
      {drillPickerOpen && (
        <div
          data-testid="ar-drill-sheet"
          className="max-h-[58dvh] rounded-xl bg-zinc-950/95 border border-zinc-600 shadow-2xl flex flex-col overflow-hidden"
        >
          <div className="flex items-center justify-between gap-3 pl-3 pr-1.5 pt-2 pb-1.5 border-b border-zinc-800">
            <h3 className="font-display text-[20px] leading-none font-semibold text-emerald-100">
              Pick a shot to set up
            </h3>
            <button
              type="button"
              aria-label="Close the drill list"
              onClick={() => setDrillPickerOpen(false)}
              className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-800"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="overflow-y-auto overscroll-contain px-2.5 py-2.5 space-y-3.5">
            {AR_DRILL_GROUPS.map(({ category, drills }) => (
              <section key={category} className="space-y-1.5">
                <h4 className="uppercase text-[12px] tracking-[0.09em] text-zinc-400 px-0.5">
                  {category}
                </h4>
                {drills.map((d) => {
                  const active = arDrill?.id === d.id;
                  const expanded = expandedDrillId === d.id && d.steps.length > 1;
                  const shownStep = active ? arDrillStep : 0;
                  return (
                    <div
                      key={d.id}
                      className={`rounded-lg border bg-zinc-900 ${
                        active ? 'border-emerald-300' : 'border-zinc-800'
                      }`}
                    >
                      <button
                        type="button"
                        data-testid={`ar-drill-${d.id}`}
                        aria-expanded={d.steps.length > 1 ? expanded : undefined}
                        onClick={() => {
                          if (d.steps.length > 1 && !expanded) setExpandedDrillId(d.id);
                          else handleLoadDrillInAr(d, 0);
                        }}
                        className="w-full flex items-center gap-3 p-1.5 text-left"
                      >
                        <MiniTablePreview
                          balls={d.steps[shownStep].balls}
                          clothColorId={clothColorId}
                          ballStyleId="classic"
                          className="w-[86px] h-[48px] flex-shrink-0"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block font-display text-[17px] leading-[1.1] font-semibold text-zinc-50 truncate">
                            {d.name}
                          </span>
                          <span className="mt-1 flex items-center gap-2 text-[11.5px] text-zinc-500">
                            <LevelPips level={d.difficulty} />
                            <span>
                              {d.steps.length} {d.steps.length === 1 ? 'shot' : 'shots'}
                            </span>
                          </span>
                        </span>
                        {d.steps.length > 1 && (
                          <ChevronDown
                            className={`w-4 h-4 mr-1 flex-shrink-0 text-zinc-500 transition-transform ${
                              expanded ? 'rotate-180' : ''
                            }`}
                          />
                        )}
                      </button>
                      {expanded && (
                        <div className="px-1.5 pb-1.5 space-y-1">
                          {d.steps.map((st, i) => {
                            const current = active && arDrillStep === i;
                            return (
                              <button
                                key={st.label}
                                type="button"
                                data-testid={`ar-drill-${d.id}-step-${i}`}
                                onClick={() => handleLoadDrillInAr(d, i)}
                                className={`w-full h-10 px-2 rounded-lg flex items-center gap-2.5 text-left ${
                                  current
                                    ? 'bg-emerald-300 text-zinc-950'
                                    : 'bg-zinc-800 text-zinc-100 active:bg-zinc-700'
                                }`}
                              >
                                <span
                                  className={`w-6 h-6 rounded-full flex-shrink-0 flex items-center justify-center font-display text-[14px] font-semibold ${
                                    current ? 'bg-zinc-950 text-emerald-200' : 'bg-zinc-950 text-zinc-200'
                                  }`}
                                >
                                  {i + 1}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
                                  {st.label.replace(/^\d+\s*·\s*/, '')}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            ))}
          </div>
        </div>
      )}

      {/* Snapshot result: one tap to shoot it virtually, open it, or log it as a shot frame */}
      {pendingSnapshot && (
        <div className="p-1.5 rounded-2xl bg-zinc-950/95 border border-emerald-400/50 backdrop-blur-xl shadow-2xl flex items-center gap-1.5">
          <div className="text-[11px] font-bold text-emerald-200 pl-1.5 pr-0.5 leading-tight text-center">
            <div className="text-base text-white leading-none">{pendingSnapshot.balls.length}</div>
            balls
          </div>
          <button
            type="button"
            data-testid="ar-snapshot-simulate"
            onClick={() => handleCommitSnapshot('simulate')}
            className="flex-1 h-11 rounded-xl bg-emerald-500 text-zinc-950 text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-lg"
          >
            <CueIcon className="w-4 h-4" />
            <span>Try shot</span>
          </button>
          {arDrill && (
            <button
              type="button"
              onClick={() => handleCommitSnapshot('grade-drill')}
              className="h-11 px-3 rounded-xl bg-amber-400 text-zinc-950 text-xs font-bold"
            >
              Grade
            </button>
          )}
          <button
            type="button"
            data-testid="ar-snapshot-open"
            onClick={() => handleCommitSnapshot('replace')}
            className="h-11 px-3 rounded-xl bg-white/10 text-white text-xs font-bold"
          >
            Open
          </button>
          <button
            type="button"
            onClick={() => handleCommitSnapshot('append-frame')}
            className="h-11 px-2.5 rounded-xl bg-white/10 text-white text-xs font-bold flex items-center gap-1"
          >
            <Layers className="w-3.5 h-3.5" />
            <span>+Shot</span>
          </button>
          <button
            type="button"
            onClick={() => (frozenRef.current ? unfreeze() : setPendingSnapshot(null))}
            aria-label="Retake snapshot"
            className="w-10 h-11 rounded-xl bg-white/10 text-zinc-200 flex items-center justify-center"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Frozen still where the table could not be found automatically */}
      {frozen && !pendingSnapshot && (
        <div className="p-1.5 pl-3 rounded-2xl bg-zinc-950/95 border border-sky-400/50 backdrop-blur-xl shadow-2xl flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-white">
            <Move className="w-4 h-4 text-sky-300" />
            <span>Drag corners to the pockets</span>
          </div>
          <button
            type="button"
            onClick={unfreeze}
            className="h-10 px-3 rounded-xl bg-white/10 text-zinc-100 text-xs font-bold flex items-center gap-1.5"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Retake</span>
          </button>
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

      {/* Capture / Map & Shoot: one big button. Spot / Drill: the 4-button bar. */}
      {frozen || placingBallType || pendingSnapshot ? null : intent === 'capture' ||
        intent === 'simulate' ? (
        <div className="flex justify-center">
          <button
            type="button"
            data-testid="ar-snapshot-btn"
            onClick={handleTriggerSnapshot}
            className="flex items-center gap-3 rounded-full bg-[#ead9af] text-[#181510] pr-6 pl-1.5 py-1.5 font-bold text-sm shadow-xl"
          >
            <span className="grid place-items-center rounded-full w-10 h-10 bg-[#151512] text-[#ead9af]"><Camera className="w-5 h-5" /></span>
            <span>{intent === 'simulate' ? 'Map table' : 'Take snapshot'}</span>
          </button>
        </div>
      ) : (
      <div className="p-1.5 rounded-2xl bg-zinc-950/88 border border-white/15 backdrop-blur-xl shadow-2xl flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => {
            setDrillPickerOpen(false);
            setPlacingBallType(fixTypes.find(t => freeBall(t, arTargets)) ?? 'cue');
          }}
          className={`flex-1 h-10 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
            placingBallType
              ? 'bg-emerald-500 text-zinc-950'
              : 'bg-white/8 text-zinc-100 hover:bg-white/15'
          }`}
        >
          <PlusCircle className="w-4 h-4" />
          <span>Ball</span>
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
          className="flex-1 h-10 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors bg-sky-500/20 border border-sky-400/40 text-sky-200 hover:bg-sky-500/30"
        >
          <Camera className="w-4 h-4" />
          <span>Scan</span>
        </button>
        {arTargets.length > 0 && <button type="button" className="px-2 h-10 text-xs font-bold text-amber-200"
          onClick={() => setShowMap(true)}>Diamonds</button>}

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
      )}
    </div>
  );

  const startingXr = engine === 'webxr' && xrState.phase === 'idle';
  const startup = (
    <div role="dialog" aria-modal="true" aria-label="Camera startup"
      onPointerDown={e => e.stopPropagation()}
      className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto bg-black/85 p-5 backdrop-blur-md">
      <div className="flex w-full max-w-xs flex-col items-center gap-3 text-center text-white">
        <ScanEye className="h-9 w-9 text-emerald-300 motion-safe:animate-pulse" />
        {cameraError ? <>
          <h2 className="text-xl font-semibold">Camera unavailable</h2>
          <p role="alert" className="text-sm text-zinc-300">{cameraError}</p>
          <button className="w-full rounded-xl bg-emerald-300 p-3 font-bold text-zinc-950"
            onClick={() => void startCamera()}>Try again</button>
          {arTargets.length > 0 && <button className="w-full rounded-xl bg-white/10 p-3"
            onClick={() => setShowMap(true)}>Diamond guide</button>}
          {intent === 'spot' || intent === 'drill' ?
            <button className="p-2" onClick={() => startSimFallback(arTargets)}>Practice preview</button> :
            <button className="p-2" onClick={() => { closeAll(); onOpenPhotoScanner?.(); }}>Use a photo</button>}
        </> : <>
          <p role="status" className="text-lg font-semibold">{startingXr ? 'Opening AR…' : 'Opening camera…'}</p>
          {startingXr && <button onClick={() => void leaveWalkUp()} className="rounded-xl bg-white/10 p-3">Use camera</button>}
        </>}
        <button className="px-6 py-3 text-zinc-300" onClick={() => { closeAll(); onBack(intent); }}>Cancel</button>
      </div>
      {mapGuide}
    </div>
  );

  // Guard unused feature flag constant cleanly
  void ENABLE_CARD_SCALE_CHECK;

  return (
    <>
      {/* Eagerly mounted hidden video for instant iOS/Camera fallback */}
      <video ref={videoRef} playsInline muted className="fixed top-0 left-0 h-px w-px opacity-0 pointer-events-none" />
      {open && engine === 'idle' && startup}

      {/* EAGERLY MOUNTED WEBXR DOM OVERLAY ROOT (hidden until engine === 'webxr' so requestSession starts on 1st click!) */}
      <div
        ref={xrOverlayRootRef}
        onPointerDown={e => {
          if (drillPickerOpen) setDrillPickerOpen(false);
          else beginTarget(e);
        }}
        onPointerMove={moveTarget}
        onPointerUp={endTarget}
        onPointerCancel={endTarget}
        className={`fixed inset-0 z-[70] flex flex-col justify-between select-none ${
          open && engine === 'webxr' ? 'pointer-events-auto' : 'hidden pointer-events-none'
        }`}
      >
        <canvas
          ref={xrOverlayCanvasRef}
          className="absolute inset-0 w-full h-full touch-none"
        />

        {startingXr ? startup : engine === 'webxr' && mapGuide}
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
                  ? 'Hold steady'
                  : 'Frame the table or pin a far corner'
                : xrState.phase === 'anchor-2'
                ? 'Aim along the rail to the next corner'
                : totalTargets > 0
                ? allLocked
                  ? `All ${totalTargets} in place ✓`
                  : `${lockedCount}/${totalTargets} in place`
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
              onClick={() => void leaveWalkUp()}
              aria-label="Back to camera view"
              className="h-9 px-2.5 rounded-2xl bg-zinc-950/85 border border-sky-400/40 text-sky-200 text-[11px] font-bold flex items-center gap-1 backdrop-blur-xl"
            >
              <Camera className="w-4 h-4" />
              <span>Camera</span>
            </button>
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
                        <span>{b.groupOnly ? groupOf(b.ballType) : meta.isCue ? 'Cue' : getBallLabel(b.ballType)}</span>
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
          {/* The live preview, detector and snapshot all use the same camera crop. */}
          <div className="absolute inset-0 m-auto" key={engine}>
            <canvas
              ref={stageCanvasRef}
              onPointerDown={reviewPose ? (e) => startReviewGesture(e, null) : handleStagePointerDown}
              onPointerMove={reviewPose ? moveReviewGesture : handleStagePointerMove}
              onPointerUp={reviewPose ? endReviewGesture : handleStagePointerUp}
              onPointerCancel={reviewPose ? endReviewGesture : handleStagePointerUp}
              onClick={reviewPose ? e => {
                // Let the tap finish before mounting the editor under the finger.
                if (draggedMarker.current) return;
                const point = getCanvasPoint(e.clientX, e.clientY);
                if (point) addSnapshotBall(point);
              } : undefined}
              className="absolute inset-0 w-full h-full touch-none"
            />
            {stage && markers.map(({ ball, p, radius }, index) => (
              <button key={ball.id} type="button"
                aria-label={`${ball.groupOnly ? groupOf(ball.ballType) : ball.ballType === 'cue' ? 'Cue' : getBallLabel(ball.ballType)} ball${ball.needsReview ? ', check identity' : ''}`}
                aria-haspopup="dialog"
                onPointerDown={(e) => startReviewGesture(e, ball)}
                onPointerMove={moveReviewGesture}
                onPointerUp={endReviewGesture}
                onPointerCancel={endReviewGesture}
                onLostPointerCapture={endReviewGesture}
                onClick={(e) => { if (!draggedMarker.current || e.detail === 0) setFixBallId(ball.id); }}
                style={{
                  left: `${100 * p.x / stageSize.w}%`, top: `${100 * p.y / stageSize.h}%`,
                  width: `max(21px, ${230 * radius / stageSize.w}%)`,
                }}
                className={`absolute aspect-square -translate-x-1/2 -translate-y-1/2 touch-none rounded-full border-2 bg-transparent cursor-grab active:cursor-grabbing ${ball.needsReview ? 'border-amber-300' : 'border-felt-300/80'}`}>
                <span style={badgeOffsets[index]} className={`absolute top-1/2 left-1/2 rounded-full min-w-4 px-1 text-[10px] leading-4 shadow-md font-bold whitespace-nowrap ${ball.needsReview ? 'bg-amber-300 text-zinc-950' : 'bg-zinc-950/85 text-white'}`}>
                  {ball.groupOnly ? groupOf(ball.ballType) : ball.ballType === 'cue' ? 'Cue' : getBallLabel(ball.ballType)}{ball.needsReview && '?'}
                </span>
              </button>
            ))}
          </div>
          {selected && pendingSnapshot && frozenRef.current && (
            <SnapshotBallPicker key={selected.ball.id} ball={selected.ball}
              balls={pendingSnapshot.balls} types={fixTypes} poolSet={pendingSnapshot.poolSet}
              frame={frozenRef.current} center={selected.p} radius={selected.radius}
              onChoose={handleFixBallType} onClose={() => setFixBallId(null)} onRemove={handleFixBallRemove} />
          )}

          {/* Tap anywhere outside an open pop-over to close it */}
          {(camPanelOpen || drillPickerOpen) && (
            <div
              className="absolute inset-0 z-[5]"
              onPointerDown={() => {
                setCamPanelOpen(false);
                setDrillPickerOpen(false);
              }}
            />
          )}

          {/* Floating Minimal Top Bar */}
          <div className="relative z-10 px-3 pt-[max(0.6rem,env(safe-area-inset-top))] flex items-center justify-between gap-2 pointer-events-none">
            <div className="pointer-events-auto px-3 py-1.5 rounded-2xl bg-zinc-950/80 border border-white/15 backdrop-blur-xl flex items-center gap-2 text-xs font-bold text-white shadow-xl">
              <ScanEye className="w-4 h-4 text-emerald-400" />
              <span>
                {engine === 'sim' && !pendingSnapshot
                  ? 'Practice preview'
                  : frozen
                  ? adjustingCorners || !pendingSnapshot
                    ? 'Set the corners'
                    : toReview.length ? (
                      <button type="button" className="text-amber-300 min-h-6"
                        onClick={() => setFixBallId(toReview[0].ball.id)}>
                        Review {toReview.length} {toReview.length === 1 ? 'ball' : 'balls'} →
                      </button>
                    )
                    : 'Tap to edit · drag to move'
                  : !isLocked
                  ? engine === 'camera' && tableStatus === 'clipped'
                    ? 'Fit the whole table in view'
                    : 'Point at the table…'
                  : totalTargets > 0
                  ? allLocked
                    ? `All ${totalTargets} in place ✓`
                    : `${lockedCount}/${totalTargets} in place`
                  : engine === 'camera' && tableStatus === 'clipped'
                  ? zoomRange.min < camSettings.zoom ? 'Zoom out to fit the table' : 'Raise the phone to fit the table'
                  : engine === 'camera' && tableStatus === 'low-angle'
                  ? 'Raise the phone for a clearer view'
                  : engine === 'sim'
                  ? '3D AR Sim'
                  : `${TABLE_SIZES[tableSizeId].shortLabel} Locked ✓`}
              </span>
              {isLocked && totalTargets > 0 && !frozen && (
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
              {frozen && pendingSnapshot && (
                <button type="button" onClick={() => { setFixBallId(null); setAdjustingCorners(!adjustingCorners); }}
                  aria-label={adjustingCorners ? 'Finish adjusting corners' : 'Adjust table corners'}
                  aria-pressed={adjustingCorners}
                  className="h-9 px-2.5 rounded-2xl bg-zinc-950/80 border border-white/15 text-white text-xs font-bold">
                  {adjustingCorners ? 'Done' : <Move className="w-4 h-4" />}
                </button>
              )}
              {engine === 'camera' && !frozen && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      if (adjustingCorners) setCornersLocked(false);
                      setAdjustingCorners(v => !v);
                    }}
                    aria-label="Adjust corners"
                    className={`w-9 h-9 rounded-2xl border flex items-center justify-center backdrop-blur-xl ${
                      adjustingCorners
                        ? 'bg-sky-500 text-zinc-950 border-sky-300'
                        : 'bg-zinc-950/80 text-zinc-200 border-white/15'
                    }`}
                  >
                    <Move className="w-4 h-4" />
                  </button>
                  {webXrSupported && (intent === 'spot' || intent === 'drill') && (
                    <button
                      type="button"
                      onClick={startWalkUp}
                      title="Walk-up mode (beta): pin the table in 3D and walk right up to it"
                      aria-label="Walk-up mode (beta)"
                      className="w-9 h-9 rounded-2xl bg-zinc-950/80 border border-white/15 text-emerald-300 flex items-center justify-center backdrop-blur-xl"
                    >
                      <Footprints className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => startSimFallback(arTargets)}
                    title="Practice simulator"
                    aria-label="Practice simulator"
                    className="hidden lg:flex w-9 h-9 rounded-2xl bg-zinc-950/80 border border-white/15 text-amber-300 items-center justify-center backdrop-blur-xl"
                  >
                    <Play className="w-4 h-4" />
                  </button>
                </>
              )}

              {onOpenPhotoScanner && !frozen && (
                <button
                  type="button"
                  data-testid="ar-import-photo-btn"
                  onClick={() => {
                    closeAll();
                    onOpenPhotoScanner();
                  }}
                  title="Import existing table photo from gallery"
                  aria-label="Import existing table photo"
                  className="h-9 px-2.5 rounded-2xl bg-zinc-950/80 hover:bg-zinc-900 border border-sky-400/35 text-sky-200 text-xs font-bold flex items-center gap-1.5 backdrop-blur-xl"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-sky-300" />
                  <span className="hidden sm:inline">Photo</span>
                </button>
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

          {/* Camera chips, always in view: tapping EITHER Lighting OR Zoom opens the unified camera controls */}
          {engine === 'camera' && !frozen && (
            <div className="relative z-10 mt-2 ml-3 self-start flex items-center gap-0.5 rounded-full bg-zinc-950/85 px-1 backdrop-blur-lg">
              <button
                type="button"
                data-testid="ar-camera-settings"
                onClick={() => setCamPanelOpen((v) => !v)}
                aria-expanded={camPanelOpen}
                aria-label="Lighting and zoom controls"
                className="h-9 px-2.5 flex items-center gap-1.5 text-xs font-semibold text-white"
              >
                <Sun className={`w-4 h-4 ${camPanelOpen ? '' : 'text-amber-300'}`} />
                <span>{autoLight ? 'Auto' : 'Manual'}</span>
              </button>
              <button
                type="button"
                data-testid="ar-camera-zoom-chip"
                onClick={() => setCamPanelOpen((v) => !v)}
                aria-expanded={camPanelOpen}
                aria-label="Zoom and camera controls"
                className="h-9 px-2.5 flex items-center gap-1.5 text-xs font-semibold tabular-nums text-white"
              >
                <ZoomIn className="w-4 h-4" />
                <span>{camSettings.zoom.toFixed(1)}×</span>
              </button>
              {zoomRange.min < 1 && !camPanelOpen && camSettings.zoom > zoomRange.min && (
                <button type="button" onClick={() => handleZoomChange(zoomRange.min)}
                  className="h-9 rounded-2xl border border-sky-300/50 bg-zinc-950/80 px-3 text-xs font-bold text-sky-200">
                  Wide {zoomRange.min}×
                </button>
              )}
              {camCaps.torch && (
                <button
                  type="button"
                  onClick={handleTorchToggle}
                  aria-label="Phone light"
                  className={`w-9 h-9 rounded-2xl border flex items-center justify-center backdrop-blur-xl ${
                    camSettings.torch
                      ? 'bg-amber-400 text-zinc-950 border-amber-200'
                      : 'bg-zinc-950/80 text-zinc-200 border-white/15'
                  }`}
                >
                  <Flashlight className="w-4 h-4" />
                </button>
              )}
            </div>
          )}

          {engine === 'camera' && camPanelOpen && !frozen && (
            <div
              data-testid="ar-camera-panel"
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute z-20 top-[calc(6rem+env(safe-area-inset-top))] left-3 max-h-[calc(100dvh-7rem-env(safe-area-inset-top))] overflow-y-auto overscroll-contain w-[min(20.5rem,calc(100%-1.5rem))] p-3 rounded-2xl bg-zinc-950/95 border border-white/15 backdrop-blur-xl shadow-2xl space-y-3"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                <span>Camera controls</span>
                <button
                  type="button"
                  onClick={() => setCamPanelOpen(false)}
                  aria-label="Close camera controls"
                  className="w-6 h-6 -mr-1 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {lenses.length > 1 && (
                <select value={lensId} aria-label="Camera lens"
                  className="w-full rounded-lg border border-white/20 bg-zinc-900 px-2 py-2 text-xs text-white"
                  onChange={e => void startCamera(e.target.value)}>
                  {!lensId && <option value="" disabled>Choose lens</option>}
                  {lenses.map((lens, i) => <option key={lens.deviceId} value={lens.deviceId}>
                    {lens.label || `Camera ${i + 1}`}
                  </option>)}
                </select>
              )}
              <div className="flex items-center gap-2 text-zinc-200">
                <Sun className="w-4 h-4 flex-shrink-0 text-amber-300" />
                <button
                  type="button"
                  onClick={() => setAutoLight((v) => !v)}
                  aria-pressed={autoLight}
                  className={`flex-shrink-0 h-7 px-2.5 rounded-lg text-[11px] font-extrabold border ${
                    autoLight
                      ? 'bg-amber-400 text-zinc-950 border-amber-200'
                      : 'bg-white/8 text-zinc-300 border-white/15'
                  }`}
                >
                  Auto
                </button>
                {camCaps.exposure ? (
                  <input
                    type="range"
                    aria-label="Brightness"
                    min={camCaps.exposure.min}
                    max={camCaps.exposure.max}
                    step={camCaps.exposure.step}
                    value={camSettings.exposure}
                    onChange={(e) => handleExposureChange(Number(e.target.value))}
                    className="flex-1 min-w-0 accent-amber-400"
                  />
                ) : (
                  <input
                    type="range"
                    aria-label="Brightness"
                    min={0.5}
                    max={2.4}
                    step={0.05}
                    value={softBrightness}
                    onChange={(e) => {
                      setAutoLight(false);
                      setSoftBrightness(Number(e.target.value));
                    }}
                    className="flex-1 min-w-0 accent-amber-400"
                  />
                )}
                <span className="text-[11px] text-amber-200 tabular-nums">
                  {camCaps.exposure ? `${camSettings.exposure.toFixed(1)} EV` : `View ${Math.round(softBrightness * 100)}%`}
                </span>
              </div>
              {camCaps.temperature && (
                <div className="space-y-1">
                  <div className="flex justify-between items-center text-xs font-semibold text-zinc-200">
                    <span>White balance {camSettings.temperature !== null && `· ${camSettings.temperature} K`}</span>
                    <button type="button" aria-pressed={camSettings.temperature === null}
                      onClick={() => changeCamera('temperature', null)}
                      className="rounded-lg px-2.5 h-7 bg-white/10 aria-pressed:bg-sky-400 aria-pressed:text-zinc-950">Auto</button>
                  </div>
                  <input type="range" aria-label="White balance in kelvin"
                    min={camCaps.temperature.min} max={camCaps.temperature.max} step={camCaps.temperature.step}
                    value={camSettings.temperature ?? cameraStep(camCaps.temperature, 5000)}
                    onChange={e => changeCamera('temperature', Number(e.target.value))}
                    className="w-full accent-sky-300" />
                </div>
              )}
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-zinc-200">
                  <ZoomIn className="w-4 h-4 flex-shrink-0 text-sky-300" />
                  <input
                    type="range"
                    aria-label="Zoom"
                    min={zoomRange.min}
                    max={zoomRange.max}
                    step={zoomRange.step}
                    value={camSettings.zoom}
                    onChange={(e) => handleZoomChange(Number(e.target.value))}
                    className="flex-1 min-w-0 accent-sky-400"
                  />
                  <span className="w-9 text-right text-[11px] font-bold tabular-nums">
                    {camSettings.zoom.toFixed(1)}×
                  </span>
                </div>
                <div className="flex items-center gap-1.5 pl-6">
                  {[...new Set([zoomRange.min, 0.6, 1, 2, 3].filter(z => z >= zoomRange.min && z <= zoomRange.max)
                    .map(z => cameraStep(zoomRange, z)))]
                    .map((preset) => {
                      const active = Math.abs(camSettings.zoom - preset) < 0.08;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => handleZoomChange(preset)}
                          className={`flex-1 h-7 rounded-lg text-[11px] font-bold tabular-nums border transition-colors ${
                            active
                              ? 'bg-sky-400 text-zinc-950 border-sky-200'
                              : 'bg-white/8 text-zinc-200 border-white/12 hover:bg-white/15'
                          }`}
                        >
                          {preset}×
                        </button>
                      );
                    })}
                </div>
              </div>
              {(zoomRange.min >= 1 || !camCaps.temperature) && (
                <p className="text-[11px] leading-snug text-zinc-300">
                  Missing a lens or white balance? Use your phone’s Camera app, then import with Photo.
                </p>
              )}
            </div>
          )}

          {statusBanner && (
            <div className="relative z-10 mt-2 self-center px-3.5 py-1.5 rounded-full bg-zinc-950/90 border border-emerald-400/45 text-xs font-bold text-emerald-200 shadow-2xl">
              {statusBanner}
            </div>
          )}

          {mapGuide}
          {/* Bottom Magic Action Bar */}
          <div className="relative z-10 mt-auto px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pointer-events-none">
            {disputed && disputedTarget && disputed.detectedType ? (
              <div className="pointer-events-auto mx-auto mb-2 flex w-fit items-center gap-3 rounded-full bg-zinc-950/95 pl-4 pr-1 py-1 text-sm font-semibold text-white shadow-lg">
                <span>Seeing {getBallLabel(disputed.detectedType)}</span>
                <button type="button" onClick={() => confirmOccupant(disputed.ballId)}
                  className="flex h-10 items-center gap-1.5 rounded-full bg-emerald-300 px-3 font-bold text-zinc-950">
                  <CheckCircle2 className="h-4 w-4" />
                  Confirm {disputedTarget.groupOnly ? groupOf(disputedTarget.ballType) : getBallLabel(disputedTarget.ballType)}
                </button>
              </div>
            ) : nearSpot && (
              <div className="mx-auto mb-2 w-fit rounded-full bg-zinc-950/95 px-4 py-2 text-sm font-bold text-amber-200 shadow-lg">
                {nearSpot.nudgeText}
              </div>
            )}
            {renderLockedActionBar()}
          </div>
        </div>
      )}
    </>
  );
});

export default ArSpotterModal;
