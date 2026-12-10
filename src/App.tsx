import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronUp,
  Dices,
  Download,
  Eye,
  EyeOff,
  FlipVertical2,
  Grid3X3,
  Hand,
  Image as ImageIcon,
  LayoutGrid,
  Maximize,
  Minimize,
  Palette,
  Pencil,
  Redo2,
  RefreshCw,
  RotateCw,
  ScanEye,
  Target,
  Trash2,
  Undo2,
  Save,
  ScanLine,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import CueIcon from '@/components/CueIcon';
import type {
  Annotation,
  BallStyleId,
  BallType,
  ClothColorId,
  ClothSpeedId,
  CueSpeed,
  CueTipState,
  Drill,
  DrillProgress,
  FeltPoint,
  PlacedBall,
  SavedDiagram,
  ShotCueMode,
  ShotFrame,
  ShotSimulationResult,
  StrokeStyle,
  TableBrandId,
  TableSizeId,
  TextAnnotation,
  ToolMode,
} from '@/types/tangent';
import {
  generateEightBallRack,
  generateNineBallRack,
  generateRandomLayout,
  generateSnookerRack,
  generateTenBallRack,
  scatterBalls,
  resolveBallPlaceFelt,
  sanitizeAllBalls,
} from '@/lib/ball-placement';
import { simulateShot } from '@/lib/billiards-physics';
import { playCueStrike, playJumpStrike, playSimSoundEvent, preloadPoolAudio } from '@/lib/pool-audio';
import { gradeDrillOutcome, type DrillScanGrade } from '@/lib/table-scanner';
import {
  CLOTH_SPEEDS,
  feltToTablePx,
  getBallRadiusPx,
  TABLE_SIZES,
} from '@/lib/table-spec';
import {
  claimOrbHints,
  decodeShareHash,
  encodeShareHash,
  loadDrillProgress,
  loadPrefs,
  PATH_MODE_ORDER,
  loadSavedDiagrams,
  markOrbOpened,
  saveDrillProgress,
  savePrefs,
  saveSavedDiagrams,
  type OrbHintId,
  type UserPrefs,
} from '@/lib/storage';
import { exportDiagramToPng } from '@/lib/export-png';
import { getPocketOverlayUrl, pocketArtVariantFor } from '@/lib/pocket-art';
import { computeGhostBallFelt, describeCueTip } from '@/lib/geometry';
import { BACK_PRIORITY, useBackDismiss } from '@/lib/back-stack';
import {
  SHORT_LANDSCAPE_QUERY,
  useAppUpdateChecker,
  useFitLevel,
  useFullscreen,
  useInstallPrompt,
  useMediaQuery,
} from '@/lib/app-shell';
import TableCanvas, {
  TABLE_ASSET_SRCS,
  type TableCanvasHandle,
} from '@/components/TableCanvas';
import BallRack, { type QuickRackPreset } from '@/components/BallRack';
import ToolRadialDisc, {
  CURVE_BEND_PRESETS,
  DRAW_COLOR_SWATCHES,
  type CurveBendPreset,
} from '@/components/ToolRadialDisc';
import CueSpinPad from '@/components/CueSpinPad';
import ShotStepper from '@/components/ShotStepper';
import SceneStrip from '@/components/SceneStrip';
import DrillCoachBar from '@/components/DrillCoachBar';
import ShotLabBar from '@/components/ShotLabBar';
import StudioDrawer, { type DrawerTab } from '@/components/StudioDrawer';
import TableScannerModal, { type ScanImportPayload } from '@/components/TableScannerModal';
import ArSpotterModal, {
  type ArSnapshotImport,
  type ArSpotterHandle,
} from '@/components/ArSpotterModal';
import RadialNavWheel, { type ArEntryIntent } from '@/components/RadialNavWheel';

const MAX_HISTORY = 40;

function createEmptyFrame(label: string = 'Shot 1'): ShotFrame {
  return {
    id: `frame-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label,
    balls: [],
    annotations: [],
    cueTip: { tipX: 0, tipY: 0, speed: 3, enabled: false },
  };
}

interface WorkspaceSnapshot {
  title: string;
  frames: ShotFrame[];
  activeFrameIndex: number;
  activeDrill: Drill | null;
  drillStepIndex: number;
}

const CLOTH_SPEED_ORDER: readonly ClothSpeedId[] = ['fast', 'medium', 'slow'];

/** Keeps a closing panel mounted just long enough to play its exit animation. */
function usePresence(open: boolean, exitMs: number): boolean {
  const [lingering, setLingering] = useState(open);
  useEffect(() => {
    if (open) {
      setLingering(true);
      return;
    }
    const timer = setTimeout(() => setLingering(false), exitMs);
    return () => clearTimeout(timer);
  }, [open, exitMs]);
  return open || lingering;
}

/** True when a pointer event landed inside the named pop-over (or something that belongs to it). */
function isWithinPopover(target: EventTarget | null, name: string): boolean {
  return target instanceof Element && Boolean(target.closest(`[data-popover~="${name}"]`));
}
const STROKE_STYLE_ORDER: readonly StrokeStyle[] = ['solid', 'dashed', 'dotted'];

export default function App() {
  const [prefs, setPrefs] = useState<UserPrefs>(() => loadPrefs());
  const [title, setTitle] = useState('Untitled Shot');
  const [frames, setFrames] = useState<ShotFrame[]>(() => [createEmptyFrame('Shot 1')]);
  const [activeFrameIndex, setActiveFrameIndex] = useState(0);

  const [undoStack, setUndoStack] = useState<WorkspaceSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<WorkspaceSnapshot[]>([]);

  const [activeDrill, setActiveDrill] = useState<Drill | null>(null);
  const [drillStepIndex, setDrillStepIndex] = useState(0);
  const [showDrillGuide, setShowDrillGuide] = useState(true);
  const [drillProgress, setDrillProgress] = useState<Record<string, DrillProgress>>(() =>
    loadDrillProgress()
  );

  const [isPortrait, setIsPortrait] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 && window.innerHeight >= window.innerWidth : true
  );
  const [zoomLevel, setZoomLevel] = useState(1);

  // Sleek mobile-first collapsible HUD + Twin-Thumb Radial Discs + Auto-Fade state
  const [radialWheelOpen, setRadialWheelOpen] = useState(false);
  const [toolDiscOpen, setToolDiscOpen] = useState(false);
  const [rackOpen, setRackOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : false
  );
  const [hudHidden, setHudHidden] = useState(false);
  const [shotListOpen, setShotListOpen] = useState(false);
  const [isTableInteracting, setIsTableInteracting] = useState(false);
  const [isRackLifting, setIsRackLifting] = useState(false);

  // Automatically track phone portrait <-> desktop/landscape viewport transitions
  useEffect(() => {
    let lastNarrow = window.innerWidth < 768;
    const onResize = () => {
      const narrow = window.innerWidth < 768;
      if (narrow !== lastNarrow) {
        lastNarrow = narrow;
        setIsPortrait(narrow && window.innerHeight >= window.innerWidth);
        setRackOpen(!narrow);
      } else if (narrow) {
        setIsPortrait(window.innerHeight >= window.innerWidth);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const [toolMode, setToolMode] = useState<ToolMode>('move');
  const [drawColor, setDrawColor] = useState('#fbbf24');
  const [drawStrokeStyle, setDrawStrokeStyle] = useState<StrokeStyle>('solid');
  const [drawArrowEnd, setDrawArrowEnd] = useState(true);
  const [curveBendPreset, setCurveBendPreset] = useState<CurveBendPreset>('gentle');
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);

  // Physics Shot Lab state
  const [aimTargetFelt, setAimTargetFelt] = useState<FeltPoint | null>(null);
  const [replaySim, setReplaySim] = useState<ShotSimulationResult | null>(null);
  const [replayTime, setReplayTime] = useState(0);
  const [isReplayPlaying, setIsReplayPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<0.25 | 0.5 | 1>(1);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('drills');
  const [spinPadOpen, setSpinPadOpen] = useState(false);
  // After a shot, tapping away tucks the replay panel into a slim pill
  const [shotPanelCollapsed, setShotPanelCollapsed] = useState(false);
  // First-use discovery cue on the two corner menus (phones only, a few launches at most)
  const [orbHints, setOrbHints] = useState<{
    ids: OrbHintId[];
    phase: 'show' | 'fade';
  } | null>(null);
  // Height of the bottom control stack, so the table can sit exactly above the Shot Lab
  const bottomStackRef = useRef<HTMLDivElement>(null);
  const [bottomStackHeight, setBottomStackHeight] = useState(0);
  const [pendingTextPoint, setPendingTextPoint] = useState<FeltPoint | null>(null);
  const [pendingTextValue, setPendingTextValue] = useState('');
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);

  // Camera Table Scanner + Cinematic Real->Virtual Crossfade + Before/After Drill Grade
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerDrillMode, setScannerDrillMode] = useState(false);
  const [scanOverlayUrl, setScanOverlayUrl] = useState<string | null>(null);
  const [scanOverlayOpacity, setScanOverlayOpacity] = useState(0);
  const [scanOverlayAnimated, setScanOverlayAnimated] = useState(false);
  const [scanSliderExpanded, setScanSliderExpanded] = useState(true);
  const [drillScanGrade, setDrillScanGrade] = useState<DrillScanGrade | null>(null);

  const [savedDiagrams, setSavedDiagrams] = useState<SavedDiagram[]>(() => loadSavedDiagrams());
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [isDraggingTableBall, setIsDraggingTableBall] = useState(false);
  const [isOverRemoveZone, setIsOverRemoveZone] = useState(false);

  const tableRef = useRef<TableCanvasHandle>(null);
  const arSpotterRef = useRef<ArSpotterHandle>(null);
  const removeZoneRef = useRef<HTMLDivElement>(null);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const activeIdxRef = useRef(activeFrameIndex);
  activeIdxRef.current = activeFrameIndex;
  const titleRef = useRef(title);
  titleRef.current = title;
  const activeDrillRef = useRef(activeDrill);
  activeDrillRef.current = activeDrill;
  const drillStepIndexRef = useRef(drillStepIndex);
  drillStepIndexRef.current = drillStepIndex;

  const lastDrawToolRef = useRef<ToolMode>('object-line');
  const userPickedColorRef = useRef(false);
  const replayTimeRef = useRef(0);
  const gradedReplayRef = useRef<ShotSimulationResult | null>(null);
  const scanCollapseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeFrame = frames[activeFrameIndex] ?? frames[0];
  const displayBalls = useMemo(
    () => (replaySim ? replaySim.finalBalls : activeFrame.balls),
    [activeFrame.balls, replaySim]
  );
  const hasTableContent =
    displayBalls.length > 0 || activeFrame.annotations.length > 0 || frames.length > 1;
  // Pool drills use an 8ft scale without permanently overwriting a user's saved 12ft-snooker preference!
  const effectiveTableSizeId: TableSizeId =
    activeDrill && prefs.tableSizeId === '12ft-snooker' ? '8ft' : prefs.tableSizeId;
  const isSnooker = TABLE_SIZES[effectiveTableSizeId].isSnooker;

  const notify = useCallback((message: string) => {
    setToastMsg(message);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 2600);
    return () => clearTimeout(t);
  }, [toastMsg]);

  useEffect(() => {
    savePrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    const shared = decodeShareHash(window.location.hash);
    if (shared) {
      setTitle(shared.title || 'Shared Shot');
      setFrames(shared.frames);
      setActiveFrameIndex(0);
      setPrefs((p) => ({
        ...p,
        tableSizeId: shared.tableSizeId || p.tableSizeId,
        tableBrandId: shared.tableBrandId || p.tableBrandId,
        clothColorId: shared.clothColorId || p.clothColorId,
        clothSpeedId: shared.clothSpeedId || p.clothSpeedId,
        ballStyleId: shared.ballStyleId || p.ballStyleId,
      }));
      notify(`Loaded shared diagram: "${shared.title || 'Shared Shot'}"`);
    }
  }, [notify]);

  useEffect(() => {
    return () => {
      if (scanCollapseTimerRef.current) clearTimeout(scanCollapseTimerRef.current);
    };
  }, []);

  const clearReplay = useCallback(() => {
    replayTimeRef.current = 0;
    setReplaySim(null);
    setReplayTime(0);
    setIsReplayPlaying(false);
  }, []);

  const recordDrillAttempt = useCallback(
    (made: boolean, stepIdx?: number, drillOverride?: Drill | null) => {
      const targetDrill = drillOverride ?? activeDrillRef.current;
      if (!targetDrill) return;
      const idx = stepIdx ?? drillStepIndexRef.current;
      setDrillProgress((prev) => {
        const curr = prev[targetDrill.id] ?? { made: 0, missed: 0, streak: 0, bestStreak: 0 };
        const streak = made ? curr.streak + 1 : 0;
        const prevStepStats = curr.stepStats ?? {};
        const currStep = prevStepStats[idx] ?? { made: 0, missed: 0, streak: 0, bestStreak: 0 };
        const stepStreak = made ? currStep.streak + 1 : 0;
        const next: DrillProgress = {
          made: curr.made + (made ? 1 : 0),
          missed: curr.missed + (made ? 0 : 1),
          streak,
          bestStreak: Math.max(curr.bestStreak, streak),
          stepStats: {
            ...prevStepStats,
            [idx]: {
              made: currStep.made + (made ? 1 : 0),
              missed: currStep.missed + (made ? 0 : 1),
              streak: stepStreak,
              bestStreak: Math.max(currStep.bestStreak, stepStreak),
            },
          },
        };
        const updated = { ...prev, [targetDrill.id]: next };
        saveDrillProgress(updated);
        return updated;
      });
    },
    []
  );

  // StrictMode-safe replay animation loop (SFX, completion & virtual drill auto-grading run outside React state updaters!)
  useEffect(() => {
    if (!isReplayPlaying || !replaySim) return;
    let rafId = 0;
    let lastTs = performance.now();
    const sfx = replaySim.soundEvents ?? [];

    const tick = (now: number) => {
      const dtSec = Math.min(0.05, (now - lastTs) / 1000) * playbackRate;
      lastTs = now;
      const prev = replayTimeRef.current;
      const next = Math.min(replaySim.duration, prev + dtSec);
      replayTimeRef.current = next;

      // Fire physical ball-click, cushion-thud, slate-bounce, pocket-drop & rail-foul SFX in (prev, next]
      for (let i = 0; i < sfx.length; i++) {
        const ev = sfx[i];
        if (ev.t > prev && ev.t <= next && ev.kind !== 'cue' && ev.kind !== 'jump-cue') {
          playSimSoundEvent(ev);
        }
      }

      setReplayTime(next);

      if (next >= replaySim.duration) {
        setIsReplayPlaying(false);
        // Auto-grade virtual Shot Lab outcome when practicing an active drill
        const drill = activeDrillRef.current;
        if (drill && gradedReplayRef.current !== replaySim) {
          gradedReplayRef.current = replaySim;
          const idx = drillStepIndexRef.current;
          const step = drill.steps[idx] ?? drill.steps[0];
          let grade = gradeDrillOutcome(replaySim.finalBalls, step, effectiveTableSizeId);
          if (replaySim.jumpedOffTable) {
            grade = {
              ...grade,
              verdict: 'scratch',
              title: 'Foul · Jumped Off Table',
              detail: 'Cue ball jumped over the rail — try lowering power or cue elevation slightly.',
              passed: false,
            };
          } else if (
            step.expectCueScratch &&
            replaySim.scratched &&
            grade.objectBallPocketed &&
            !grade.passed
          ) {
            grade = {
              ...grade,
              verdict: 'perfect',
              title: 'Follow-In Complete!',
              detail: 'Object ball pocketed and cue ball followed cleanly into the pocket.',
              passed: true,
            };
          }
          setDrillScanGrade(grade);
          recordDrillAttempt(grade.passed, idx, drill);
          notify(grade.title);
        }
        return;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [effectiveTableSizeId, isReplayPlaying, notify, playbackRate, recordDrillAttempt, replaySim]);

  // Live physics trajectory preview while aiming in Shoot mode!
  const liveSimPreview = useMemo(() => {
    if (toolMode !== 'shoot' || replaySim || !aimTargetFelt) return null;
    const cue = activeFrame.balls.find((b) => b.ballType === 'cue');
    if (!cue) return null;
    return simulateShot({
      balls: activeFrame.balls,
      aimTargetFelt,
      cueTip: activeFrame.cueTip,
      tableSizeId: effectiveTableSizeId,
      tableBrandId: prefs.tableBrandId,
      clothSpeedId: prefs.clothSpeedId,
      maxSeconds: 5.5,
      recordFrames: false,
    });
  }, [
    activeFrame.balls,
    activeFrame.cueTip,
    aimTargetFelt,
    effectiveTableSizeId,
    prefs.clothSpeedId,
    prefs.tableBrandId,
    replaySim,
    toolMode,
  ]);

  // Detect whether another ball sits between the cue ball and aimTargetFelt (triggers smart "⚡ Jump Over?" prompt)
  const hasObstacleAhead = useMemo(() => {
    if (toolMode !== 'shoot' || replaySim || !aimTargetFelt) return false;
    const cue = activeFrame.balls.find((b) => b.ballType === 'cue');
    if (!cue) return false;
    const cPx = feltToTablePx({ u: cue.u, v: cue.v });
    const tPx = feltToTablePx(aimTargetFelt);
    const dx = tPx.x - cPx.x;
    const dy = tPx.y - cPx.y;
    const aimDist = Math.hypot(dx, dy);
    const R = getBallRadiusPx(effectiveTableSizeId);
    if (aimDist < R * 3.5) return false;
    const ux = dx / aimDist;
    const uy = dy / aimDist;

    // Identify if the player is aiming directly at a target ball near aimTargetFelt
    let targetBallId: string | null = null;
    let targetProj = aimDist;
    let closestTargetDist = R * 2.2;
    for (const b of activeFrame.balls) {
      if (b.ballType === 'cue') continue;
      const bPx = feltToTablePx({ u: b.u, v: b.v });
      const d = Math.hypot(bPx.x - tPx.x, bPx.y - tPx.y);
      if (d < closestTargetDist) {
        closestTargetDist = d;
        targetBallId = b.id;
        targetProj = (bPx.x - cPx.x) * ux + (bPx.y - cPx.y) * uy;
      }
    }

    const stopDist = targetProj - R * 1.8;
    for (const b of activeFrame.balls) {
      if (b.ballType === 'cue' || b.id === targetBallId) continue;
      const bPx = feltToTablePx({ u: b.u, v: b.v });
      const rx = bPx.x - cPx.x;
      const ry = bPx.y - cPx.y;
      const proj = rx * ux + ry * uy;
      if (proj <= R * 1.8 || proj >= stopDist) continue;
      const perp = Math.abs(rx * -uy + ry * ux);
      if (perp <= R * 1.85) {
        return true;
      }
    }
    return false;
  }, [activeFrame.balls, aimTargetFelt, effectiveTableSizeId, replaySim, toolMode]);

  // Pick a smart default aim point whenever entering Shoot mode (uses metric Ghost Ball when a ghost guide/markup exists!)
  const initSmartAim = useCallback(
    (
      balls: readonly PlacedBall[],
      guideHints?: readonly Annotation[],
      sizeOverride?: TableSizeId
    ) => {
      const cue = balls.find((b) => b.ballType === 'cue');
      if (!cue) return;
      const size = sizeOverride ?? effectiveTableSizeId;
      const frameAnns = framesRef.current[activeIdxRef.current]?.annotations ?? [];
      const activeStepGuides =
        guideHints ??
        (activeDrillRef.current
          ? activeDrillRef.current.steps[drillStepIndexRef.current]?.guideAnnotations ?? []
          : []);
      const ghostHint = [...frameAnns, ...activeStepGuides].find(
        (a): a is Extract<Annotation, { type: 'ghost' }> => a.type === 'ghost'
      );
      if (ghostHint) {
        setAimTargetFelt(computeGhostBallFelt(ghostHint.objectPos, ghostHint.targetPos, size));
        return;
      }

      // Nearest object ball (table is 2:1, so u counts double)
      let firstObj: PlacedBall | null = null;
      let nearest = Infinity;
      for (const b of balls) {
        if (b.ballType === 'cue') continue;
        const d = Math.hypot((b.u - cue.u) * 2, b.v - cue.v);
        if (d < nearest) {
          nearest = d;
          firstObj = b;
        }
      }
      if (firstObj) {
        setAimTargetFelt({ u: firstObj.u, v: firstObj.v });
      } else {
        const fallbackU =
          cue.u > 0.65 ? Math.max(0.15, cue.u - 0.3) : Math.min(0.85, cue.u + 0.3);
        setAimTargetFelt({ u: fallbackU, v: cue.v });
      }
    },
    [effectiveTableSizeId]
  );

  const snapshotNow = useCallback((): WorkspaceSnapshot => {
    return {
      title: titleRef.current,
      frames: structuredClone(framesRef.current),
      activeFrameIndex: activeIdxRef.current,
      activeDrill: activeDrillRef.current,
      drillStepIndex: drillStepIndexRef.current,
    };
  }, []);

  const pushUndo = useCallback(() => {
    setUndoStack((prev) => [...prev.slice(-(MAX_HISTORY - 1)), snapshotNow()]);
    setRedoStack([]);
  }, [snapshotNow]);

  const handleUndo = useCallback(() => {
    clearReplay();
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setRedoStack((r) => [...r.slice(-(MAX_HISTORY - 1)), snapshotNow()]);
      setTitle(last.title);
      setFrames(last.frames);
      setActiveFrameIndex(Math.min(last.activeFrameIndex, last.frames.length - 1));
      setActiveDrill(last.activeDrill);
      setDrillStepIndex(last.drillStepIndex);
      setDrillScanGrade(null);
      setSelectedAnnotationId(null);
      return prev.slice(0, -1);
    });
  }, [clearReplay, snapshotNow]);

  const handleRedo = useCallback(() => {
    clearReplay();
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1];
      setUndoStack((u) => [...u.slice(-(MAX_HISTORY - 1)), snapshotNow()]);
      setTitle(next.title);
      setFrames(next.frames);
      setActiveFrameIndex(Math.min(next.activeFrameIndex, next.frames.length - 1));
      setActiveDrill(next.activeDrill);
      setDrillStepIndex(next.drillStepIndex);
      setDrillScanGrade(null);
      setSelectedAnnotationId(null);
      return prev.slice(0, -1);
    });
  }, [clearReplay, snapshotNow]);

  const updateActiveFrame = useCallback((updater: (frame: ShotFrame) => ShotFrame) => {
    setFrames((prev) => prev.map((f, idx) => (idx === activeIdxRef.current ? updater(f) : f)));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedAnnotationId) {
        e.preventDefault();
        pushUndo();
        updateActiveFrame((f) => ({
          ...f,
          annotations: f.annotations.filter((a) => a.id !== selectedAnnotationId),
        }));
        setSelectedAnnotationId(null);
        return;
      }
      if (e.key === 'Escape') {
        clearReplay();
        setToolMode('move');
        setSelectedAnnotationId(null);
        setPendingTextPoint(null);
        setEditingTextId(null);
        setSpinPadOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clearReplay, handleRedo, handleUndo, pushUndo, selectedAnnotationId, updateActiveFrame]);

  // ---------- Ball Operations ----------

  const handleBallPlace = useCallback(
    (ballType: BallType, targetFelt: FeltPoint) => {
      clearReplay();
      pushUndo();
      updateActiveFrame((f) => {
        // Snooker allows up to 15 red balls; all other balls are unique on the table
        const isMultiRed = ballType === 'red';
        if (isMultiRed) {
          const reds = f.balls.filter((b) => b.ballType === 'red').length;
          if (reds >= 15) return f;
        }
        const existing = isMultiRed ? undefined : f.balls.find((b) => b.ballType === ballType);
        const resolved = resolveBallPlaceFelt(targetFelt, f.balls, effectiveTableSizeId, existing?.id);
        if (!resolved) return f;
        if (existing) {
          return {
            ...f,
            balls: f.balls.map((b) =>
              b.id === existing.id ? { ...b, u: resolved.u, v: resolved.v } : b
            ),
          };
        }
        return {
          ...f,
          balls: [
            ...f.balls,
            {
              id: `${ballType}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              ballType,
              u: resolved.u,
              v: resolved.v,
            },
          ],
        };
      });
    },
    [clearReplay, effectiveTableSizeId, pushUndo, updateActiveFrame]
  );

  const handleBallRemove = useCallback(
    (ballId: string) => {
      clearReplay();
      pushUndo();
      updateActiveFrame((f) => ({
        ...f,
        balls: f.balls.filter((b) => b.id !== ballId),
      }));
    },
    [clearReplay, pushUndo, updateActiveFrame]
  );

  const handleToggleRackBall = useCallback(
    (ballType: BallType) => {
      if (ballType === 'red') {
        handleBallPlace('red', { u: 0.72, v: 0.5 });
        return;
      }
      const existing = activeFrame.balls.find((b) => b.ballType === ballType);
      if (existing) {
        handleBallRemove(existing.id);
      } else {
        const target = ballType === 'cue' ? { u: 0.25, v: 0.5 } : { u: 0.5, v: 0.5 };
        handleBallPlace(ballType, target);
      }
    },
    [activeFrame.balls, handleBallPlace, handleBallRemove]
  );

  const handleDropFromRack = useCallback(
    (ballType: BallType, clientX: number, clientY: number) => {
      const handle = tableRef.current;
      if (!handle || !handle.isClientOverTable(clientX, clientY)) return;
      const felt = handle.clientToFelt(clientX, clientY);
      if (!felt) return;
      handleBallPlace(ballType, felt);
    },
    [handleBallPlace]
  );

  // Carrying a ball in from the tray: show it on the exact spot it would land on
  const [rackDropGhost, setRackDropGhost] = useState<{
    ballType: BallType;
    u: number;
    v: number;
  } | null>(null);
  const handleRackHover = useCallback(
    (ballType: BallType, clientX: number, clientY: number) => {
      const handle = tableRef.current;
      const felt =
        handle && handle.isClientOverTable(clientX, clientY)
          ? handle.clientToFelt(clientX, clientY)
          : null;
      const balls = framesRef.current[activeIdxRef.current]?.balls ?? [];
      const existing = ballType === 'red' ? undefined : balls.find((b) => b.ballType === ballType);
      const resolved = felt
        ? resolveBallPlaceFelt(felt, balls, effectiveTableSizeId, existing?.id)
        : null;
      setRackDropGhost(resolved ? { ballType, u: resolved.u, v: resolved.v } : null);
      return resolved !== null;
    },
    [effectiveTableSizeId]
  );
  const handleRackHoverEnd = useCallback(() => setRackDropGhost(null), []);

  const isClientOverRemoveZone = useCallback((clientX: number, clientY: number) => {
    const rect = removeZoneRef.current?.getBoundingClientRect();
    if (!rect) return false;
    return (
      clientX >= rect.left - 8 &&
      clientX <= rect.right + 8 &&
      clientY >= rect.top - 12 &&
      clientY <= rect.bottom + 24
    );
  }, []);

  const handleBallDragStart = useCallback(() => {
    pushUndo();
    setIsDraggingTableBall(true);
    setIsOverRemoveZone(false);
  }, [pushUndo]);

  const handleBallMove = useCallback(
    (ballId: string, felt: FeltPoint) => {
      updateActiveFrame((f) => ({
        ...f,
        balls: f.balls.map((b) => (b.id === ballId ? { ...b, u: felt.u, v: felt.v } : b)),
      }));
    },
    [updateActiveFrame]
  );

  const handleBallDragMoveClient = useCallback(
    (clientX: number, clientY: number) => {
      setIsOverRemoveZone(isClientOverRemoveZone(clientX, clientY));
    },
    [isClientOverRemoveZone]
  );

  const handleBallDragEndClient = useCallback(
    (ballId: string, clientX: number, clientY: number) => {
      const shouldRemove = isClientOverRemoveZone(clientX, clientY);
      setIsDraggingTableBall(false);
      setIsOverRemoveZone(false);
      if (shouldRemove) {
        updateActiveFrame((f) => ({
          ...f,
          balls: f.balls.filter((b) => b.id !== ballId),
        }));
      }
    },
    [isClientOverRemoveZone, updateActiveFrame]
  );

  // ---------- Tool Selection & Shot Lab Actions ----------

  const handleChangeDrawColor = useCallback((color: string) => {
    userPickedColorRef.current = true;
    setDrawColor(color);
  }, []);

  const handleSelectTool = useCallback(
    (mode: ToolMode, defaultColor?: string, defaultStyle?: StrokeStyle) => {
      clearReplay();
      setToolMode(mode);
      if (mode !== 'move') {
        setOnboardingDismissed(true);
      }
      if (mode !== 'move' && mode !== 'shoot') {
        lastDrawToolRef.current = mode;
      }
      // Preserve the user's chosen swatch when switching between compatible drawing tools
      if (defaultColor && !userPickedColorRef.current) {
        setDrawColor(defaultColor);
      }
      if (defaultStyle) setDrawStrokeStyle(defaultStyle);
      if (mode !== 'move' && mode !== 'curve') setSelectedAnnotationId(null);

      if (mode === 'shoot') {
        preloadPoolAudio();
        const currBalls = framesRef.current[activeIdxRef.current]?.balls ?? [];
        const hasCue = currBalls.some((b) => b.ballType === 'cue');
        if (!hasCue) {
          // Auto-place cue ball on head spot so Shoot mode is instantly usable (undoable!)
          const placed = resolveBallPlaceFelt({ u: 0.25, v: 0.5 }, currBalls, effectiveTableSizeId);
          if (placed) {
            pushUndo();
            const cueBall: PlacedBall = {
              id: `cue-${Date.now()}`,
              ballType: 'cue',
              u: placed.u,
              v: placed.v,
            };
            const nextBalls = [...currBalls, cueBall];
            updateActiveFrame((f) => ({ ...f, balls: nextBalls }));
            initSmartAim(nextBalls);
            return;
          }
        }
        initSmartAim(currBalls);
      }
    },
    [clearReplay, effectiveTableSizeId, initSmartAim, pushUndo, updateActiveFrame]
  );

  const handlePlaceCueBall = useCallback(() => {
    clearReplay();
    pushUndo();
    const currBalls = framesRef.current[activeIdxRef.current]?.balls ?? [];
    const spot = resolveBallPlaceFelt({ u: 0.25, v: 0.5 }, currBalls, effectiveTableSizeId);
    if (!spot) return;
    const nextBalls: PlacedBall[] = [
      ...currBalls.filter((b) => b.ballType !== 'cue'),
      { id: `cue-${Date.now()}`, ballType: 'cue', u: spot.u, v: spot.v },
    ];
    updateActiveFrame((f) => ({ ...f, balls: nextBalls }));
    initSmartAim(nextBalls);
    notify('Cue ball placed in kitchen (Ball in Hand)');
  }, [clearReplay, effectiveTableSizeId, initSmartAim, notify, pushUndo, updateActiveFrame]);

  const handleChangeShotMode = useCallback(
    (mode: ShotCueMode) => {
      updateActiveFrame((f) => {
        const ct = f.cueTip;
        if (mode === 'standard') {
          return { ...f, cueTip: { ...ct, shotMode: 'standard', elevationDeg: 5, enabled: true } };
        }
        if (mode === 'jump') {
          return {
            ...f,
            cueTip: {
              ...ct,
              shotMode: 'jump',
              elevationDeg: 45,
              tipY: Math.max(-0.32, ct.tipY),
              enabled: true,
            },
          };
        }
        return {
          ...f,
          cueTip: {
            ...ct,
            shotMode: 'masse',
            elevationDeg: 58,
            tipX: Math.abs(ct.tipX) < 0.2 ? 0.45 : ct.tipX,
            enabled: true,
          },
        };
      });
    },
    [updateActiveFrame]
  );

  const handleShoot = useCallback(() => {
    if (!aimTargetFelt) return;
    const sim = simulateShot({
      balls: activeFrame.balls,
      aimTargetFelt,
      cueTip: activeFrame.cueTip,
      tableSizeId: effectiveTableSizeId,
      tableBrandId: prefs.tableBrandId,
      clothSpeedId: prefs.clothSpeedId,
      maxSeconds: CLOTH_SPEEDS[prefs.clothSpeedId].maxSimSeconds,
      recordFrames: true,
    });
    setSpinPadOpen(false);
    const speedFine = activeFrame.cueTip.speedFine ?? activeFrame.cueTip.speed;
    const strikeIntensity = Math.min(1, speedFine / 4.5);
    if (activeFrame.cueTip.shotMode === 'jump') {
      playJumpStrike(strikeIntensity);
    } else {
      playCueStrike(strikeIntensity);
    }
    gradedReplayRef.current = null;
    replayTimeRef.current = 0;
    setShotPanelCollapsed(true);
    setReplaySim(sim);
    setReplayTime(0);
    setIsReplayPlaying(true);
  }, [
    activeFrame.balls,
    activeFrame.cueTip,
    aimTargetFelt,
    effectiveTableSizeId,
    prefs.clothSpeedId,
    prefs.tableBrandId,
  ]);

  const handleKeepSimResult = useCallback(() => {
    if (!replaySim) return;
    pushUndo();
    let settled = sanitizeAllBalls(replaySim.finalBalls, effectiveTableSizeId);
    const wasScratch = replaySim.scratched;
    if (wasScratch) {
      const spot = resolveBallPlaceFelt({ u: 0.25, v: 0.5 }, settled, effectiveTableSizeId);
      if (spot) {
        settled = [
          ...settled.filter((b) => b.ballType !== 'cue'),
          { id: `cue-${Date.now()}`, ballType: 'cue', u: spot.u, v: spot.v },
        ];
      }
    }
    updateActiveFrame((f) => ({ ...f, balls: settled }));
    clearReplay();
    initSmartAim(settled);
    notify(wasScratch ? 'Scratch · Ball in Hand placed in kitchen' : 'Applied final ball positions');
  }, [
    clearReplay,
    effectiveTableSizeId,
    initSmartAim,
    notify,
    pushUndo,
    replaySim,
    updateActiveFrame,
  ]);

  const handleSaveSimAsNextFrame = useCallback(() => {
    if (!replaySim) return;
    pushUndo();
    let settled = sanitizeAllBalls(replaySim.finalBalls, effectiveTableSizeId);
    const wasScratch = replaySim.scratched;
    if (wasScratch) {
      const spot = resolveBallPlaceFelt({ u: 0.25, v: 0.5 }, settled, effectiveTableSizeId);
      if (spot) {
        settled = [
          ...settled.filter((b) => b.ballType !== 'cue'),
          { id: `cue-${Date.now()}`, ballType: 'cue', u: spot.u, v: spot.v },
        ];
      }
    }
    setActiveDrill(null);
    setFrames((prev) => {
      const nextFrame: ShotFrame = {
        id: `frame-${Date.now()}`,
        label: `Shot ${prev.length + 1}`,
        balls: settled,
        annotations: [],
        cueTip: { tipX: 0, tipY: 0, speed: 3, enabled: false },
      };
      const updated = [...prev, nextFrame];
      setActiveFrameIndex(updated.length - 1);
      return updated;
    });
    clearReplay();
    initSmartAim(settled);
    notify(
      wasScratch
        ? 'Scratch · Ball in Hand placed in kitchen'
        : 'Saved settled layout as next shot frame'
    );
  }, [clearReplay, effectiveTableSizeId, initSmartAim, notify, pushUndo, replaySim]);

  // ---------- Annotations & Frames ----------

  const handleAddAnnotation = useCallback(
    (ann: Annotation) => {
      pushUndo();
      updateActiveFrame((f) => ({ ...f, annotations: [...f.annotations, ann] }));
    },
    [pushUndo, updateActiveFrame]
  );

  const handleUpdateAnnotation = useCallback(
    (id: string, updater: (ann: Annotation) => Annotation, recordUndo = false) => {
      if (recordUndo) pushUndo();
      updateActiveFrame((f) => ({
        ...f,
        annotations: f.annotations.map((a) => (a.id === id ? updater(a) : a)),
      }));
    },
    [pushUndo, updateActiveFrame]
  );

  const handleDeleteAnnotation = useCallback(
    (id: string) => {
      pushUndo();
      updateActiveFrame((f) => ({
        ...f,
        annotations: f.annotations.filter((a) => a.id !== id),
      }));
      if (selectedAnnotationId === id) setSelectedAnnotationId(null);
    },
    [pushUndo, selectedAnnotationId, updateActiveFrame]
  );

  const handleClearAnnotations = useCallback(() => {
    if (activeFrame.annotations.length === 0) return;
    pushUndo();
    updateActiveFrame((f) => ({ ...f, annotations: [] }));
    setSelectedAnnotationId(null);
  }, [activeFrame.annotations.length, pushUndo, updateActiveFrame]);

  const selectedAnnotation = selectedAnnotationId
    ? activeFrame.annotations.find((a) => a.id === selectedAnnotationId) ?? null
    : null;
  const selectedIsCurve = selectedAnnotation?.type === 'curve';

  // Mirror a curve's bend to the other side of its start->end line
  const handleFlipSelectedCurve = useCallback(() => {
    if (!selectedAnnotationId) return;
    handleUpdateAnnotation(
      selectedAnnotationId,
      (ann) => {
        if (ann.type !== 'curve') return ann;
        // Work in true table proportions (bed is 2:1) so the mirror is a real mirror
        const sx = ann.start.u * 2;
        const sy = ann.start.v;
        const dx = ann.end.u * 2 - sx;
        const dy = ann.end.v - sy;
        const len2 = dx * dx + dy * dy || 1;
        const cx = ann.control.u * 2 - sx;
        const cy = ann.control.v - sy;
        const t = (cx * dx + cy * dy) / len2;
        const footX = dx * t;
        const footY = dy * t;
        return {
          ...ann,
          control: {
            u: (sx + 2 * footX - cx) / 2,
            v: sy + 2 * footY - cy,
          },
        };
      },
      true
    );
  }, [handleUpdateAnnotation, selectedAnnotationId]);

  // Gentle / Swerve / Heavy Massé: sets the bend for new curves AND re-bends the selected one
  const handleChangeCurveBendPreset = useCallback(
    (preset: CurveBendPreset) => {
      setCurveBendPreset(preset);
      if (!selectedAnnotationId) return;
      const factor = CURVE_BEND_PRESETS.find((p) => p.id === preset)?.factor ?? 0.24;
      handleUpdateAnnotation(
        selectedAnnotationId,
        (ann) => {
          if (ann.type !== 'curve') return ann;
          const sx = ann.start.u * 2;
          const sy = ann.start.v;
          const ex = ann.end.u * 2;
          const ey = ann.end.v;
          const dx = ex - sx;
          const dy = ey - sy;
          const len = Math.hypot(dx, dy) || 1;
          const nx = -dy / len;
          const ny = dx / len;
          const mx = (sx + ex) / 2;
          const my = (sy + ey) / 2;
          // Keep the bend on whichever side it is already on
          const side = (ann.control.u * 2 - mx) * nx + (ann.control.v - my) * ny >= 0 ? 1 : -1;
          const offset = Math.min(0.42, len * factor) * side;
          return {
            ...ann,
            control: {
              u: (mx + nx * offset) / 2,
              v: my + ny * offset,
            },
          };
        },
        true
      );
    },
    [handleUpdateAnnotation, selectedAnnotationId]
  );

  const handleCommitText = (e: React.FormEvent) => {
    e.preventDefault();
    const txt = pendingTextValue.trim();
    if (editingTextId) {
      if (txt) {
        handleUpdateAnnotation(
          editingTextId,
          (ann) => (ann.type === 'text' ? { ...ann, text: txt } : ann),
          true
        );
        setSelectedAnnotationId(editingTextId);
      }
    } else if (pendingTextPoint && txt) {
      const newId = `text-${Date.now()}`;
      handleAddAnnotation({
        id: newId,
        type: 'text',
        position: pendingTextPoint,
        text: txt,
        color: drawColor,
      });
      setSelectedAnnotationId(newId);
    }
    setEditingTextId(null);
    setPendingTextPoint(null);
    setPendingTextValue('');
  };

  const handleAddNextFrame = useCallback(() => {
    clearReplay();
    pushUndo();
    setFrames((prev) => {
      const curr = prev[activeIdxRef.current] ?? prev[0];
      const next: ShotFrame = {
        id: `frame-${Date.now()}`,
        label: `Shot ${prev.length + 1}`,
        balls: structuredClone(curr.balls),
        annotations: [],
        cueTip: { ...curr.cueTip },
      };
      const updated = [...prev, next];
      setActiveFrameIndex(updated.length - 1);
      return updated;
    });
    setSelectedAnnotationId(null);
  }, [clearReplay, pushUndo]);

  const handleDeleteFrame = useCallback(
    (index: number) => {
      if (framesRef.current.length <= 1) return;
      clearReplay();
      pushUndo();
      setFrames((prev) => {
        const filtered = prev
          .filter((_, i) => i !== index)
          .map((f, i) => ({ ...f, label: `Shot ${i + 1}` }));
        setActiveFrameIndex((cur) => Math.min(cur, filtered.length - 1));
        return filtered;
      });
      setSelectedAnnotationId(null);
    },
    [clearReplay, pushUndo]
  );

  const handleClearAll = useCallback(() => {
    if (
      activeFrame.balls.length === 0 &&
      activeFrame.annotations.length === 0 &&
      !scanOverlayUrl
    ) {
      return;
    }
    clearReplay();
    pushUndo();
    setActiveDrill(null);
    setDrillScanGrade(null);
    setScanOverlayUrl(null);
    setTitle('Untitled Shot');
    updateActiveFrame((f) => ({
      ...f,
      balls: [],
      annotations: [],
      cueTip: { tipX: 0, tipY: 0, speed: 3, enabled: false },
    }));
    setSelectedAnnotationId(null);
    notify('Cleared table · tap Undo to restore');
  }, [
    activeFrame.annotations.length,
    activeFrame.balls.length,
    clearReplay,
    notify,
    pushUndo,
    scanOverlayUrl,
    updateActiveFrame,
  ]);

  const handleApplyRack = useCallback(
    (rackTitle: string, balls: PlacedBall[], forceSizeId?: TableSizeId) => {
      clearReplay();
      pushUndo();
      const targetSize = forceSizeId ?? prefs.tableSizeId;
      if (forceSizeId) {
        setPrefs((p) => ({ ...p, tableSizeId: forceSizeId }));
      }
      setActiveDrill(null);
      setDrillScanGrade(null);
      setScanOverlayUrl(null);
      setTitle(rackTitle);
      const sanitized = sanitizeAllBalls(balls, targetSize);
      setFrames([{ ...createEmptyFrame('Shot 1'), balls: sanitized }]);
      setActiveFrameIndex(0);
      setSelectedAnnotationId(null);
      // Default straight into Shoot mode so the cue is in hand ready to aim & shoot!
      preloadPoolAudio();
      setToolMode('shoot');
      setToolDiscOpen(false);
      setRackOpen(false);
      initSmartAim(sanitized, undefined, targetSize);
    },
    [clearReplay, initSmartAim, prefs.tableSizeId, pushUndo]
  );

  /**
   * Roll the dice: the balls already on the table are thrown to new random spots.
   * With an empty (or one-ball) table it deals a fresh spread of the cue ball and seven others.
   */
  const handleRandomLayout = useCallback(() => {
    const size = effectiveTableSizeId;
    const current = activeFrame.balls.map((b) => b.ballType);
    const layout =
      current.length >= 2 ? scatterBalls(size, current) : generateRandomLayout(size, 8);
    handleApplyRack('Random Spread', layout, size);
  }, [activeFrame.balls, effectiveTableSizeId, handleApplyRack]);

  const handleQuickRack = useCallback(
    (preset: QuickRackPreset) => {
      if (preset === 'snooker') {
        handleApplyRack('Full Snooker Setup', generateSnookerRack(), '12ft-snooker');
        notify('Racked 12ft Snooker table');
        return;
      }
      const poolSize: TableSizeId =
        prefs.tableSizeId === '12ft-snooker' ? '8ft' : prefs.tableSizeId;
      const forceSize = prefs.tableSizeId === '12ft-snooker' ? ('8ft' as TableSizeId) : undefined;
      if (preset === '8-ball') {
        handleApplyRack('8-Ball Rack', generateEightBallRack(poolSize), forceSize);
        notify('Racked 8-Ball triangle');
      } else if (preset === '9-ball') {
        handleApplyRack('9-Ball Rack', generateNineBallRack(poolSize), forceSize);
        notify('Racked 9-Ball diamond');
      } else {
        handleApplyRack('10-Ball Rack', generateTenBallRack(poolSize), forceSize);
        notify('Racked 10-Ball triangle');
      }
    },
    [handleApplyRack, notify, prefs.tableSizeId]
  );

  const loadDrillStep = useCallback(
    (drill: Drill, stepIdx: number) => {
      clearReplay();
      const step = drill.steps[stepIdx] ?? drill.steps[0];
      // Do NOT overwrite user's saved 12ft-snooker preference; effectiveTableSizeId handles 8ft drill rendering
      const sizeForDrill: TableSizeId =
        prefs.tableSizeId === '12ft-snooker' ? '8ft' : prefs.tableSizeId;
      const sanitized = sanitizeAllBalls(structuredClone(step.balls), sizeForDrill);
      setActiveDrill(drill);
      setDrillStepIndex(stepIdx);
      setShowDrillGuide(true);
      setTitle(drill.name);
      setFrames([
        {
          id: `drill-${drill.id}-${stepIdx}`,
          label: step.label,
          balls: sanitized,
          annotations: [],
          cueTip: { ...step.cueTip },
        },
      ]);
      setActiveFrameIndex(0);
      setSelectedAnnotationId(null);
      initSmartAim(sanitized, step.guideAnnotations, sizeForDrill);
    },
    [clearReplay, initSmartAim, prefs.tableSizeId]
  );

  const handleSelectDrill = useCallback(
    (drill: Drill, stepIdx = 0) => {
      pushUndo();
      setDrillScanGrade(null);
      setScanOverlayUrl(null);
      loadDrillStep(drill, stepIdx);
    },
    [loadDrillStep, pushUndo]
  );

  const handleExitDrill = useCallback(() => {
    clearReplay();
    pushUndo();
    setActiveDrill(null);
    setDrillScanGrade(null);
    // Keep current balls & user annotations intact on the table (sanitizing if returning to 12ft snooker)
    if (prefs.tableSizeId === '12ft-snooker') {
      setFrames((prev) =>
        prev.map((f) => ({ ...f, balls: sanitizeAllBalls(f.balls, '12ft-snooker') }))
      );
    }
    notify('Ended drill · balls kept on table');
  }, [clearReplay, notify, prefs.tableSizeId, pushUndo]);

  // Import scanned real table photo: populate balls + sync cloth color + run smooth Real -> Virtual crossfade!
  const handleScannerImport = useCallback(
    (
      {
        balls,
        warpedPhotoUrl,
        isDrillAfterShot,
        detectedClothColor,
        openInShootMode,
      }: ScanImportPayload,
      drillOverride?: Drill | null
    ) => {
      clearReplay();
      pushUndo();
      const targetDrill = drillOverride ?? activeDrillRef.current;
      const targetStepIdx =
        drillOverride && (!activeDrillRef.current || activeDrillRef.current.id !== drillOverride.id)
          ? 0
          : drillStepIndexRef.current;
      const sizeForImport: TableSizeId =
        targetDrill && isDrillAfterShot && prefs.tableSizeId === '12ft-snooker'
          ? '8ft'
          : effectiveTableSizeId;

      let sanitized = sanitizeAllBalls(balls, sizeForImport);

      // Sync virtual cloth & cushion bumper color to match the real photo seamlessly!
      if (detectedClothColor) {
        setPrefs((p) => ({ ...p, clothColorId: detectedClothColor }));
      }

      // Start with the real flattened table photo at 100%, then smoothly dissolve to virtual cloth,
      // and auto-collapse the crossfade slider 2.4s after the crossfade finishes!
      setScanOverlayUrl(warpedPhotoUrl);
      setScanOverlayAnimated(false);
      setScanOverlayOpacity(1);
      setScanSliderExpanded(true);
      if (scanCollapseTimerRef.current) clearTimeout(scanCollapseTimerRef.current);
      requestAnimationFrame(() => {
        setTimeout(() => {
          setScanOverlayAnimated(true);
          setScanOverlayOpacity(0);
        }, 180);
      });
      scanCollapseTimerRef.current = setTimeout(() => {
        setScanSliderExpanded(false);
      }, 180 + 1450 + 2400);

      if (isDrillAfterShot && targetDrill) {
        if (!activeDrillRef.current || activeDrillRef.current.id !== targetDrill.id) {
          setActiveDrill(targetDrill);
          setDrillStepIndex(targetStepIdx);
        }
        const step = targetDrill.steps[targetStepIdx] ?? targetDrill.steps[0];
        const grade = gradeDrillOutcome(sanitized, step, sizeForImport);
        setDrillScanGrade(grade);
        recordDrillAttempt(grade.passed, targetStepIdx, targetDrill);
        updateActiveFrame((f) => ({ ...f, balls: sanitized }));
        notify(`${grade.title}${grade.distanceInches !== null ? ` (${grade.distanceInches}")` : ''}`);
      } else {
        setActiveDrill(null);
        setDrillScanGrade(null);
        setTitle('Scanned Table');
        if (openInShootMode && !sanitized.some((b) => b.ballType === 'cue')) {
          const spot = resolveBallPlaceFelt({ u: 0.25, v: 0.5 }, sanitized, sizeForImport);
          if (spot) {
            sanitized = [
              ...sanitized,
              { id: `cue-${Date.now()}`, ballType: 'cue', u: spot.u, v: spot.v },
            ];
          }
        }
        setFrames([{ ...createEmptyFrame('Shot 1'), balls: sanitized }]);
        setActiveFrameIndex(0);
        setSelectedAnnotationId(null);
        if (openInShootMode) {
          setToolMode('shoot');
          setToolDiscOpen(false);
          setRackOpen(false);
          initSmartAim(sanitized);
          notify(`Table mapped: ${sanitized.length} balls · Aim & tap SHOOT`);
        } else {
          setToolMode('move');
          notify(`Imported ${sanitized.length} balls from table photo`);
        }
      }
    },
    [
      clearReplay,
      effectiveTableSizeId,
      initSmartAim,
      notify,
      prefs.tableSizeId,
      pushUndo,
      recordDrillAttempt,
      updateActiveFrame,
    ]
  );

  // Import live 3D AR snapshot (replace table, append next shot frame, map-to-shoot, or grade active drill!)
  const handleArSnapshotImport = useCallback(
    ({ balls: rawBalls, warpedPhotoUrl, detectedClothColor, mode, drill }: ArSnapshotImport) => {
      if (mode === 'append-frame') {
        clearReplay();
        pushUndo();
        const sanitized = sanitizeAllBalls(rawBalls, effectiveTableSizeId);
        if (detectedClothColor) {
          setPrefs((p) => ({ ...p, clothColorId: detectedClothColor }));
        }
        setActiveDrill(null);
        setFrames((prev) => {
          const nextFrame: ShotFrame = {
            id: `frame-${Date.now()}`,
            label: `Shot ${prev.length + 1}`,
            balls: sanitized,
            annotations: [],
            cueTip: { tipX: 0, tipY: 0, speed: 3, enabled: false },
          };
          const updated = [...prev, nextFrame];
          setActiveFrameIndex(updated.length - 1);
          return updated;
        });
        notify(`Added AR snapshot frame (${sanitized.length} balls)`);
        return;
      }

      if (mode === 'simulate') {
        handleScannerImport({
          balls: rawBalls,
          warpedPhotoUrl,
          detectedClothColor,
          isDrillAfterShot: false,
          openInShootMode: true,
        });
        return;
      }

      if (mode === 'grade-drill' && drill) {
        handleScannerImport(
          {
            balls: rawBalls,
            warpedPhotoUrl,
            detectedClothColor,
            isDrillAfterShot: true,
          },
          drill
        );
        return;
      }

      handleScannerImport({
        balls: rawBalls,
        warpedPhotoUrl,
        detectedClothColor,
        isDrillAfterShot: false,
      });
    },
    [clearReplay, effectiveTableSizeId, handleScannerImport, notify, pushUndo]
  );

  const handleLaunchAr = useCallback((intent: ArEntryIntent) => {
    arSpotterRef.current?.launch(intent);
  }, []);

  const getResolvedFramesForSave = useCallback((): ShotFrame[] => {
    const resolved = structuredClone(framesRef.current);
    if (replaySim) {
      const idx = activeIdxRef.current;
      if (resolved[idx]) {
        resolved[idx] = {
          ...resolved[idx],
          balls: sanitizeAllBalls(replaySim.finalBalls, effectiveTableSizeId),
        };
      }
    }
    return resolved;
  }, [effectiveTableSizeId, replaySim]);

  const handleSaveDiagram = useCallback(
    (name: string) => {
      const resolvedFrames = getResolvedFramesForSave();
      const item: SavedDiagram = {
        id: `saved-${Date.now()}`,
        name,
        frames: resolvedFrames,
        tableSizeId: effectiveTableSizeId,
        tableBrandId: prefs.tableBrandId,
        clothColorId: prefs.clothColorId,
        clothSpeedId: prefs.clothSpeedId,
        ballStyleId: prefs.ballStyleId,
        updatedAt: new Date().toISOString(),
      };
      const next = [item, ...savedDiagrams];
      saveSavedDiagrams(next);
      setSavedDiagrams(next);
      setTitle(name);
      if (replaySim) {
        pushUndo();
        setFrames(structuredClone(resolvedFrames));
        clearReplay();
      }
      notify(`Saved "${name}"`);
    },
    [
      clearReplay,
      effectiveTableSizeId,
      getResolvedFramesForSave,
      notify,
      prefs.ballStyleId,
      prefs.clothColorId,
      prefs.clothSpeedId,
      prefs.tableBrandId,
      pushUndo,
      replaySim,
      savedDiagrams,
    ]
  );

  const handleLoadDiagram = useCallback(
    (item: SavedDiagram) => {
      clearReplay();
      pushUndo();
      setActiveDrill(null);
      setTitle(item.name);
      setFrames(structuredClone(item.frames));
      setActiveFrameIndex(0);
      setPrefs((p) => ({
        ...p,
        tableSizeId: item.tableSizeId,
        tableBrandId: item.tableBrandId ?? p.tableBrandId,
        clothColorId: item.clothColorId,
        clothSpeedId: item.clothSpeedId ?? p.clothSpeedId,
        ballStyleId: item.ballStyleId,
      }));
      setSelectedAnnotationId(null);
      notify(`Loaded "${item.name}"`);
    },
    [clearReplay, notify, pushUndo]
  );

  const handleDeleteDiagram = useCallback(
    (id: string) => {
      const next = savedDiagrams.filter((s) => s.id !== id);
      saveSavedDiagrams(next);
      setSavedDiagrams(next);
    },
    [savedDiagrams]
  );

  const handleExportPng = useCallback(async () => {
    const svg = tableRef.current?.getSvgElement();
    if (!svg) return;
    const pocketVariant = pocketArtVariantFor(effectiveTableSizeId);
    try {
      await exportDiagramToPng({
        svgElement: svg,
        clothSrc: TABLE_ASSET_SRCS.cloth,
        railsSrc: TABLE_ASSET_SRCS.rails,
        clothColorId: prefs.clothColorId,
        tableBrandId: prefs.tableBrandId,
        pocketOverlaySrc: pocketVariant
          ? await getPocketOverlayUrl(
              TABLE_ASSET_SRCS.cloth,
              TABLE_ASSET_SRCS.rails,
              pocketVariant
            ).catch(() => null)
          : null,
        title,
        frameLabel: frames.length > 1 || activeDrill ? activeFrame.label : undefined,
        cueTip: activeFrame.cueTip,
      });
      notify('Exported high-res PNG diagram');
    } catch {
      notify('Could not export PNG');
    }
  }, [
    activeDrill,
    activeFrame.cueTip,
    activeFrame.label,
    effectiveTableSizeId,
    frames.length,
    notify,
    prefs.clothColorId,
    prefs.tableBrandId,
    title,
  ]);

  const handleCopyShareLink = useCallback(async () => {
    try {
      const hash = encodeShareHash({
        title,
        frames: getResolvedFramesForSave(),
        tableSizeId: effectiveTableSizeId,
        tableBrandId: prefs.tableBrandId,
        clothColorId: prefs.clothColorId,
        clothSpeedId: prefs.clothSpeedId,
        ballStyleId: prefs.ballStyleId,
      });
      const url = `${window.location.origin}${window.location.pathname}${hash}`;
      window.history.replaceState(window.history.state, '', hash);
      await navigator.clipboard.writeText(url);
      notify('Shareable shot link copied!');
    } catch {
      notify('URL updated — copy from address bar');
    }
  }, [
    effectiveTableSizeId,
    getResolvedFramesForSave,
    notify,
    prefs.ballStyleId,
    prefs.clothColorId,
    prefs.clothSpeedId,
    prefs.tableBrandId,
    title,
  ]);

  const handleChangeTableSize = useCallback(
    (size: TableSizeId) => {
      clearReplay();
      setPrefs((p) => ({ ...p, tableSizeId: size }));
      setFrames((prev) => prev.map((f) => ({ ...f, balls: sanitizeAllBalls(f.balls, size) })));
    },
    [clearReplay]
  );

  const handleChangeTableBrand = useCallback((tableBrandId: TableBrandId) => {
    setPrefs((p) => ({ ...p, tableBrandId }));
  }, []);

  const handleChangeClothColor = useCallback((clothColorId: ClothColorId) => {
    setPrefs((p) => ({ ...p, clothColorId }));
  }, []);

  const handleChangeClothSpeed = useCallback(
    (clothSpeedId: ClothSpeedId) => {
      setPrefs((p) => ({ ...p, clothSpeedId }));
      notify(`Cloth speed: ${CLOTH_SPEEDS[clothSpeedId].label}`);
    },
    [notify]
  );

  const handleCycleClothSpeed = useCallback(() => {
    const idx = CLOTH_SPEED_ORDER.indexOf(prefs.clothSpeedId);
    const next = CLOTH_SPEED_ORDER[(idx + 1) % CLOTH_SPEED_ORDER.length];
    handleChangeClothSpeed(next);
  }, [handleChangeClothSpeed, prefs.clothSpeedId]);

  const handleChangeBallStyle = useCallback((ballStyleId: BallStyleId) => {
    setPrefs((p) => ({ ...p, ballStyleId }));
  }, []);

  const openDrawer = (tab: DrawerTab) => {
    setOnboardingDismissed(true);
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  const currentDrillStep = activeDrill ? activeDrill.steps[drillStepIndex] ?? activeDrill.steps[0] : null;
  const activeBallTypes = activeFrame.balls.map((b) => b.ballType);
  const currentDrillProg = activeDrill
    ? drillProgress[activeDrill.id] ?? { made: 0, missed: 0, streak: 0, bestStreak: 0 }
    : { made: 0, missed: 0, streak: 0, bestStreak: 0 };

  const isDrawToolActive = toolMode !== 'move' && toolMode !== 'shoot';
  const hudAutoFaded = isTableInteracting || isRackLifting;

  // Ball tray: slides away with a short exit animation instead of vanishing.
  // Works in ANY mode (including Shoot): while the tray is open it temporarily takes the
  // Shot Lab slot so you can drop/arrange balls, then closing it lands you right back in Shoot!
  const rackWanted = rackOpen;
  const rackPresent = usePresence(rackWanted, 170);
  const rackClosing = rackPresent && !rackWanted && !isDraggingTableBall;

  // Phone held sideways: the Shot Lab moves into the bottom row so nothing covers the table.
  const shortLandscape = useMediaQuery(SHORT_LANDSCAPE_QUERY);
  const shotInline = toolMode === 'shoot' && shortLandscape && !rackPresent;
  const shotStacked = toolMode === 'shoot' && !shortLandscape && !rackPresent;
  const fullscreen = useFullscreen();
  const installPrompt = useInstallPrompt();
  const appUpdate = useAppUpdateChecker();

  // Whenever the user drops a cue ball (or closes the Ball Tray) in Shoot mode with no aim set yet,
  // line up the cue cleanly at the nearest object ball automatically.
  useEffect(() => {
    if (toolMode !== 'shoot' || rackOpen || aimTargetFelt) return;
    if (activeFrame.balls.some((b) => b.ballType === 'cue')) {
      initSmartAim(activeFrame.balls);
    }
  }, [activeFrame.balls, aimTargetFelt, initSmartAim, rackOpen, toolMode]);

  // Bottom dock: drop labels uniformly (never "active label only" which resized the bar on every mode tap!)
  const dockRowRef = useRef<HTMLDivElement>(null);
  const dockSqueeze = useFitLevel(
    dockRowRef,
    2,
    `${shortLandscape}|${hudHidden}|${String(activeFrame.balls.length).length}`
  );

  // Android Back: step out of whatever is open instead of leaving the app.
  useBackDismiss(Boolean(activeDrill), handleExitDrill, BACK_PRIORITY.mode);
  useBackDismiss(
    toolMode !== 'move',
    () => {
      handleSelectTool('move');
      setToolDiscOpen(false);
    },
    BACK_PRIORITY.mode
  );
  useBackDismiss(hudHidden, () => setHudHidden(false), BACK_PRIORITY.mode);
  useBackDismiss(drawerOpen, () => setDrawerOpen(false));
  useBackDismiss(radialWheelOpen, () => setRadialWheelOpen(false));
  useBackDismiss(toolDiscOpen, () => setToolDiscOpen(false));
  useBackDismiss(spinPadOpen, () => setSpinPadOpen(false));
  useBackDismiss(pendingTextPoint !== null, () => {
    setPendingTextPoint(null);
    setEditingTextId(null);
  });

  // Auto-collapse the Shot menu into a slim translucent pill when firing a shot so
  // the full table expands unobstructed; expand back to the aiming bar when re-aiming.
  useEffect(() => {
    setShotPanelCollapsed(replaySim !== null);
  }, [replaySim, toolMode]);

  // The same tap that closes the spin pad must not immediately reopen it from its own button
  const spinDismissedAtRef = useRef(0);
  const toggleSpinPad = useCallback(() => {
    if (performance.now() - spinDismissedAtRef.current < 400) return;
    setSpinPadOpen((v) => !v);
  }, []);

  const dismissOrbHints = useCallback(() => {
    setOrbHints((h) => (h && h.phase === 'show' ? { ...h, phase: 'fade' } : h));
    setTimeout(() => setOrbHints(null), 320);
  }, []);

  useEffect(() => {
    let fadeTimer: ReturnType<typeof setTimeout> | undefined;
    let doneTimer: ReturnType<typeof setTimeout> | undefined;
    const startTimer = setTimeout(() => {
      // Desktop has labelled header buttons; the cue is for the icon-only phone dock
      if (window.innerWidth >= 768) return;
      const ids = claimOrbHints();
      if (ids.length === 0) return;
      setOrbHints({ ids, phase: 'show' });
      fadeTimer = setTimeout(
        () => setOrbHints((h) => (h ? { ...h, phase: 'fade' } : h)),
        4500
      );
      doneTimer = setTimeout(() => setOrbHints(null), 4850);
    }, 700);
    return () => {
      clearTimeout(startTimer);
      if (fadeTimer) clearTimeout(fadeTimer);
      if (doneTimer) clearTimeout(doneTimer);
    };
  }, []);

  // Mid-drag the stack briefly changes shape (the "return to rack" zone); never resize the table then
  const stackFrozenRef = useRef(false);
  stackFrozenRef.current = isDraggingTableBall || isTableInteracting;
  useEffect(() => {
    if (hudHidden) return;
    const el = bottomStackRef.current;
    if (!el) return;
    const measure = () => {
      if (stackFrozenRef.current) return;
      setBottomStackHeight(Math.round(el.getBoundingClientRect().height));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hudHidden]);

  // ONE RULE FOR EVERY POP-OVER: a tap that lands outside it closes it.
  // (The radial menus, drawer, drill card and label editor do this with their own backdrops.)
  const rackTapRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const scanSliderOpen = Boolean(scanOverlayUrl) && scanSliderExpanded;
  const replayPanelOpen = shotStacked && replaySim !== null && !shotPanelCollapsed;
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (shotListOpen && !isWithinPopover(e.target, 'shots')) setShotListOpen(false);
      if (spinPadOpen && !isWithinPopover(e.target, 'spin')) {
        spinDismissedAtRef.current = performance.now();
        setSpinPadOpen(false);
      }
      if (scanSliderOpen && !isWithinPopover(e.target, 'scan')) {
        setScanSliderExpanded(false);
      }
      if (replayPanelOpen && !isWithinPopover(e.target, 'shot')) {
        setShotPanelCollapsed(true);
      }
      // Ball tray closes on a completed tap, so dragging a ball around the table
      // (or dropping one from the tray) leaves it open.
      rackTapRef.current =
        rackWanted && !isWithinPopover(e.target, 'rack')
          ? { pointerId: e.pointerId, x: e.clientX, y: e.clientY }
          : null;
    };
    const onUp = (e: PointerEvent) => {
      const tap = rackTapRef.current;
      if (!tap || tap.pointerId !== e.pointerId) return;
      rackTapRef.current = null;
      if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 10) setRackOpen(false);
    };
    const onCancel = () => {
      rackTapRef.current = null;
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onCancel, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onCancel, true);
    };
  }, [rackWanted, replayPanelOpen, scanSliderOpen, shotListOpen, spinPadOpen]);

  const undoRowHidden = toolDiscOpen || radialWheelOpen || hudAutoFaded || orbHints !== null;

  // Previous / next shot: steps of the loaded drill, otherwise frames of the play-by-play
  const stepperCount = activeDrill ? activeDrill.steps.length : frames.length;
  const stepperIndex = activeDrill ? drillStepIndex : activeFrameIndex;
  const handleSelectFrame = (i: number) => {
    clearReplay();
    setActiveFrameIndex(i);
    setSelectedAnnotationId(null);
  };
  const handleStepShot = (dir: -1 | 1) => {
    const next = stepperIndex + dir;
    if (next < 0 || next >= stepperCount) return;
    if (activeDrill) {
      setDrillScanGrade(null);
      setScanOverlayUrl(null);
      loadDrillStep(activeDrill, next);
    } else {
      handleSelectFrame(next);
    }
  };
  // Past the last shot: carry on from where the balls came to rest if a shot was just played
  const handleAddShotFromHere = () => {
    setShotListOpen(false);
    if (replaySim) handleSaveSimAsNextFrame();
    else handleAddNextFrame();
  };

  // Fine-aim dial: turn the aim line about the cue ball, measured in real table angle
  const handleNudgeAim = (deg: number) => {
    const cue = activeFrame.balls.find((b) => b.ballType === 'cue');
    if (!cue) return;
    const spec = TABLE_SIZES[effectiveTableSizeId];
    setAimTargetFelt((prev) => {
      if (!prev) return prev;
      const dx = (prev.u - cue.u) * spec.bedWidthM;
      const dy = (prev.v - cue.v) * spec.bedHeightM;
      if (Math.hypot(dx, dy) < 1e-4) return prev;
      const rad = (deg * Math.PI) / 180;
      const du = (dx * Math.cos(rad) - dy * Math.sin(rad)) / spec.bedWidthM;
      const dv = (dx * Math.sin(rad) + dy * Math.cos(rad)) / spec.bedHeightM;
      // Keep the aim point on the cloth by sliding it back along its own line
      let k = 1;
      if (du > 1e-9) k = Math.min(k, (1.02 - cue.u) / du);
      else if (du < -1e-9) k = Math.min(k, (-0.02 - cue.u) / du);
      if (dv > 1e-9) k = Math.min(k, (1.02 - cue.v) / dv);
      else if (dv < -1e-9) k = Math.min(k, (-0.02 - cue.v) / dv);
      k = Math.max(0.05, k);
      return { u: cue.u + du * k, v: cue.v + dv * k };
    });
  };
  const handleCyclePathMode = () =>
    setPrefs((p) => ({
      ...p,
      pathMode: PATH_MODE_ORDER[(PATH_MODE_ORDER.indexOf(p.pathMode) + 1) % PATH_MODE_ORDER.length],
    }));

  // Sync shot power both ways: changing the speed slider extends/retracts the transparent aim reticle
  // along the current aim direction (clamped cleanly inside the cushions)
  const handleSpeedSliderChange = useCallback(
    (speed: CueSpeed, speedFine: number) => {
      updateActiveFrame((f) => ({
        ...f,
        cueTip: { ...f.cueTip, speed, speedFine, enabled: true },
      }));
      const cue = framesRef.current[activeIdxRef.current]?.balls.find((b) => b.ballType === 'cue');
      if (!cue) return;
      setAimTargetFelt((prev) => {
        if (!prev) return prev;
        const du = prev.u - cue.u;
        const dv = prev.v - cue.v;
        const len = Math.hypot(du, dv * 0.5);
        if (len < 1e-4) return prev;
        const ux = du / len;
        const uy = dv / len;
        // Map power 1.0..5.0 -> reticle distance 0.12..0.62 of felt width
        const want = 0.12 + ((Math.max(1, Math.min(5, speedFine)) - 1) / 4) * 0.5;
        let k = want;
        if (ux > 1e-6) k = Math.min(k, (1.0 - cue.u) / ux);
        else if (ux < -1e-6) k = Math.min(k, (0.0 - cue.u) / ux);
        if (uy > 1e-6) k = Math.min(k, (1.0 - cue.v) / uy);
        else if (uy < -1e-6) k = Math.min(k, (0.0 - cue.v) / uy);
        k = Math.max(0.05, k);
        return { u: cue.u + ux * k, v: cue.v + uy * k };
      });
    },
    [updateActiveFrame]
  );

  // When the user drags the transparent aim reticle itself, sync shot power without moving the reticle
  const handleReticlePowerChange = useCallback(
    (speed: CueSpeed, speedFine: number) => {
      updateActiveFrame((f) => ({
        ...f,
        cueTip: { ...f.cueTip, speed, speedFine, enabled: true },
      }));
    },
    [updateActiveFrame]
  );

  const renderShotLab = (inline: boolean) => (
    <ShotLabBar
      inline={inline}
      pathMode={prefs.pathMode}
      onCyclePathMode={handleCyclePathMode}
      onNudgeAim={replaySim ? undefined : handleNudgeAim}
      collapsed={shotPanelCollapsed}
      onExpand={() => setShotPanelCollapsed(false)}
      cueTip={activeFrame.cueTip}
      ballStyleId={prefs.ballStyleId}
      hasCueBall={activeFrame.balls.some((b) => b.ballType === 'cue')}
      clothSpeedId={prefs.clothSpeedId}
      hasObstacleAhead={hasObstacleAhead}
      simulation={replaySim}
      currentTime={replayTime}
      isPlaying={isReplayPlaying}
      playbackRate={playbackRate}
      onChangeSpeed={handleSpeedSliderChange}
      onCycleClothSpeed={handleCycleClothSpeed}
      onChangeShotMode={handleChangeShotMode}
      onPlaceCueBall={handlePlaceCueBall}
      onProjectToAr={() => handleLaunchAr('spot')}
      onOpenSpinPad={toggleSpinPad}
      onShoot={handleShoot}
      onTogglePlay={() => {
        if (!replaySim) return;
        if (replayTimeRef.current >= replaySim.duration - 0.01) {
          replayTimeRef.current = 0;
          setReplayTime(0);
        }
        setIsReplayPlaying((v) => !v);
      }}
      onScrub={(t) => {
        setIsReplayPlaying(false);
        replayTimeRef.current = t;
        setReplayTime(t);
      }}
      onCyclePlaybackRate={() => setPlaybackRate((r) => (r === 1 ? 0.5 : r === 0.5 ? 0.25 : 1))}
      onReAim={clearReplay}
      onKeepResult={handleKeepSimResult}
      onSaveAsNextFrame={handleSaveSimAsNextFrame}
    />
  );

  return (
    <div
      className="h-full w-full overflow-hidden select-none relative"
      style={{
        background:
          'radial-gradient(ellipse at 50% 44%, #1c1a16 0%, #0e0d0b 68%)',
      }}
    >
      {/* FULL-BLEED EDGE-TO-EDGE POOL TABLE STAGE (100% viewport!) */}
      <main
        onPointerDownCapture={(e) => {
          if (
            !onboardingDismissed &&
            !(e.target as HTMLElement).closest('[data-onboarding-card]')
          ) {
            setOnboardingDismissed(true);
          }
          if (orbHints) dismissOrbHints();
        }}
        style={
          shotStacked && !hudHidden && bottomStackHeight > 0
            ? { paddingBottom: bottomStackHeight + 6 }
            : undefined
        }
        className={`absolute inset-0 z-0 transition-[padding] duration-200 ${
          hudHidden
            ? 'p-1'
            : `${
                activeDrill
                  ? 'pt-[calc(max(0.4rem,env(safe-area-inset-top))+42px)] md:pt-[84px]'
                  : 'pt-[max(0.375rem,env(safe-area-inset-top))] md:pt-[52px]'
              } ${
                shotStacked
                  ? 'pb-[166px] md:pb-[176px]'
                  : shortLandscape
                    ? 'pb-[106px] md:pb-[72px]'
                    : 'pb-[76px] md:pb-[72px]'
              }`
        }`}
      >
        <TableCanvas
          ref={tableRef}
          balls={activeFrame.balls}
          annotations={activeFrame.annotations}
          guideAnnotations={currentDrillStep?.guideAnnotations ?? []}
          showGuide={showDrillGuide}
          tableSizeId={effectiveTableSizeId}
          tableBrandId={prefs.tableBrandId}
          clothColorId={prefs.clothColorId}
          ballStyleId={prefs.ballStyleId}
          isPortrait={isPortrait}
          showDiamondGrid={prefs.showDiamondGrid}
          snapEnabled={prefs.snapEnabled}
          toolMode={toolMode}
          drawColor={drawColor}
          drawStrokeStyle={drawStrokeStyle}
          drawArrowEnd={drawArrowEnd}
          curveBendFactor={CURVE_BEND_PRESETS.find((p) => p.id === curveBendPreset)?.factor}
          selectedAnnotationId={selectedAnnotationId}
          isOverRemoveZone={isOverRemoveZone}
          allowDirectBallDrag={rackOpen}
          aimTargetFelt={aimTargetFelt}
          cueTip={activeFrame.cueTip}
          liveSimPreview={liveSimPreview}
          pathMode={prefs.pathMode}
          dropGhost={rackDropGhost}
          replaySimulation={replaySim}
          replayTime={replayTime}
          scanOverlayUrl={scanOverlayUrl}
          scanOverlayOpacity={scanOverlayOpacity}
          scanOverlayAnimated={scanOverlayAnimated}
          drillScanGrade={drillScanGrade}
          onAimChange={setAimTargetFelt}
          onAimPowerChange={handleReticlePowerChange}
          onSelectAnnotation={setSelectedAnnotationId}
          onBallDragStart={handleBallDragStart}
          onBallMove={handleBallMove}
          onBallDragMoveClient={handleBallDragMoveClient}
          onBallDragEndClient={handleBallDragEndClient}
          onBallRemove={handleBallRemove}
          onAddAnnotation={handleAddAnnotation}
          onUpdateAnnotation={handleUpdateAnnotation}
          onDeleteAnnotation={handleDeleteAnnotation}
          onRequestTextInput={(felt) => {
            setEditingTextId(null);
            setPendingTextPoint(felt);
            setPendingTextValue('');
          }}
          onEditTextAnnotation={(ann: TextAnnotation) => {
            setEditingTextId(ann.id);
            setPendingTextPoint(ann.position);
            setPendingTextValue(ann.text);
            setSelectedAnnotationId(ann.id);
          }}
          onZoomChange={setZoomLevel}
          onInteractingChange={setIsTableInteracting}
        />

        {/* Intuitive Empty-Table Start Screen (replaces stranded blank Move mode!) */}
        {activeFrame.balls.length === 0 &&
          activeFrame.annotations.length === 0 &&
          !activeDrill &&
          toolMode !== 'shoot' &&
          !hudHidden &&
          !onboardingDismissed && (
            <div
              data-onboarding-card
              className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 w-[min(340px,92%)] flex flex-col items-center gap-2.5"
            >
              <div className="pointer-events-auto relative w-full px-3.5 py-3.5 rounded-2xl bg-zinc-950/86 border border-white/15 backdrop-blur-xl text-center shadow-2xl space-y-2.5">
                <button
                  type="button"
                  data-testid="onboard-dismiss"
                  aria-label="Dismiss starter tips"
                  onClick={() => setOnboardingDismissed(true)}
                  className="absolute top-2 right-2 w-7 h-7 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
                <div className="px-6">
                  <div className="font-display text-[22px] leading-none font-semibold text-emerald-100">
                    Start on the table
                  </div>
                  <p className="text-[11.5px] text-zinc-400 mt-1">
                    Rack balls, deal a random spread, practice a drill, or scan a real table
                  </p>
                </div>

                {/* Primary 2-col Action Grid */}
                <div className="grid grid-cols-2 gap-1.5 text-left">
                  <button
                    type="button"
                    data-testid="onboard-8ball"
                    onClick={() => {
                      setOnboardingDismissed(true);
                      handleQuickRack('8-ball');
                    }}
                    className="h-11 px-3 rounded-xl bg-emerald-300 hover:bg-emerald-200 active:scale-[0.98] text-zinc-950 text-xs font-bold flex items-center gap-2 shadow-md transition-all"
                  >
                    <LayoutGrid className="w-4 h-4 flex-shrink-0" />
                    <span className="truncate">8-Ball Rack</span>
                  </button>
                  <button
                    type="button"
                    data-testid="onboard-random"
                    onClick={() => {
                      setOnboardingDismissed(true);
                      handleRandomLayout();
                    }}
                    className="h-11 px-3 rounded-xl bg-amber-400/22 hover:bg-amber-400/32 active:scale-[0.98] border border-amber-300/55 text-amber-100 text-xs font-bold flex items-center gap-2 shadow-md transition-all"
                  >
                    <Dices className="w-5 h-5 text-amber-300 flex-shrink-0" />
                    <span className="truncate">Random Spread</span>
                  </button>
                  <button
                    type="button"
                    data-testid="onboard-balls"
                    onClick={() => {
                      setOnboardingDismissed(true);
                      setToolMode('shoot');
                      setToolDiscOpen(false);
                      setRackOpen(true);
                    }}
                    className="h-10 px-3 rounded-xl bg-zinc-900/90 hover:bg-zinc-800 active:scale-[0.98] border border-white/12 text-zinc-100 text-xs font-semibold flex items-center gap-2 transition-all"
                  >
                    <span className="flex items-center -space-x-1 flex-shrink-0">
                      <span className="w-3 h-3 rounded-full bg-[#faf7ef] border border-zinc-400/60 inline-block" />
                      <span className="w-3 h-3 rounded-full bg-zinc-900 border border-white/40 text-[7px] font-extrabold text-white flex items-center justify-center">
                        8
                      </span>
                    </span>
                    <span className="truncate">Place Balls</span>
                  </button>
                  <button
                    type="button"
                    data-testid="onboard-drill"
                    onClick={() => {
                      setOnboardingDismissed(true);
                      openDrawer('drills');
                    }}
                    className="h-10 px-3 rounded-xl bg-sky-500/18 hover:bg-sky-500/28 active:scale-[0.98] border border-sky-400/45 text-sky-100 text-xs font-semibold flex items-center gap-2 transition-all"
                  >
                    <Target className="w-4 h-4 text-sky-300 flex-shrink-0" />
                    <span className="truncate">Try a Drill</span>
                  </button>
                  <button
                    type="button"
                    data-testid="onboard-map"
                    onClick={() => {
                      setOnboardingDismissed(true);
                      handleLaunchAr('simulate');
                    }}
                    className="h-10 px-3 rounded-xl bg-felt-500/20 hover:bg-felt-500/32 active:scale-[0.98] border border-felt-400/50 text-felt-100 text-xs font-semibold flex items-center gap-2 transition-all"
                  >
                    <ScanLine className="w-4 h-4 text-felt-300 flex-shrink-0" />
                    <span className="truncate">AR Map Table</span>
                  </button>
                  <button
                    type="button"
                    data-testid="onboard-photo"
                    onClick={() => {
                      setOnboardingDismissed(true);
                      setScannerDrillMode(false);
                      setScannerOpen(true);
                    }}
                    className="h-10 px-3 rounded-xl bg-zinc-900/90 hover:bg-zinc-800 active:scale-[0.98] border border-white/12 text-zinc-100 text-xs font-semibold flex items-center gap-2 transition-all"
                  >
                    <ImageIcon className="w-4 h-4 text-amber-300 flex-shrink-0" />
                    <span className="truncate">Import Photo</span>
                  </button>
                </div>

                <button
                  type="button"
                  data-testid="onboard-draw"
                  onClick={() => {
                    setOnboardingDismissed(true);
                    handleSelectTool('object-line', '#fbbf24', 'solid');
                  }}
                  className="w-full h-9 px-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-300 hover:text-white text-[11.5px] font-semibold flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Pencil className="w-3.5 h-3.5 text-sky-300" />
                  <span>Or jump straight into Drawing Mode</span>
                </button>
              </div>
              {installPrompt.canInstall && (
                <button
                  type="button"
                  data-testid="install-app-button"
                  onClick={installPrompt.install}
                  className="pointer-events-auto h-9 px-3.5 rounded-full bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-zinc-950 text-xs font-bold flex items-center gap-1.5 shadow-xl transition-all"
                >
                  <Download className="w-3.5 h-3.5" />
                  Install: always full screen
                </button>
              )}
            </div>
          )}
      </main>

      {/* FLOATING MINIMAL TRANSLUCENT TOP BAR */}
      {!hudHidden && (
        <header
          className={`hidden md:block fixed top-0 inset-x-0 z-30 px-4 pt-[max(0.4rem,env(safe-area-inset-top))] pointer-events-none transition-opacity duration-150 ${
            hudAutoFaded ? 'opacity-15' : 'opacity-100'
          }`}
        >
          {/* Wide screens only: phones get the whole height for the table and keep these
              controls in the strip above the dock. */}
          <div className="mx-auto max-w-6xl flex items-center justify-end gap-2">
            {/* Play-by-play shot strip */}
            {!activeDrill && (
              <div className={`${frames.length > 1 ? 'flex' : 'hidden lg:flex'} mr-auto pointer-events-auto`}>
                <SceneStrip
                  frames={frames}
                  activeIndex={activeFrameIndex}
                  onSelectFrame={handleSelectFrame}
                  onAddNextFrame={handleAddNextFrame}
                  onDeleteFrame={handleDeleteFrame}
                />
              </div>
            )}

            {/* Right Translucent Utility Capsule (Ultra-clean 3 icons on phones; rich desktop shortcuts!) */}
            <div className="pointer-events-auto flex items-center gap-0.5 sm:gap-1 p-1 rounded-2xl bg-zinc-950/78 border border-white/12 backdrop-blur-xl shadow-xl">
              <button
                type="button"
                onClick={handleUndo}
                disabled={undoStack.length === 0}
                title="Undo (Ctrl+Z)"
                aria-label="Undo"
                className="hidden md:flex w-8 h-7 rounded-xl items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none"
              >
                <Undo2 className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={handleRedo}
                disabled={redoStack.length === 0}
                title="Redo (Ctrl+Shift+Z)"
                aria-label="Redo"
                className="hidden md:flex w-8 h-7 rounded-xl items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none"
              >
                <Redo2 className="w-4 h-4" />
              </button>

              {/* Desktop quick-access buttons (on mobile these live inside the Magic Radial Wheel!) */}
              <button
                type="button"
                data-testid="scan-table-button"
                onClick={() => {
                  setScannerDrillMode(false);
                  setScannerOpen(true);
                }}
                title="Scan Real Table Photo (Camera → Virtual)"
                aria-label="Scan table photo"
                className="hidden md:flex h-7 px-2 rounded-xl items-center gap-1 text-xs font-medium text-sky-300 hover:text-white hover:bg-sky-500/20 transition-colors"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Scan</span>
              </button>

              <button
                type="button"
                data-testid="ar-spot-button"
                onClick={() => handleLaunchAr(activeDrill ? 'drill' : 'spot')}
                title="Cast this table onto a real pool table in AR"
                aria-label="Cast to AR"
                className="hidden md:flex h-7 px-2 rounded-xl items-center gap-1 text-xs font-medium text-felt-300 hover:text-white hover:bg-felt-500/20 transition-colors"
              >
                <ScanEye className="w-3.5 h-3.5" />
                <span>{hasTableContent ? 'Cast AR' : 'AR'}</span>
              </button>

              <button
                type="button"
                onClick={() => openDrawer('drills')}
                title="Drills Library"
                aria-label="Drills Library"
                className={`hidden md:flex h-7 px-2 rounded-xl items-center gap-1 text-xs font-medium transition-colors ${
                  activeDrill
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'text-zinc-300 hover:text-white hover:bg-white/10'
                }`}
              >
                <Target className="w-3.5 h-3.5" />
                <span>Drills</span>
              </button>

              <button
                type="button"
                onClick={() => setPrefs((p) => ({ ...p, showDiamondGrid: !p.showDiamondGrid }))}
                title="Toggle 8×4 Diamond Grid"
                aria-label="Toggle diamond grid"
                className={`hidden lg:flex w-8 h-7 rounded-xl items-center justify-center transition-colors ${
                  prefs.showDiamondGrid
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-zinc-300 hover:text-white hover:bg-white/10'
                }`}
              >
                <Grid3X3 className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => openDrawer('table')}
                title="Table Brand, Cloth Color, Size & Ball Style"
                aria-label="Table appearance"
                className="hidden md:flex w-8 h-7 rounded-xl items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10"
              >
                <Palette className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setIsPortrait((v) => !v)}
                title={isPortrait ? 'Switch to Landscape' : 'Switch to Portrait'}
                aria-label="Rotate table"
                className="hidden lg:flex w-8 h-7 rounded-xl items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10"
              >
                <RotateCw className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={handleClearAll}
                disabled={activeFrame.balls.length === 0 && activeFrame.annotations.length === 0 && !scanOverlayUrl}
                title="Clear table & markups"
                aria-label="Clear table"
                className="hidden md:flex w-8 h-7 rounded-xl items-center justify-center text-zinc-300 hover:text-rose-300 hover:bg-rose-500/15 disabled:opacity-30 disabled:pointer-events-none"
              >
                <Trash2 className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={handleExportPng}
                title="Export high-res PNG"
                aria-label="Export PNG"
                className="hidden lg:flex w-8 h-7 rounded-xl items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10"
              >
                <Download className="w-4 h-4" />
              </button>

              {fullscreen.available && (
                <button
                  type="button"
                  data-testid="fullscreen-button"
                  onClick={fullscreen.toggle}
                  title={fullscreen.active ? 'Exit full screen' : 'Full screen'}
                  aria-label={fullscreen.active ? 'Exit full screen' : 'Full screen'}
                  className={`w-8 h-7 rounded-xl flex items-center justify-center hover:bg-white/10 ${
                    fullscreen.active ? 'text-emerald-300' : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  {fullscreen.active ? (
                    <Minimize className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize className="w-3.5 h-3.5" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setRadialWheelOpen(false);
                  setToolDiscOpen(false);
                  setHudHidden(true);
                }}
                title="Focus Mode (Hide all controls)"
                aria-label="Hide HUD"
                className="w-8 h-7 rounded-xl flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10"
              >
                <EyeOff className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                data-testid="top-save-button"
                onClick={() => openDrawer('saved')}
                title={hasTableContent ? 'Save, Load & Share' : 'Saved Layouts & Library'}
                aria-label={hasTableContent ? 'Save and share' : 'Saved layouts and library'}
                className={`h-7 px-2.5 rounded-xl flex items-center gap-1.5 text-xs font-semibold transition-colors ${
                  hasTableContent
                    ? 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-400/45'
                    : 'bg-white/5 hover:bg-white/12 text-zinc-300 hover:text-white border border-white/10'
                }`}
              >
                <Save className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Save</span>
                {hasTableContent && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-emerald-400 flex-shrink-0"
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>
          </div>
        </header>
      )}

      {/* Collapsible Tap-Away Drill Coaching Pill & Popover (mounted outside header stacking context!) */}
      {activeDrill && !hudHidden && (
        <DrillCoachBar
          drill={activeDrill}
          stepIndex={drillStepIndex}
          showGuide={showDrillGuide}
          progress={currentDrillProg}
          scanGrade={drillScanGrade}
          faded={hudAutoFaded}
          onSelectStep={(idx) => {
            setDrillScanGrade(null);
            setScanOverlayUrl(null);
            loadDrillStep(activeDrill, idx);
          }}
          onToggleGuide={() => setShowDrillGuide((v) => !v)}
          onRecordMade={() => recordDrillAttempt(true, drillStepIndex)}
          onRecordMissed={() => recordDrillAttempt(false, drillStepIndex)}
          onResetStepBalls={() => {
            setDrillScanGrade(null);
            setScanOverlayUrl(null);
            loadDrillStep(activeDrill, drillStepIndex);
          }}
          onArSpotSetup={() => handleLaunchAr('drill')}
          onScanAfterShot={() => {
            setScannerDrillMode(true);
            setScannerOpen(true);
          }}
          onDismissGrade={() => setDrillScanGrade(null)}
          onExitDrill={handleExitDrill}
        />
      )}

      {/* Focus / Cinema Mode Restore Pill */}
      {hudHidden && (
        <button
          type="button"
          onClick={() => setHudHidden(false)}
          aria-label="Show controls"
          className="fixed bottom-3 right-3 z-40 h-9 px-3 rounded-full bg-zinc-950/75 hover:bg-zinc-900 border border-white/15 backdrop-blur-xl text-xs font-semibold text-zinc-200 flex items-center gap-1.5 shadow-xl"
        >
          <Eye className="w-3.5 h-3.5 text-emerald-400" />
          <span>HUD</span>
        </button>
      )}

      {/* Smart Zoom Pill — ONLY appears when zoomed in (>102%) so zero clutter at 100%! */}
      {zoomLevel > 1.02 && !hudHidden && (
        <div
          className={`fixed ${activeDrill ? 'top-12' : 'top-[max(0.5rem,env(safe-area-inset-top))]'} md:top-12 right-2.5 sm:right-4 z-30 flex items-center gap-1 p-1 rounded-xl bg-zinc-950/85 border border-white/12 backdrop-blur-xl shadow-lg transition-opacity duration-150 ${
            hudAutoFaded ? 'opacity-15 pointer-events-none' : 'opacity-100'
          }`}
        >
          <button
            type="button"
            onClick={() => tableRef.current?.zoomBy(0.85)}
            aria-label="Zoom out"
            className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-300 hover:bg-white/10"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => tableRef.current?.resetView()}
            title="Reset Zoom"
            className="px-1.5 h-7 rounded-lg text-[11px] font-semibold text-emerald-300 hover:bg-white/10 tabular-nums"
          >
            {Math.round(zoomLevel * 100)}%
          </button>
          <button
            type="button"
            onClick={() => tableRef.current?.zoomBy(1.2)}
            disabled={zoomLevel >= 3.45}
            aria-label="Zoom in"
            className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-300 hover:bg-white/10 disabled:opacity-30"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Optional Scanned Photo Backdrop Compare Pill (clearly dismissible; never locks you out of normal Move/Draw/Shoot!) */}
      {scanOverlayUrl && !hudHidden && (
        scanSliderExpanded ? (
          <div
            data-popover="scan"
            className="fixed top-[max(0.5rem,env(safe-area-inset-top))] md:top-12 left-2.5 sm:left-4 z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-zinc-950/92 border border-sky-400/45 backdrop-blur-xl shadow-xl"
          >
            <span className="text-[10.5px] font-semibold text-zinc-400 whitespace-nowrap">
              Virtual
            </span>
            <input
              type="range"
              aria-label="Blend scanned real photo backdrop with virtual table"
              min={0}
              max={1}
              step={0.02}
              value={scanOverlayOpacity}
              onPointerDown={() => {
                if (scanCollapseTimerRef.current) clearTimeout(scanCollapseTimerRef.current);
              }}
              onChange={(e) => {
                if (scanCollapseTimerRef.current) clearTimeout(scanCollapseTimerRef.current);
                setScanOverlayAnimated(false);
                setScanOverlayOpacity(parseFloat(e.target.value));
              }}
              className="w-20 sm:w-24 accent-sky-400 cursor-pointer"
            />
            <span className="text-[10.5px] font-semibold text-sky-200 whitespace-nowrap">
              Photo
            </span>
            <button
              type="button"
              onClick={() => setScanSliderExpanded(false)}
              title="Minimize photo compare bar"
              aria-label="Minimize photo compare bar"
              className="w-6 h-6 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center"
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              data-testid="remove-photo-backdrop"
              onClick={() => {
                setScanOverlayUrl(null);
                setScanOverlayOpacity(0);
              }}
              title="Remove photo backdrop and return to clean virtual cloth"
              aria-label="Remove photo backdrop"
              className="h-6 px-2 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/40 text-rose-200 text-[10.5px] font-semibold flex items-center gap-1 whitespace-nowrap"
            >
              <X className="w-3 h-3" />
              <span>Remove</span>
            </button>
          </div>
        ) : (
          <div
            className={`fixed top-[max(0.5rem,env(safe-area-inset-top))] md:top-12 left-2.5 sm:left-4 z-30 flex items-center gap-1 p-1 rounded-full bg-zinc-950/88 border border-sky-400/40 backdrop-blur-xl shadow-lg transition-opacity duration-150 ${
              hudAutoFaded ? 'opacity-15 pointer-events-none' : 'opacity-100'
            }`}
          >
            <button
              type="button"
              data-testid="photo-crossfade-chip"
              onClick={() => setScanSliderExpanded(true)}
              title="Compare scanned photo backdrop with virtual table"
              className="h-7 px-2.5 rounded-full hover:bg-sky-500/20 text-[11px] font-semibold text-sky-200 flex items-center gap-1.5"
            >
              <ImageIcon className="w-3.5 h-3.5 text-sky-300" />
              <span>Compare Photo</span>
            </button>
            <button
              type="button"
              data-testid="remove-photo-backdrop"
              onClick={() => {
                setScanOverlayUrl(null);
                setScanOverlayOpacity(0);
              }}
              title="Remove scanned photo backdrop"
              aria-label="Remove scanned photo backdrop"
              className="w-7 h-7 rounded-full hover:bg-rose-500/25 text-zinc-300 hover:text-rose-200 flex items-center justify-center"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )
      )}

      {/* Active Cue-Spin Indicator Pill */}
      {activeFrame.cueTip.enabled &&
        !spinPadOpen &&
        !activeDrill &&
        toolMode !== 'shoot' &&
        !scanOverlayUrl &&
        !hudHidden && (
          <button
            type="button"
            onClick={() => setSpinPadOpen(true)}
            className={`fixed top-[max(0.5rem,env(safe-area-inset-top))] md:top-12 left-2.5 sm:left-4 z-30 flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-zinc-950/85 hover:bg-zinc-900 border border-white/15 backdrop-blur-xl shadow-lg transition-opacity duration-150 ${
              hudAutoFaded ? 'opacity-15 pointer-events-none' : 'opacity-100'
            }`}
          >
            <svg width="20" height="20" viewBox="-14 -14 28 28">
              <circle cx="0" cy="0" r="12" fill="#faf7ef" />
              <circle
                cx={activeFrame.cueTip.tipX * 11}
                cy={-activeFrame.cueTip.tipY * 11}
                r="2.8"
                fill={activeFrame.cueTip.shotMode === 'jump' ? '#7c3aed' : '#dc2626'}
              />
            </svg>
            <span className="text-[11px] font-medium text-zinc-200">
              {describeCueTip(activeFrame.cueTip.tipX, activeFrame.cueTip.tipY)} ·{' '}
              {activeFrame.cueTip.speed}/5
            </span>
          </button>
        )}

      {/* Interactive Cue-Ball Spin, Shot Mode & Speed Popover (Bottom-Left Thumb Zone!) */}
      {spinPadOpen && (
        <div
          data-testid="spin-pad-backdrop"
          className="fixed inset-0 z-[29]"
          onPointerDown={() => setSpinPadOpen(false)}
        />
      )}
      {spinPadOpen && (
        <div
          data-popover="spin"
          className={`fixed left-2.5 sm:left-4 z-40 ${
            shortLandscape ? 'bottom-[56px]' : 'bottom-[66px]'
          }`}
        >
          <CueSpinPad
            wide={shortLandscape}
            cueTip={activeFrame.cueTip}
            clothSpeedId={prefs.clothSpeedId}
            onChangeClothSpeed={handleChangeClothSpeed}
            onChange={(nextCueTip: CueTipState) => {
              updateActiveFrame((f) => ({ ...f, cueTip: nextCueTip }));
            }}
            onClose={() => setSpinPadOpen(false)}
          />
        </div>
      )}

      {/* Inline Text Callout Input Popover (Create or Edit / Delete) */}
      {pendingTextPoint && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] px-4"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) {
              setPendingTextPoint(null);
              setEditingTextId(null);
            }
          }}
        >
          <form
            onSubmit={handleCommitText}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setPendingTextPoint(null);
                setEditingTextId(null);
              }
            }}
            className="w-full max-w-xs rounded-2xl bg-zinc-950 border border-white/15 p-3.5 shadow-2xl space-y-2.5"
          >
            <div className="text-xs font-semibold text-white">
              {editingTextId ? 'Edit Shot Label' : 'Add Shot Label'}
            </div>
            <input
              autoFocus
              type="text"
              maxLength={24}
              value={pendingTextValue}
              onChange={(e) => setPendingTextValue(e.target.value)}
              placeholder="e.g. 1, STUN, 2 RAILS..."
              className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-white/15 focus:border-emerald-400 focus:outline-none text-sm text-white"
            />
            <div className="flex items-center justify-between gap-2">
              {editingTextId ? (
                <button
                  type="button"
                  data-testid="text-modal-delete"
                  onClick={() => {
                    handleDeleteAnnotation(editingTextId);
                    setEditingTextId(null);
                    setPendingTextPoint(null);
                    setPendingTextValue('');
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/40 text-rose-200 text-xs font-semibold flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPendingTextPoint(null);
                    setEditingTextId(null);
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!pendingTextValue.trim()}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-zinc-950 text-xs font-semibold"
                >
                  {editingTextId ? 'Save' : 'Place Label'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* FLOATING BOTTOM TWIN-THUMB DOCK + CONTEXTUAL FLOATING PILLS */}
      {!hudHidden && (
        <div
          ref={bottomStackRef}
          className="fixed bottom-0 inset-x-0 z-30 pointer-events-none pb-[max(0.45rem,env(safe-area-inset-bottom))] flex flex-col items-center gap-1.5"
        >
          {/* Compact Floating Markup Selection Pill (works in Move AND Draw modes!) */}
          {selectedAnnotation && !isDraggingTableBall && toolMode !== 'shoot' && (
            <div
              data-testid="selected-markup-pill"
              onPointerDown={(e) => e.stopPropagation()}
              className={`pointer-events-auto flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-zinc-950/92 border border-sky-400/45 backdrop-blur-xl shadow-2xl transition-opacity duration-150 ${
                hudAutoFaded ? 'opacity-15 pointer-events-none' : 'opacity-100'
              }`}
            >
              {selectedAnnotation.type === 'text' && (
                <button
                  type="button"
                  data-testid="selected-markup-edit"
                  onClick={() => {
                    setEditingTextId(selectedAnnotation.id);
                    setPendingTextPoint(selectedAnnotation.position);
                    setPendingTextValue(selectedAnnotation.text);
                  }}
                  className="h-7 px-2.5 rounded-full bg-sky-500/20 hover:bg-sky-500/35 border border-sky-400/40 text-sky-200 text-xs font-semibold flex items-center gap-1 whitespace-nowrap"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Edit</span>
                </button>
              )}

              {selectedIsCurve && (
                <button
                  type="button"
                  data-testid="curve-flip-arc"
                  onClick={handleFlipSelectedCurve}
                  className="h-7 px-2.5 rounded-full bg-sky-500/20 hover:bg-sky-500/35 border border-sky-400/40 text-sky-200 text-xs font-semibold flex items-center gap-1 whitespace-nowrap"
                >
                  <FlipVertical2 className="w-3.5 h-3.5" />
                  <span>Flip Arc</span>
                </button>
              )}

              {/* Cycle Color Dot on Selected Markup */}
              <button
                type="button"
                title="Cycle selected markup color"
                aria-label="Cycle selected markup color"
                onClick={() => {
                  const idx = DRAW_COLOR_SWATCHES.findIndex(
                    (c) => c.hex === selectedAnnotation.color
                  );
                  const nextHex =
                    DRAW_COLOR_SWATCHES[(idx + 1) % DRAW_COLOR_SWATCHES.length].hex;
                  handleUpdateAnnotation(
                    selectedAnnotation.id,
                    (ann) => ({ ...ann, color: nextHex }),
                    true
                  );
                }}
                className="w-6 h-6 rounded-full border-2 border-white/80 hover:scale-110 transition-transform flex-shrink-0"
                style={{ backgroundColor: selectedAnnotation.color }}
              />

              {/* Cycle Stroke Style if markup supports strokeStyle */}
              {'strokeStyle' in selectedAnnotation && (
                <button
                  type="button"
                  title="Cycle selected stroke style"
                  onClick={() => {
                    const idx = STROKE_STYLE_ORDER.indexOf(selectedAnnotation.strokeStyle);
                    const nextStyle =
                      STROKE_STYLE_ORDER[(idx + 1) % STROKE_STYLE_ORDER.length];
                    handleUpdateAnnotation(
                      selectedAnnotation.id,
                      (ann) =>
                        'strokeStyle' in ann ? { ...ann, strokeStyle: nextStyle } : ann,
                      true
                    );
                  }}
                  className="h-7 px-2 rounded-full bg-white/10 hover:bg-white/20 text-zinc-200 text-[11px] font-semibold capitalize whitespace-nowrap"
                >
                  {selectedAnnotation.strokeStyle}
                </button>
              )}

              <button
                type="button"
                data-testid="selected-markup-delete"
                onClick={() => handleDeleteAnnotation(selectedAnnotation.id)}
                className="h-7 px-2.5 rounded-full bg-rose-500/22 hover:bg-rose-500/35 border border-rose-400/45 text-rose-200 text-xs font-semibold flex items-center gap-1 whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>
                  Delete<span className="hidden sm:inline"> Markup</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => setSelectedAnnotationId(null)}
                aria-label="Deselect markup"
                className="w-6 h-6 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Contextual Pop-Over Tray 2: Physics Shot Lab Bar (in Shoot Mode) */}
          {shotStacked && (
            <div
              className={`w-full pointer-events-auto transition-opacity duration-150 ${
                isTableInteracting ? 'opacity-20 pointer-events-none' : 'opacity-100'
              }`}
            >
              {renderShotLab(false)}
            </div>
          )}

          {/* Contextual Pop-Over Tray 3: Collapsible Translucent Ball Rack (or Remove Drop Zone while dragging!) */}
          {(isDraggingTableBall || rackPresent) && (
            <div className={`w-full ${rackClosing ? 'pointer-events-none' : 'pointer-events-auto'}`}>
              <BallRack
                floating
                closing={rackClosing}
                activeBallTypes={activeBallTypes}
                ballStyleId={prefs.ballStyleId}
                isSnooker={isSnooker}
                isDraggingTableBall={isDraggingTableBall}
                isOverRemoveZone={isOverRemoveZone}
                removeZoneRef={removeZoneRef}
                onToggleBall={handleToggleRackBall}
                onDropFromRack={handleDropFromRack}
                onRackLiftChange={setIsRackLifting}
                onRackHover={handleRackHover}
                onRackHoverEnd={handleRackHoverEnd}
                onRandomize={handleRandomLayout}
                onQuickRack={handleQuickRack}
                onClearAll={handleClearAll}
                onClose={() => setRackOpen(false)}
              />
            </div>
          )}

          {/* Every shot of the play-by-play, opened from the stepper's counter */}
          {shotListOpen && !activeDrill && !isDraggingTableBall && (
            <div data-popover="shots" className="md:hidden pointer-events-auto max-w-full px-2">
              <SceneStrip
                frames={frames}
                activeIndex={activeFrameIndex}
                onSelectFrame={handleSelectFrame}
                onAddNextFrame={handleAddNextFrame}
                onDeleteFrame={handleDeleteFrame}
              />
            </div>
          )}

          {/* Phone utility strip: Save · Cast AR · Clear · Hide | previous / next shot | Undo · Redo.
              It lies over the table's end rail (never the cloth), so it costs the table no height.
              Fades with the rest of the HUD but keeps its space. */}
          {!isDraggingTableBall && !shotInline && !(shotStacked && replaySim !== null && shotPanelCollapsed) && (
            <div
              data-popover="rack shot shots"
              data-testid="utility-strip"
              aria-hidden={undoRowHidden}
              className={`md:hidden max-w-full px-1.5 flex items-center justify-center gap-1 transition-opacity duration-150 ${
                undoRowHidden ? 'opacity-0 pointer-events-none' : 'opacity-100 pointer-events-auto'
              }`}
            >
              <div className="h-10 flex items-stretch rounded-xl border border-zinc-600 bg-zinc-950/90 shadow-lg overflow-hidden">
                <button
                  type="button"
                  data-testid="strip-save-button"
                  onClick={() => openDrawer('saved')}
                  tabIndex={undoRowHidden ? -1 : undefined}
                  title={hasTableContent ? 'Save, load and share' : 'Saved layouts'}
                  aria-label={hasTableContent ? 'Save this layout' : 'Saved layouts'}
                  className="relative w-9 flex items-center justify-center text-zinc-100 active:bg-zinc-800"
                >
                  <Save className="w-[18px] h-[18px]" />
                  {hasTableContent && (
                    <span
                      aria-hidden="true"
                      className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-amber-400"
                    />
                  )}
                </button>
                {hasTableContent && (
                  <button
                    type="button"
                    data-testid="strip-ar-cast-button"
                    onClick={() => handleLaunchAr(activeDrill ? 'drill' : 'spot')}
                    tabIndex={undoRowHidden ? -1 : undefined}
                    title="Cast this layout onto a real table in AR"
                    aria-label="Cast layout to AR"
                    className="w-9 border-l border-zinc-700 flex items-center justify-center text-felt-300 active:bg-zinc-800"
                  >
                    <ScanEye className="w-[18px] h-[18px]" />
                  </button>
                )}
                {hasTableContent && (
                  <button
                    type="button"
                    data-testid="strip-clear-button"
                    onClick={handleClearAll}
                    tabIndex={undoRowHidden ? -1 : undefined}
                    title="Clear table & markups"
                    aria-label="Clear table"
                    className="w-9 border-l border-zinc-700 flex items-center justify-center text-rose-300 active:bg-zinc-800"
                  >
                    <Trash2 className="w-[17px] h-[17px]" />
                  </button>
                )}
                <button
                  type="button"
                  data-testid="strip-hide-button"
                  onClick={() => {
                    setRadialWheelOpen(false);
                    setToolDiscOpen(false);
                    setHudHidden(true);
                  }}
                  tabIndex={undoRowHidden ? -1 : undefined}
                  title="Hide the controls"
                  aria-label="Hide the controls"
                  className="w-9 border-l border-zinc-700 flex items-center justify-center text-zinc-300 active:bg-zinc-800"
                >
                  <EyeOff className="w-[17px] h-[17px]" />
                </button>
              </div>

              <ShotStepper
                index={stepperIndex}
                count={stepperCount}
                noun={activeDrill ? 'Step' : 'Shot'}
                onPrev={() => handleStepShot(-1)}
                onNext={() => handleStepShot(1)}
                onAdd={activeDrill ? undefined : handleAddShotFromHere}
                onOpenList={
                  !activeDrill && frames.length > 1 ? () => setShotListOpen((v) => !v) : undefined
                }
                listOpen={shotListOpen}
              />

              <div className="h-10 flex items-stretch rounded-xl border border-zinc-600 bg-zinc-950/90 shadow-lg overflow-hidden">
                <button
                  type="button"
                  data-testid="lower-undo-button"
                  onClick={handleUndo}
                  disabled={undoStack.length === 0}
                  tabIndex={undoRowHidden ? -1 : undefined}
                  title="Undo"
                  aria-label="Undo"
                  className="w-10 flex items-center justify-center text-zinc-100 active:bg-zinc-800 disabled:text-zinc-600"
                >
                  <Undo2 className="w-[19px] h-[19px] stroke-[2.3]" />
                </button>
                <button
                  type="button"
                  data-testid="lower-redo-button"
                  onClick={handleRedo}
                  disabled={redoStack.length === 0}
                  tabIndex={undoRowHidden ? -1 : undefined}
                  title="Redo"
                  aria-label="Redo"
                  className="w-10 border-l border-zinc-700 flex items-center justify-center text-zinc-100 active:bg-zinc-800 disabled:text-zinc-600"
                >
                  <Redo2 className="w-[19px] h-[19px] stroke-[2.3]" />
                </button>
              </div>
            </div>
          )}

          {/* Twin-Thumb Dock: [ToolRadialDisc] · [Balls | Move | Shoot | Draw] · [RadialNavWheel] */}
          <div
            ref={dockRowRef}
            data-testid="thumb-dock"
            data-popover="rack shot"
            className={`w-full flex items-center justify-between gap-1.5 sm:gap-2 ${
              shortLandscape
                ? 'pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))]'
                : 'max-w-xl px-2 sm:px-4'
            }`}
          >
            {/* Left Thumb: Radial Tool Disc (zero felt obstruction!) */}
            {!shotInline && (
              <div className="pointer-events-auto flex-shrink-0">
                <ToolRadialDisc
                  open={toolDiscOpen}
                  hint={orbHints?.ids.includes('tools') ? orbHints.phase : null}
                  onOpenChange={(next) => {
                    setToolDiscOpen(next);
                    if (next) {
                      markOrbOpened('tools');
                      dismissOrbHints();
                      setOnboardingDismissed(true);
                      setRadialWheelOpen(false);
                      if (window.innerWidth < 768) setRackOpen(false);
                    }
                  }}
                  hidden={hudAutoFaded}
                  compact={shortLandscape}
                  toolMode={toolMode}
                  drawColor={drawColor}
                  drawStrokeStyle={drawStrokeStyle}
                  drawArrowEnd={drawArrowEnd}
                  curveBendPreset={curveBendPreset}
                  snapEnabled={prefs.snapEnabled}
                  annotationCount={activeFrame.annotations.length}
                  onSelectTool={(mode, color, style) => {
                    handleSelectTool(mode, color, style);
                    if (window.innerWidth < 768 && mode !== 'move') {
                      setRackOpen(false);
                    }
                  }}
                  onChangeColor={handleChangeDrawColor}
                  onChangeStrokeStyle={setDrawStrokeStyle}
                  onToggleArrowEnd={() => setDrawArrowEnd((v) => !v)}
                  onChangeCurveBendPreset={handleChangeCurveBendPreset}
                  onToggleSnap={() => setPrefs((p) => ({ ...p, snapEnabled: !p.snapEnabled }))}
                  onClearAnnotations={handleClearAnnotations}
                />
              </div>
            )}

            {/* Center: Segmented Glass Pill (Balls | Shoot · Draw · Hand) */}
            <div
              className={`pointer-events-auto flex-shrink-0 h-11 p-1 rounded-2xl bg-zinc-950/82 border border-white/12 backdrop-blur-xl shadow-xl flex items-center gap-0.5 transition-opacity duration-150 ${
                hudAutoFaded ? 'opacity-15 pointer-events-none' : 'opacity-100'
              }`}
            >
              {!shotInline && (
                <>
                  <button
                    type="button"
                    data-testid="toggle-rack-button"
                    onClick={() => {
                      setOnboardingDismissed(true);
                      setToolDiscOpen(false);
                      setRackOpen((v) => !v);
                    }}
                    className={`h-9 px-2 sm:px-2.5 rounded-xl text-[11px] sm:text-xs font-bold flex items-center gap-1 transition-colors ${
                      rackOpen
                        ? 'bg-emerald-500/22 text-emerald-200 ring-1 ring-emerald-400/45'
                        : 'text-zinc-300 hover:text-white hover:bg-white/10'
                    }`}
                  >
                    <span className="flex items-center -space-x-1.5 flex-shrink-0">
                      <span className="w-3 h-3 rounded-full bg-[#faf7ef] border border-zinc-400/60 shadow-sm inline-block" />
                      <span className="w-3 h-3 rounded-full bg-zinc-900 border border-white/40 text-[7px] font-extrabold text-white flex items-center justify-center">
                        8
                      </span>
                    </span>
                    {dockSqueeze < 1 && <span>Balls</span>}
                    {activeFrame.balls.length > 0 && (
                      <span className="px-1 py-0.5 rounded-full bg-white/10 text-[9.5px] font-bold tabular-nums text-zinc-200">
                        {activeFrame.balls.length}
                      </span>
                    )}
                  </button>
                  <div className="w-px h-5 bg-white/10 mx-0.5 flex-shrink-0" />
                </>
              )}

              <button
                type="button"
                data-testid="dock-mode-shoot"
                onClick={() => {
                  if (toolMode === 'shoot' && rackOpen) {
                    setRackOpen(false);
                    return;
                  }
                  if (toolMode === 'shoot' && replaySim !== null && shotStacked) {
                    setShotPanelCollapsed((v) => !v);
                    return;
                  }
                  handleSelectTool('shoot');
                  setToolDiscOpen(false);
                  setRackOpen(false);
                }}
                className={`h-9 rounded-xl text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1 transition-colors ${
                  shortLandscape || dockSqueeze >= 2 ? 'w-9 px-0' : 'w-[68px] sm:w-[76px] px-1.5'
                } ${
                  toolMode === 'shoot'
                    ? 'bg-amber-400 text-zinc-950 shadow-sm'
                    : 'text-zinc-300 hover:text-amber-200 hover:bg-white/10'
                }`}
              >
                <CueIcon className="w-3.5 h-3.5 flex-shrink-0" />
                <span className={shortLandscape || dockSqueeze >= 2 ? 'hidden' : ''}>Shoot</span>
              </button>

              <button
                type="button"
                data-testid="dock-mode-draw"
                onClick={() => {
                  if (!isDrawToolActive) {
                    const lastTool = lastDrawToolRef.current;
                    handleSelectTool(lastTool);
                    if (window.innerWidth < 768) setRackOpen(false);
                  } else {
                    setToolDiscOpen((v) => {
                      const next = !v;
                      if (next) {
                        setRadialWheelOpen(false);
                        if (window.innerWidth < 768) setRackOpen(false);
                      }
                      return next;
                    });
                  }
                }}
                className={`h-9 rounded-xl text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1 transition-colors ${
                  shortLandscape || dockSqueeze >= 2 ? 'w-9 px-0' : 'w-[68px] sm:w-[76px] px-1.5'
                } ${
                  isDrawToolActive || toolDiscOpen
                    ? 'bg-sky-500 text-zinc-950 shadow-sm'
                    : 'text-zinc-300 hover:text-sky-200 hover:bg-white/10'
                }`}
              >
                <Pencil className="w-3.5 h-3.5 flex-shrink-0" />
                <span className={shortLandscape || dockSqueeze >= 2 ? 'hidden' : ''}>Draw</span>
              </button>

              <button
                type="button"
                data-testid="dock-mode-move"
                aria-label="Move balls & pan (Hand)"
                title="Move balls & pan (Hand)"
                onClick={() => {
                  handleSelectTool('move');
                  setToolDiscOpen(false);
                }}
                className={`h-9 w-9 rounded-xl flex items-center justify-center transition-colors ${
                  toolMode === 'move'
                    ? 'bg-emerald-500 text-zinc-950 shadow-sm'
                    : 'text-zinc-300 hover:text-white hover:bg-white/10'
                }`}
              >
                <Hand className="w-4 h-4 flex-shrink-0" />
              </button>
            </div>

            {/* Sideways phone: the whole Shot Lab lives in this one row */}
            {shotInline && (
              <div
                className={`pointer-events-auto flex-1 min-w-0 transition-opacity duration-150 ${
                  isTableInteracting ? 'opacity-20 pointer-events-none' : 'opacity-100'
                }`}
              >
                {renderShotLab(true)}
              </div>
            )}

            {/* Right Thumb: Tangent Magic Radial Command Wheel Hub Orb */}
            <div className="pointer-events-auto flex-shrink-0">
              <RadialNavWheel
                open={radialWheelOpen}
                hint={orbHints?.ids.includes('nav') ? orbHints.phase : null}
                onOpenChange={(next) => {
                  setRadialWheelOpen(next);
                  if (next) {
                    markOrbOpened('nav');
                    dismissOrbHints();
                    setOnboardingDismissed(true);
                    setToolDiscOpen(false);
                  }
                }}
                hidden={hudAutoFaded}
                compact={shortLandscape}
                activeDrill={Boolean(activeDrill)}
                showDiamondGrid={prefs.showDiamondGrid}
                isPortrait={isPortrait}
                canClear={activeFrame.balls.length > 0 || activeFrame.annotations.length > 0 || Boolean(scanOverlayUrl)}
                onLaunchAr={handleLaunchAr}
                onOpenPhotoScanner={() => {
                  setScannerDrillMode(false);
                  setScannerOpen(true);
                }}
                onOpenDrills={() => openDrawer('drills')}
                onOpenTableStyle={() => openDrawer('table')}
                onOpenSaveShare={() => openDrawer('saved')}
                onAddShotFrame={handleAddNextFrame}
                onToggleGrid={() =>
                  setPrefs((p) => ({ ...p, showDiamondGrid: !p.showDiamondGrid }))
                }
                onToggleRotate={() => setIsPortrait((v) => !v)}
                onExportPng={handleExportPng}
                onClearAll={handleClearAll}
              />
            </div>
          </div>
        </div>
      )}

      {/* Unified Library & Table Customization Drawer */}
      <StudioDrawer
        open={drawerOpen}
        initialTab={drawerTab}
        activeDrillId={activeDrill?.id ?? null}
        ballCount={displayBalls.length}
        annotationCount={activeFrame.annotations.length}
        frameCount={frames.length}
        previewBalls={displayBalls}
        hasUnsavedWork={hasTableContent}
        defaultSaveTitle={title}
        tableSizeId={prefs.tableSizeId}
        tableBrandId={prefs.tableBrandId}
        clothColorId={prefs.clothColorId}
        clothSpeedId={prefs.clothSpeedId}
        ballStyleId={prefs.ballStyleId}
        showDiamondGrid={prefs.showDiamondGrid}
        savedDiagrams={savedDiagrams}
        drillProgress={drillProgress}
        onClose={() => setDrawerOpen(false)}
        onSelectDrill={handleSelectDrill}
        onApplyRack={handleApplyRack}
        onRandomLayout={handleRandomLayout}
        onClearAll={handleClearAll}
        onSaveDiagram={handleSaveDiagram}
        onLoadDiagram={handleLoadDiagram}
        onDeleteDiagram={handleDeleteDiagram}
        onExportPng={handleExportPng}
        onCopyShareLink={handleCopyShareLink}
        onChangeTableSize={handleChangeTableSize}
        onChangeTableBrand={handleChangeTableBrand}
        onChangeClothColor={handleChangeClothColor}
        onChangeClothSpeed={handleChangeClothSpeed}
        onChangeBallStyle={handleChangeBallStyle}
        onToggleDiamondGrid={() =>
          setPrefs((p) => ({ ...p, showDiamondGrid: !p.showDiamondGrid }))
        }
      />

      {/* Camera Photo -> Virtual Table Scanner Modal */}
      <TableScannerModal
        open={scannerOpen}
        tableSizeId={effectiveTableSizeId}
        ballStyleId={prefs.ballStyleId}
        activeDrillName={activeDrill?.name ?? null}
        activeDrillStep={currentDrillStep}
        isDrillAfterShotMode={scannerDrillMode}
        onClose={() => setScannerOpen(false)}
        onImport={handleScannerImport}
      />

      {/* Unified Full-Screen Live 3D AR Experience (WebXR 6-DoF + Camera Vision + Simulator) */}
      <ArSpotterModal
        ref={arSpotterRef}
        balls={activeFrame.balls}
        annotations={
          currentDrillStep && showDrillGuide
            ? [...currentDrillStep.guideAnnotations, ...activeFrame.annotations]
            : activeFrame.annotations
        }
        tableSizeId={effectiveTableSizeId}
        clothColorId={prefs.clothColorId}
        activeDrill={activeDrill}
        activeDrillStepIndex={drillStepIndex}
        onImportSnapshot={handleArSnapshotImport}
        onSelectDrillFromAr={handleSelectDrill}
        onSyncVirtualBalls={(nextBalls) => {
          const sanitized = sanitizeAllBalls(nextBalls, effectiveTableSizeId);
          updateActiveFrame((f) => ({ ...f, balls: sanitized }));
        }}
        onOpenPhotoScanner={() => {
          setScannerDrillMode(false);
          setScannerOpen(true);
        }}
      />

      {appUpdate.updateAvailable && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="New version available"
          data-testid="app-update-modal"
          className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 backdrop-blur-sm px-4"
        >
          <div className="w-full max-w-xs rounded-2xl bg-zinc-950 border border-felt-400/55 shadow-2xl p-5 text-center space-y-4">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-felt-500/20 border border-felt-400/50 flex items-center justify-center text-felt-300">
              <RefreshCw className={`w-6 h-6 ${appUpdate.isUpdating ? 'animate-spin' : ''}`} />
            </div>
            <div className="space-y-1.5">
              <h2 className="font-display text-[24px] leading-none font-semibold text-emerald-100">
                New version ready
              </h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                A newer build of Tangent is available. Tap below to update cleanly — no cache
                clearing needed.
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                data-testid="app-update-now"
                disabled={appUpdate.isUpdating}
                onClick={() => void appUpdate.applyUpdate()}
                className="w-full h-11 rounded-xl bg-felt-500 hover:bg-felt-400 disabled:opacity-70 text-zinc-950 text-sm font-extrabold flex items-center justify-center gap-2 shadow-lg transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${appUpdate.isUpdating ? 'animate-spin' : ''}`} />
                <span>{appUpdate.isUpdating ? 'Updating…' : 'Update Now'}</span>
              </button>
              <button
                type="button"
                data-testid="app-update-later"
                disabled={appUpdate.isUpdating}
                onClick={appUpdate.dismissUpdate}
                className="w-full h-9 rounded-xl text-xs font-semibold text-zinc-400 hover:text-white hover:bg-white/5 transition-colors"
              >
                Not now
              </button>
            </div>
          </div>
        </div>
      )}

      {toastMsg && (
        <div
          role="status"
          data-testid="toast"
          className="fixed top-[max(0.75rem,env(safe-area-inset-top))] md:top-auto md:bottom-24 left-1/2 -translate-x-1/2 z-[90] max-w-[86vw] px-4 py-2 rounded-full bg-zinc-900/95 border border-emerald-400/40 text-xs font-medium text-emerald-100 text-center shadow-2xl backdrop-blur-md pointer-events-none"
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}
