import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Dices, PlusCircle, Projector, Layers, Library, Settings2, Triangle,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  FlipVertical2,
  Grid3X3,
  Image as ImageIcon,
  Maximize,
  Minimize,
  Palette,
  Pencil,
  RefreshCw,
  RotateCw,
  Target,
  Trash2,
  Trophy,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Action, BallEditor, GameBall, Dock, InkPicks, InkSettings, Sheet, TopBar } from './components/Workbench';
import { ballName, freeBall, games, rackBalls, tapFeedback } from './lib/game';
import ThumbWheel, { type WheelPress } from './components/ThumbWheel';
import { ImportShotLink, RemoteControl } from './components/ProjectionLink';
import ProjectionView from './components/Projector';
import ShareShot from './components/ShareShot';
import './workbench.css';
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
  Game,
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
import { withCuePower, type CuePull } from '@/lib/cue-stroke';
import {
  applyShotClockFoul,
  createMatchSession,
  getTargetBallTypes,
  loadActiveMatch,
  matchToShotFrames,
  needsPocketCall,
  pocketLabel,
  resolveMatchShot,
  rewindToBeforeShot,
  saveActiveMatch,
  startNextRack,
  toMatchGame,
  type MatchConfig,
  type MatchSession,
} from '@/lib/match-engine';
import { playCueStrike, playJumpStrike, playSimSoundEvent, preloadPoolAudio } from '@/lib/pool-audio';
import { gradeDrillOutcome, type DrillScanGrade } from '@/lib/table-scanner';
import {
  CLOTH_SPEEDS,
  feltToTablePx,
  getBallRadiusPx,
  TABLE_SIZES,
} from '@/lib/table-spec';
import {
  decodeShareHash,
  encodeShareHash,
  loadDrillProgress,
  loadPrefs,
  PATH_MODE_ORDER,
  loadSavedDiagrams,
  saveDrillProgress,
  savePrefs,
  saveSavedDiagrams,
  loadDraft, saveDraft,
  type UserPrefs,
} from '@/lib/storage';
import { diagramPng, downloadFile, renderDiagram } from '@/lib/export-png';
import { getPocketOverlayUrl, pocketArtVariantFor } from '@/lib/pocket-art';
import { computeGhostBallFelt, describeCueTip } from '@/lib/geometry';
import { BACK_PRIORITY, useBackDismiss } from '@/lib/back-stack';
import {
  SHORT_LANDSCAPE_QUERY,
  useAppUpdateChecker,
  useFullscreen,
  useInstallPrompt,
  useMediaQuery,
} from '@/lib/app-shell';
import TableCanvas, {
  TABLE_ASSET_SRCS,
  type TableCanvasHandle,
} from '@/components/TableCanvas';
import BallRack, { RemoveZone, type QuickRackPreset } from '@/components/BallRack';
import { COLORS as DRAW_COLOR_SWATCHES, CURVE_BEND_PRESETS, type CurveBendPreset } from '@/components/DrawToolbar';
import CueSpinPad from '@/components/CueSpinPad';
import ShotStepper from '@/components/ShotStepper';
import SceneStrip from '@/components/SceneStrip';
import DrillCoachBar from '@/components/DrillCoachBar';
import {
  MatchBannerOverlay,
  MatchMenuSheet,
  MatchSetupSheet,
  MatchTimelineBar,
  MatchTopHud,
} from '@/components/MatchArena';
import ShotLabBar, { CuePullMeter } from '@/components/ShotLabBar';
import StudioDrawer, { type DrawerTab } from '@/components/StudioDrawer';
import TableScannerModal, { type ScanImportPayload } from '@/components/TableScannerModal';
import ArSpotterModal, {
  type ArSnapshotImport,
  type ArSpotterHandle,
} from '@/components/ArSpotterModal';
import type { ArEntryIntent } from '@/components/RadialNavWheel';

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

const RACK_NOTES: Record<QuickRackPreset, string> = {
  '8-ball': 'Full triangle on the foot spot',
  '9-ball': 'Diamond, 1 on the spot, 9 in the middle',
  '10-ball': 'Triangle, 10 in the middle of row three',
  snooker: '15 reds and six colours on their spots',
};

/** True when a pointer event landed inside the named pop-over (or something that belongs to it). */
function isWithinPopover(target: EventTarget | null, name: string): boolean {
  return target instanceof Element && Boolean(target.closest(`[data-popover~="${name}"]`));
}
const STROKE_STYLE_ORDER: readonly StrokeStyle[] = ['solid', 'dashed', 'dotted'];

export default function App() {
  const [shared] = useState(() => decodeShareHash(window.location.hash));
  const [draft] = useState(() => shared ? null : loadDraft());
  const [prefs, setPrefs] = useState<UserPrefs>(() => {
    const base = loadPrefs();
    const source = shared ?? draft;
    return source ? { ...base, tableSizeId: source.tableSizeId, game: source.game ?? base.game,
      tableBrandId: source.tableBrandId ?? base.tableBrandId, clothColorId: source.clothColorId,
      clothSpeedId: source.clothSpeedId ?? base.clothSpeedId, ballStyleId: source.ballStyleId } : base;
  });
  const [title, setTitle] = useState(shared?.title || draft?.title || 'Untitled Shot');
  const [frames, setFrames] = useState<ShotFrame[]>(() => shared?.frames ?? draft?.frames ?? [createEmptyFrame()]);
  const [activeFrameIndex, setActiveFrameIndex] = useState(draft?.index ?? 0);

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

  const [panel, setPanel] = useState<
    'menu' | 'game' | 'rack' | 'ink' | 'share' | 'project' | 'view' | 'match-setup' | 'match-menu' | null
  >(null);
  const wheelPointer = useRef<WheelPress>();
  function openWheel(kind: 'menu' | 'ink', pointer?: WheelPress) {
    wheelPointer.current = pointer;
    setPanel(kind);
  }
  const [editId, setEditId] = useState<string | null>(null);
  // The ball the next tap on the cloth places: undefined follows the rack, null places nothing.
  const [pick, setPick] = useState<BallType | null | undefined>();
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
  const [cuePull, setCuePull] = useState<CuePull | null>(null);
  const shownCueHint = useRef(false);
  const [replaySim, setReplaySim] = useState<ShotSimulationResult | null>(null);
  const [replayTime, setReplayTime] = useState(0);
  const [isReplayPlaying, setIsReplayPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<0.25 | 0.5 | 1>(1);

  // Dedicated Game / Match Mode state (isolated from diagram editor frames!)
  const [matchSession, setMatchSession] = useState<MatchSession | null>(() => loadActiveMatch());
  const [inMatchMode, setInMatchMode] = useState(false);
  const [matchCueTip, setMatchCueTip] = useState<CueTipState>({
    tipX: 0,
    tipY: 0,
    speed: 3,
    enabled: true,
  });
  const [matchHistoryOpen, setMatchHistoryOpen] = useState(false);
  const [reviewingShotIndex, setReviewingShotIndex] = useState<number | null>(null);
  const [matchBannerKey, setMatchBannerKey] = useState(0);
  const [matchClockRemaining, setMatchClockRemaining] = useState<number | null>(null);
  const matchSessionRef = useRef(matchSession);
  matchSessionRef.current = matchSession;
  const inMatchModeRef = useRef(inMatchMode);
  inMatchModeRef.current = inMatchMode;
  const pendingMatchShotRef = useRef<{
    sim: ShotSimulationResult;
    aimTargetFelt: FeltPoint;
    cueTip: CueTipState;
  } | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('drills');
  const [spinPadOpen, setSpinPadOpen] = useState(false);
  // After a shot, tapping away tucks the replay panel into a slim pill
  const [shotPanelCollapsed, setShotPanelCollapsed] = useState(false);
  // Height of the bottom control stack, so the table can sit exactly above the Shot Lab
  const bottomStackRef = useRef<HTMLDivElement>(null);
  const [bottomStackHeight, setBottomStackHeight] = useState(0);
  const [pendingTextPoint, setPendingTextPoint] = useState<FeltPoint | null>(null);
  const [pendingTextValue, setPendingTextValue] = useState('');
  const [editingTextId, setEditingTextId] = useState<string | null>(null);

  // Camera Table Scanner + Cinematic Real->Virtual Crossfade + Before/After Drill Grade
  const [scannerOpen, setScannerOpen] = useState(() => window.location.hash.startsWith('#photo='));
  const [scannerDrillMode, setScannerDrillMode] = useState(false);
  const openScanner = useCallback(() => {
    setScannerDrillMode(false);
    setScannerOpen(true);
  }, []);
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
  const matchActive = inMatchMode && matchSession !== null;
  const reviewingShot =
    matchActive && reviewingShotIndex !== null
      ? matchSession.shots[reviewingShotIndex] ?? null
      : null;
  const matchFrameEnded = matchActive && matchSession.state.frameWinner !== null;
  const editingBall = activeFrame.balls.find(b => b.id === editId);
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

  const tableSizeForStage: TableSizeId = matchActive
    ? matchSession.config.tableSizeId
    : effectiveTableSizeId;
  const ballsForStage: PlacedBall[] = matchActive
    ? reviewingShot
      ? reviewingShot.beforeBalls
      : matchSession.state.balls
    : activeFrame.balls;
  const cueTipForStage: CueTipState = matchActive ? matchCueTip : activeFrame.cueTip;
  const toolModeForStage: ToolMode = matchActive ? 'shoot' : toolMode;
  const matchTargetBalls = useMemo(
    () => (matchActive ? getTargetBallTypes(matchSession.state, matchSession.config) : undefined),
    [matchActive, matchSession]
  );
  const matchCallPocketRequired =
    matchActive && !reviewingShot && needsPocketCall(matchSession.state, matchSession.config);

  const game = isSnooker ? 'snooker' : prefs.game && prefs.game !== 'snooker' ? prefs.game : '8-ball';
  const rack = rackBalls(game);
  const activePick = pick === null ? null : pick && rack.includes(pick) && freeBall(pick, activeFrame.balls) ? pick
    : rack.find(t => freeBall(t, activeFrame.balls)) ?? null;

  const notify = useCallback((message: string) => {
    setToastMsg(message);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 2600);
    return () => clearTimeout(t);
  }, [toastMsg]);

  useEffect(() => {
    if (!shared) savePrefs(prefs);
  }, [prefs, shared]);

  // A received link or a drill never replaces the owner's work in progress.
  useEffect(() => {
    if (shared || activeDrill || isTableInteracting || isDraggingTableBall) return;
    saveDraft({
      title, frames, index: activeFrameIndex, game, tableSizeId: effectiveTableSizeId,
      tableBrandId: prefs.tableBrandId, clothColorId: prefs.clothColorId,
      clothSpeedId: prefs.clothSpeedId, ballStyleId: prefs.ballStyleId,
    });
  }, [activeDrill, activeFrameIndex, effectiveTableSizeId, frames, game, isDraggingTableBall,
      isTableInteracting, prefs, shared, title]);

  useEffect(() => {
    saveActiveMatch(matchSession);
  }, [matchSession]);

  useEffect(() => {
    return () => {
      if (scanCollapseTimerRef.current) clearTimeout(scanCollapseTimerRef.current);
    };
  }, []);

  const clearReplay = useCallback(() => {
    pendingMatchShotRef.current = null;
    replayTimeRef.current = 0;
    setReplaySim(null);
    setReplayTime(0);
    setIsReplayPlaying(false);
  }, []);

  const aimAtMatchTarget = useCallback((session: MatchSession) => {
    const balls = session.state.balls;
    const cue = balls.find((b) => b.ballType === 'cue');
    if (!cue) return;
    const targets = getTargetBallTypes(session.state, session.config);
    const pool = targets.length > 0
      ? balls.filter((b) => targets.includes(b.ballType))
      : balls.filter((b) => b.ballType !== 'cue');
    let best: PlacedBall | null = null;
    let nearest = Infinity;
    for (const b of pool) {
      const d = Math.hypot((b.u - cue.u) * 2, b.v - cue.v);
      if (d < nearest) {
        nearest = d;
        best = b;
      }
    }
    if (best) {
      setAimTargetFelt({ u: best.u, v: best.v });
    } else {
      setAimTargetFelt({ u: cue.u > 0.65 ? 0.25 : 0.75, v: 0.5 });
    }
  }, []);

  const commitPendingMatchShot = useCallback(() => {
    const pending = pendingMatchShotRef.current;
    const current = matchSessionRef.current;
    if (!pending || !current) return;
    pendingMatchShotRef.current = null;
    const nextSession = resolveMatchShot(current, pending.sim, pending.aimTargetFelt, pending.cueTip);
    setMatchSession(nextSession);
    setMatchBannerKey((k) => k + 1);
    replayTimeRef.current = 0;
    setReplaySim(null);
    setReplayTime(0);
    setIsReplayPlaying(false);
    setPlaybackRate(1);
    setMatchCueTip({ tipX: 0, tipY: 0, speed: 3, enabled: true });
    if (nextSession.state.frameWinner === null) {
      aimAtMatchTarget(nextSession);
    }
  }, [aimAtMatchTarget]);

  // Shot Clock countdown for Game Mode (Miniclip-style turn timer)
  useEffect(() => {
    if (!matchActive || !matchSession) {
      setMatchClockRemaining(null);
      return;
    }
    const limit = matchSession.config.shotClockSec;
    if (limit <= 0 || matchSession.state.frameWinner !== null || reviewingShotIndex !== null) {
      setMatchClockRemaining(null);
      return;
    }
    if (replaySim) return; // Pause clock while balls are rolling
    setMatchClockRemaining(limit);
    const interval = window.setInterval(() => {
      setMatchClockRemaining((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          window.clearInterval(interval);
          const curr = matchSessionRef.current;
          if (curr && curr.state.frameWinner === null) {
            const next = applyShotClockFoul(curr);
            setMatchSession(next);
            setMatchBannerKey((k) => k + 1);
            aimAtMatchTarget(next);
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [
    aimAtMatchTarget,
    matchActive,
    matchSession?.config.shotClockSec,
    matchSession?.state.activePlayerIndex,
    matchSession?.state.frameWinner,
    matchSession?.state.rackNumber,
    matchSession?.state.shotsInRack,
    replaySim,
    reviewingShotIndex,
  ]);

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
        if (pendingMatchShotRef.current?.sim === replaySim) {
          commitPendingMatchShot();
          return;
        }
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
  }, [commitPendingMatchShot, effectiveTableSizeId, isReplayPlaying, notify, playbackRate, recordDrillAttempt, replaySim]);

  // Follow the finger immediately, but only recompute a full rack's paths when
  // the pull settles. The actual strike always uses the release power.
  const pullSpeed = cuePull?.speedFine;
  const [pathPower, setPathPower] = useState<number | null>(null);
  useEffect(() => {
    if (pullSpeed == null) {
      setPathPower(null);
      return;
    }
    const timer = setTimeout(() => setPathPower(pullSpeed), 80);
    return () => clearTimeout(timer);
  }, [pullSpeed]);
  const liveSimPreview = useMemo(() => {
    if (toolModeForStage !== 'shoot' || replaySim || matchFrameEnded || reviewingShot || !aimTargetFelt) return null;
    const cue = ballsForStage.find((b) => b.ballType === 'cue');
    if (!cue) return null;
    return simulateShot({
      balls: ballsForStage,
      aimTargetFelt,
      cueTip: pathPower == null ? cueTipForStage : withCuePower(cueTipForStage, pathPower),
      tableSizeId: tableSizeForStage,
      tableBrandId: prefs.tableBrandId,
      clothSpeedId: prefs.clothSpeedId,
      maxSeconds: 5.5,
      recordFrames: false,
    });
  }, [
    ballsForStage,
    cueTipForStage,
    pathPower,
    aimTargetFelt,
    tableSizeForStage,
    prefs.clothSpeedId,
    prefs.tableBrandId,
    replaySim,
    matchFrameEnded,
    reviewingShot,
    toolModeForStage,
  ]);

  // Detect whether another ball sits between the cue ball and aimTargetFelt (triggers smart "⚡ Jump Over?" prompt)
  const hasObstacleAhead = useMemo(() => {
    if (toolModeForStage !== 'shoot' || replaySim || matchFrameEnded || reviewingShot || !aimTargetFelt) return false;
    const cue = ballsForStage.find((b) => b.ballType === 'cue');
    if (!cue) return false;
    const cPx = feltToTablePx({ u: cue.u, v: cue.v });
    const tPx = feltToTablePx(aimTargetFelt);
    const dx = tPx.x - cPx.x;
    const dy = tPx.y - cPx.y;
    const aimDist = Math.hypot(dx, dy);
    const R = getBallRadiusPx(tableSizeForStage);
    if (aimDist < R * 3.5) return false;
    const ux = dx / aimDist;
    const uy = dy / aimDist;

    // Identify if the player is aiming directly at a target ball near aimTargetFelt
    let targetBallId: string | null = null;
    let targetProj = aimDist;
    let closestTargetDist = R * 2.2;
    for (const b of ballsForStage) {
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
    for (const b of ballsForStage) {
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
  }, [aimTargetFelt, ballsForStage, matchFrameEnded, replaySim, reviewingShot, tableSizeForStage, toolModeForStage]);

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
    // Taken now, not inside the updater: that can run after this change has rendered.
    const before = snapshotNow();
    setUndoStack((prev) => [...prev.slice(-(MAX_HISTORY - 1)), before]);
    setRedoStack([]);
  }, [snapshotNow]);

  // Undo and redo are one step in opposite directions: restore the newest snapshot of one stack
  // and park the present on the other. The stacks are read from a ref so that no state is set
  // from inside an updater, which React may run more than once.
  const historyRef = useRef({ undo: undoStack, redo: redoStack });
  historyRef.current = { undo: undoStack, redo: redoStack };

  const stepHistory = useCallback((back: boolean) => {
    clearReplay();
    const { undo, redo } = historyRef.current;
    const [from, onto] = back ? [undo, redo] : [redo, undo];
    const target = from[from.length - 1];
    if (!target) return;
    const taken = from.slice(0, -1);
    const parked = [...onto.slice(-(MAX_HISTORY - 1)), snapshotNow()];
    setUndoStack(back ? taken : parked);
    setRedoStack(back ? parked : taken);
    setTitle(target.title);
    setFrames(target.frames);
    setActiveFrameIndex(Math.min(target.activeFrameIndex, target.frames.length - 1));
    setActiveDrill(target.activeDrill);
    setDrillStepIndex(target.drillStepIndex);
    setDrillScanGrade(null);
    setSelectedAnnotationId(null);
  }, [clearReplay, snapshotNow]);
  const handleUndo = useCallback(() => stepHistory(true), [stepHistory]);
  const handleRedo = useCallback(() => stepHistory(false), [stepHistory]);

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
    if (!inMatchModeRef.current) pushUndo();
    setIsDraggingTableBall(true);
    setIsOverRemoveZone(false);
  }, [pushUndo]);

  const handleBallMove = useCallback(
    (ballId: string, felt: FeltPoint) => {
      if (inMatchModeRef.current) {
        setMatchSession((prev) =>
          prev
            ? {
                ...prev,
                state: {
                  ...prev.state,
                  balls: prev.state.balls.map((b) =>
                    b.id === ballId ? { ...b, u: felt.u, v: felt.v } : b
                  ),
                },
              }
            : prev
        );
        return;
      }
      updateActiveFrame((f) => ({
        ...f,
        balls: f.balls.map((b) => (b.id === ballId ? { ...b, u: felt.u, v: felt.v } : b)),
      }));
    },
    [updateActiveFrame]
  );

  const handleBallDragMoveClient = useCallback(
    (clientX: number, clientY: number) => {
      if (inMatchModeRef.current) return;
      setIsOverRemoveZone(isClientOverRemoveZone(clientX, clientY));
    },
    [isClientOverRemoveZone]
  );

  const handleBallDragEndClient = useCallback(
    (ballId: string, clientX: number, clientY: number) => {
      if (inMatchModeRef.current) {
        setIsDraggingTableBall(false);
        setIsOverRemoveZone(false);
        return;
      }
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
      setSelectedAnnotationId(null);
      if (mode !== 'move' && mode !== 'shoot') {
        lastDrawToolRef.current = mode;
      }
      // Preserve the user's chosen swatch when switching between compatible drawing tools
      if (defaultColor && !userPickedColorRef.current) {
        setDrawColor(defaultColor);
      }
      if (defaultStyle) setDrawStrokeStyle(defaultStyle);

      if (mode === 'shoot') {
        preloadPoolAudio();
        const currBalls = framesRef.current[activeIdxRef.current]?.balls ?? [];
        initSmartAim(currBalls);
        if (!shownCueHint.current && currBalls.some((b) => b.ballType === 'cue')) {
          shownCueHint.current = true;
          notify('Tap to aim · Pull the cue back and release to shoot');
        }
      }
    },
    [clearReplay, initSmartAim, notify]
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
      const applyMode = (ct: CueTipState): CueTipState => {
        if (mode === 'standard') {
          return { ...ct, shotMode: 'standard', elevationDeg: 5, enabled: true };
        }
        if (mode === 'jump') {
          return {
            ...ct,
            shotMode: 'jump',
            elevationDeg: 45,
            tipY: Math.max(-0.32, ct.tipY),
            enabled: true,
          };
        }
        return {
          ...ct,
          shotMode: 'masse',
          elevationDeg: 58,
          tipX: Math.abs(ct.tipX) < 0.2 ? 0.45 : ct.tipX,
          enabled: true,
        };
      };
      if (inMatchModeRef.current) {
        setMatchCueTip(applyMode);
        return;
      }
      updateActiveFrame((f) => ({ ...f, cueTip: applyMode(f.cueTip) }));
    },
    [updateActiveFrame]
  );

  const handleShoot = useCallback((strokeSpeed?: number) => {
    if (inMatchModeRef.current) {
      const session = matchSessionRef.current;
      if (!session || session.state.frameWinner !== null || reviewingShotIndex !== null || replaySim || !aimTargetFelt) {
        return;
      }
      if (needsPocketCall(session.state, session.config) && !session.state.calledPocketId) {
        notify('Tap a glowing pocket first to call your shot');
        return;
      }
      const cueTip = strokeSpeed == null ? matchCueTip : withCuePower(matchCueTip, strokeSpeed);
      if (strokeSpeed != null) setMatchCueTip(cueTip);
      const sim = simulateShot({
        balls: session.state.balls,
        aimTargetFelt,
        cueTip,
        tableSizeId: session.config.tableSizeId,
        tableBrandId: prefs.tableBrandId,
        clothSpeedId: prefs.clothSpeedId,
        maxSeconds: CLOTH_SPEEDS[prefs.clothSpeedId].maxSimSeconds,
        recordFrames: true,
      });
      setSpinPadOpen(false);
      setMatchHistoryOpen(false);
      const speedFine = cueTip.speedFine ?? cueTip.speed;
      const strikeIntensity = Math.min(1, speedFine / 4.5);
      if (cueTip.shotMode === 'jump') playJumpStrike(strikeIntensity);
      else playCueStrike(strikeIntensity);
      if (speedFine >= 4.4 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        navigator.vibrate?.(18);
      }
      pendingMatchShotRef.current = { sim, aimTargetFelt: { ...aimTargetFelt }, cueTip: { ...cueTip } };
      replayTimeRef.current = 0;
      setPlaybackRate(1);
      setReplaySim(sim);
      setReplayTime(0);
      setIsReplayPlaying(true);
      return;
    }

    if (!aimTargetFelt || replaySim || toolMode !== 'shoot') return;
    const cueTip = strokeSpeed == null ? activeFrame.cueTip : withCuePower(activeFrame.cueTip, strokeSpeed);
    if (strokeSpeed != null) updateActiveFrame((f) => ({ ...f, cueTip }));
    const sim = simulateShot({
      balls: activeFrame.balls,
      aimTargetFelt,
      cueTip,
      tableSizeId: effectiveTableSizeId,
      tableBrandId: prefs.tableBrandId,
      clothSpeedId: prefs.clothSpeedId,
      maxSeconds: CLOTH_SPEEDS[prefs.clothSpeedId].maxSimSeconds,
      recordFrames: true,
    });
    setSpinPadOpen(false);
    const speedFine = cueTip.speedFine ?? cueTip.speed;
    const strikeIntensity = Math.min(1, speedFine / 4.5);
    if (cueTip.shotMode === 'jump') {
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
    matchCueTip,
    notify,
    prefs.clothSpeedId,
    prefs.tableBrandId,
    replaySim,
    reviewingShotIndex,
    toolMode,
    updateActiveFrame,
  ]);

  // ---------- Game Mode Lifecycle & Shot Snapshot Handlers ----------

  const handleStartMatch = useCallback(
    (config: MatchConfig) => {
      clearReplay();
      preloadPoolAudio();
      const session = createMatchSession(config);
      setToastMsg(null);
      setMatchSession(session);
      setReviewingShotIndex(null);
      setMatchHistoryOpen(false);
      setInMatchMode(true);
      setPanel(null);
      setSpinPadOpen(false);
      setMatchBannerKey((k) => k + 1);
      setMatchCueTip({
        tipX: 0,
        tipY: 0,
        speed: config.game === 'snooker' ? 3 : 5,
        speedFine: config.game === 'snooker' ? 3 : 4.8,
        enabled: true,
      });
      aimAtMatchTarget(session);
    },
    [aimAtMatchTarget, clearReplay]
  );

  const handleResumeMatch = useCallback(() => {
    const existing = matchSessionRef.current;
    if (!existing) return;
    clearReplay();
    preloadPoolAudio();
    setToastMsg(null);
    setReviewingShotIndex(null);
    setMatchHistoryOpen(false);
    setInMatchMode(true);
    setPanel(null);
    setSpinPadOpen(false);
    setMatchCueTip({
      tipX: 0,
      tipY: 0,
      speed: existing.state.isBreakShot && existing.config.game !== 'snooker' ? 5 : 3,
      speedFine: existing.state.isBreakShot && existing.config.game !== 'snooker' ? 4.8 : 3,
      enabled: true,
    });
    aimAtMatchTarget(existing);
  }, [aimAtMatchTarget, clearReplay]);

  const handleExitMatchMode = useCallback(() => {
    if (pendingMatchShotRef.current) commitPendingMatchShot();
    clearReplay();
    setReviewingShotIndex(null);
    setMatchHistoryOpen(false);
    setSpinPadOpen(false);
    setInMatchMode(false);
    if (toolMode === 'shoot') {
      initSmartAim(framesRef.current[activeIdxRef.current]?.balls ?? []);
    }
  }, [clearReplay, commitPendingMatchShot, initSmartAim, toolMode]);

  const handleNextMatchRack = useCallback(() => {
    const curr = matchSessionRef.current;
    if (!curr) return;
    clearReplay();
    const next = startNextRack(curr);
    setMatchSession(next);
    setReviewingShotIndex(null);
    setMatchBannerKey((k) => k + 1);
    setMatchCueTip({
      tipX: 0,
      tipY: 0,
      speed: next.config.game === 'snooker' ? 3 : 5,
      speedFine: next.config.game === 'snooker' ? 3 : 4.8,
      enabled: true,
    });
    aimAtMatchTarget(next);
  }, [aimAtMatchTarget, clearReplay]);

  const handleCallPocket = useCallback(
    (pocketId: string) => {
      tapFeedback();
      setMatchSession((prev) =>
        prev
          ? { ...prev, state: { ...prev.state, calledPocketId: pocketId } }
          : prev
      );
      notify(`Called: ${pocketLabel(pocketId)}`);
    },
    [notify]
  );

  const handleReviewMatchShot = useCallback(
    (shotIndex: number) => {
      const curr = matchSessionRef.current;
      if (!curr) return;
      const shot = curr.shots[shotIndex];
      if (!shot) return;
      pendingMatchShotRef.current = null;
      const sim = simulateShot({
        balls: shot.beforeBalls,
        aimTargetFelt: shot.aimTargetFelt,
        cueTip: shot.cueTip,
        tableSizeId: curr.config.tableSizeId,
        tableBrandId: prefs.tableBrandId,
        clothSpeedId: prefs.clothSpeedId,
        maxSeconds: CLOTH_SPEEDS[prefs.clothSpeedId].maxSimSeconds,
        recordFrames: true,
      });
      setSpinPadOpen(false);
      setReviewingShotIndex(shotIndex);
      replayTimeRef.current = 0;
      setPlaybackRate(1);
      setReplaySim(sim);
      setReplayTime(0);
      setIsReplayPlaying(true);
    },
    [prefs.clothSpeedId, prefs.tableBrandId]
  );

  const handleExitMatchReview = useCallback(() => {
    clearReplay();
    setReviewingShotIndex(null);
    const curr = matchSessionRef.current;
    if (curr && curr.state.frameWinner === null) {
      aimAtMatchTarget(curr);
    }
  }, [aimAtMatchTarget, clearReplay]);

  const handleRewindMatchToShot = useCallback(
    (shotIndex: number) => {
      const curr = matchSessionRef.current;
      if (!curr) return;
      const targetShot = curr.shots[shotIndex];
      if (!targetShot) return;
      clearReplay();
      const rewound = rewindToBeforeShot(curr, shotIndex);
      setMatchSession(rewound);
      setReviewingShotIndex(null);
      setMatchHistoryOpen(false);
      setMatchBannerKey((k) => k + 1);
      setMatchCueTip({ ...targetShot.cueTip, enabled: true });
      setAimTargetFelt({ ...targetShot.aimTargetFelt });
    },
    [clearReplay]
  );

  const handleToggleMatchRecord = useCallback(() => {
    setMatchSession((prev) => {
      if (!prev) return prev;
      const nextRec = !prev.config.recordShots;
      notify(nextRec ? 'Recording every shot automatically' : 'Shot recording paused');
      return { ...prev, config: { ...prev.config, recordShots: nextRec } };
    });
  }, [notify]);

  const handleSaveMatchToLibrary = useCallback(() => {
    const curr = matchSessionRef.current;
    if (!curr || curr.shots.length === 0) return;
    const matchFrames = matchToShotFrames(curr);
    const gameLabel = games[curr.config.game];
    const matchName =
      curr.config.mode === '2p'
        ? `${gameLabel}: ${curr.state.players[0].name} vs ${curr.state.players[1].name} (${curr.shots.length} shots)`
        : `${gameLabel} Runout (${curr.shots.length} shots)`;
    const record: SavedDiagram = {
      id: `match-save-${Date.now()}`,
      name: matchName,
      game: curr.config.game,
      frames: matchFrames,
      tableSizeId: curr.config.tableSizeId,
      tableBrandId: prefs.tableBrandId,
      clothColorId: prefs.clothColorId,
      clothSpeedId: prefs.clothSpeedId,
      ballStyleId: prefs.ballStyleId,
      updatedAt: new Date().toISOString(),
    };
    setSavedDiagrams((prev) => {
      const next = [record, ...prev];
      saveSavedDiagrams(next);
      return next;
    });
    notify(`Saved ${curr.shots.length}-shot match to My Shots`);
  }, [notify, prefs.ballStyleId, prefs.clothColorId, prefs.clothSpeedId, prefs.tableBrandId]);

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
    (
      rackTitle: string,
      balls: PlacedBall[],
      forceSizeId?: TableSizeId,
      nextMode: ToolMode = 'shoot'
    ) => {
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
      preloadPoolAudio();
      setToolMode(nextMode);
      initSmartAim(sanitized, undefined, targetSize);
    },
    [clearReplay, initSmartAim, prefs.tableSizeId, pushUndo]
  );

  /**
   * Roll the dice: the balls already on the table are thrown to new random spots.
   * With an empty (or one-ball) table it deals a fresh spread of the cue ball and seven others.
   */
  const handleRandomLayout = useCallback(
    (stayInBallsMode = false) => {
      const size = effectiveTableSizeId;
      const current = activeFrame.balls.map((b) => b.ballType);
      const isScatter = current.length >= 2;
      const layout = isScatter
        ? scatterBalls(size, current).map((b, i) => ({ ...b, groupOnly: activeFrame.balls[i]?.groupOnly }))
        : generateRandomLayout(size, 8, game === '9-ball' ? 9 : game === '10-ball' ? 10 : 15);
      handleApplyRack('Random Spread', layout, size, stayInBallsMode ? 'move' : 'shoot');
      if (stayInBallsMode) {
        notify(isScatter ? 'Scattered balls · tap Random to re-roll' : 'Dealt random spread · tap Random to re-roll');
      }
    },
    [activeFrame.balls, effectiveTableSizeId, game, handleApplyRack, notify]
  );

  const handleQuickRack = useCallback(
    (preset: QuickRackPreset) => {
      setPick(undefined);
      setPrefs(p => ({ ...p, game: preset }));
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
        setPick(null);
        setFrames([{ ...createEmptyFrame('Shot 1'), balls: sanitized }]);
        setActiveFrameIndex(0);
        setSelectedAnnotationId(null);
        if (openInShootMode) {
          setToolMode('shoot');
          initSmartAim(sanitized);
          notify(`Table mapped · ${sanitized.length} balls · Pull the cue back to shoot`);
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
        game,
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
      game,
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
    (item: Omit<SavedDiagram, 'id' | 'updatedAt'>) => {
      clearReplay();
      setPick(undefined);
      setScanOverlayUrl(null);
      pushUndo();
      setActiveDrill(null);
      setTitle(item.name);
      setFrames(structuredClone(item.frames));
      setActiveFrameIndex(0);
      setPrefs((p) => ({
        ...p,
        tableSizeId: item.tableSizeId,
        game: item.game ?? '8-ball',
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

  const makeDiagram = useCallback(async () => {
    const svg = tableRef.current?.getSvgElement();
    if (!svg) throw new Error('No table');
    const pocketVariant = pocketArtVariantFor(effectiveTableSizeId);
    return renderDiagram({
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

  const handleExportPng = async () => {
    try {
      downloadFile(await diagramPng(await makeDiagram(), title));
    } catch {
      notify('Could not export image');
    }
  };

  const getShotLink = () => {
    const hash = encodeShareHash({
      title, frames: getResolvedFramesForSave(), tableSizeId: effectiveTableSizeId, game,
      tableBrandId: prefs.tableBrandId, clothColorId: prefs.clothColorId,
      clothSpeedId: prefs.clothSpeedId, ballStyleId: prefs.ballStyleId,
    });
    return window.location.origin + window.location.pathname + hash;
  };

  const handleCopyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(getShotLink());
      notify('Shot link copied');
    } catch {
      setDrawerOpen(false);
      setPanel('share');
    }
  };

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

  const openedFromShare = useRef(false);
  const openDrawer = (tab: DrawerTab) => {
    openedFromShare.current = panel === 'share';
    setPanel(null);
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  const currentDrillStep = activeDrill ? activeDrill.steps[drillStepIndex] ?? activeDrill.steps[0] : null;
  const projection = useMemo(() => ({
    balls: activeFrame.balls, size: effectiveTableSizeId,
    annotations: currentDrillStep && showDrillGuide ? [...currentDrillStep.guideAnnotations, ...activeFrame.annotations] : activeFrame.annotations,
  }), [activeFrame, currentDrillStep, effectiveTableSizeId, showDrillGuide]);
  const currentDrillProg = activeDrill
    ? drillProgress[activeDrill.id] ?? { made: 0, missed: 0, streak: 0, bestStreak: 0 }
    : { made: 0, missed: 0, streak: 0, bestStreak: 0 };

  const isDrawToolActive = toolMode !== 'move' && toolMode !== 'shoot';
  const hudAutoFaded = isTableInteracting || isRackLifting;

  // Phone held sideways: the Shot Lab moves into the bottom row so nothing covers the table.
  const shortLandscape = useMediaQuery(SHORT_LANDSCAPE_QUERY);
  const isShootLike = matchActive || toolMode === 'shoot';
  const shotInline = isShootLike && shortLandscape;
  const shotStacked = isShootLike && !shortLandscape;
  const fullscreen = useFullscreen();
  const installPrompt = useInstallPrompt();
  const appUpdate = useAppUpdateChecker();
  useBackDismiss(appUpdate.updateAvailable && !appUpdate.isUpdating, appUpdate.dismissUpdate, BACK_PRIORITY.fullViewPanel + 5);

  // Whenever a cue ball appears in Shoot mode with no aim set yet,
  // line up the cue cleanly at the nearest object ball automatically.
  useEffect(() => {
    if (matchActive) return;
    if (toolMode !== 'shoot' || aimTargetFelt) return;
    if (activeFrame.balls.some((b) => b.ballType === 'cue')) {
      initSmartAim(activeFrame.balls);
    }
  }, [activeFrame.balls, aimTargetFelt, initSmartAim, matchActive, toolMode]);

  // Android Back: step out of whatever is open instead of leaving the app.
  useBackDismiss(matchActive, handleExitMatchMode, BACK_PRIORITY.mode);
  useBackDismiss(matchActive && reviewingShotIndex !== null, handleExitMatchReview, BACK_PRIORITY.mode + 2);
  useBackDismiss(matchActive && matchHistoryOpen, () => setMatchHistoryOpen(false), BACK_PRIORITY.mode + 3);
  useBackDismiss(Boolean(activeDrill), handleExitDrill, BACK_PRIORITY.mode);
  useBackDismiss(
    !matchActive && toolMode !== 'move',
    () => {
      handleSelectTool('move');
    },
    BACK_PRIORITY.mode
  );
  useBackDismiss(hudHidden, () => setHudHidden(false), BACK_PRIORITY.mode);
  useBackDismiss(drawerOpen, () => { setDrawerOpen(false); if (drawerTab === 'saved' && openedFromShare.current) setPanel('share'); else openWheel('menu'); });
  useBackDismiss(!matchActive && replaySim !== null, clearReplay, BACK_PRIORITY.mode + 1);
  useBackDismiss(shotListOpen, () => setShotListOpen(false));
  useBackDismiss(!!selectedAnnotationId, () => setSelectedAnnotationId(null), BACK_PRIORITY.mode + 2);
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
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [replayPanelOpen, scanSliderOpen, shotListOpen, spinPadOpen]);

  useBackDismiss(scanSliderOpen, () => setScanSliderExpanded(false));
  useBackDismiss(replayPanelOpen, () => setShotPanelCollapsed(true));

  // Previous / next shot: steps of the loaded drill, otherwise frames of the play-by-play
  const stepperCount = activeDrill ? activeDrill.steps.length : frames.length;
  const stepperIndex = activeDrill ? drillStepIndex : activeFrameIndex;
  const handleSelectFrame = (i: number) => {
    setShotListOpen(false);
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
    const cue = ballsForStage.find((b) => b.ballType === 'cue');
    if (!cue) return;
    const spec = TABLE_SIZES[tableSizeForStage];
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
      if (inMatchModeRef.current) {
        setMatchCueTip((ct) => ({ ...ct, speed, speedFine, enabled: true }));
      } else {
        updateActiveFrame((f) => ({
          ...f,
          cueTip: { ...f.cueTip, speed, speedFine, enabled: true },
        }));
      }
      const sourceBalls = inMatchModeRef.current
        ? matchSessionRef.current?.state.balls ?? []
        : framesRef.current[activeIdxRef.current]?.balls ?? [];
      const cue = sourceBalls.find((b) => b.ballType === 'cue');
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
      if (inMatchModeRef.current) {
        setMatchCueTip((ct) => ({ ...ct, speed, speedFine, enabled: true }));
        return;
      }
      updateActiveFrame((f) => ({
        ...f,
        cueTip: { ...f.cueTip, speed, speedFine, enabled: true },
      }));
    },
    [updateActiveFrame]
  );

  const renderShotLab = (inline: boolean) => {
    const isMatchRolling = matchActive && replaySim !== null && reviewingShot === null;
    const matchReviewProps =
      matchActive && reviewingShot && reviewingShotIndex !== null
        ? {
            label: `#${reviewingShot.index} ${reviewingShot.shooterName} · ${reviewingShot.banner.headline}`,
            onReshoot: () => handleRewindMatchToShot(reviewingShotIndex),
            onBackToLive: handleExitMatchReview,
          }
        : undefined;
    return (
      <ShotLabBar
        inline={inline}
        pathMode={prefs.pathMode}
        onCyclePathMode={handleCyclePathMode}
        onNudgeAim={replaySim ? undefined : handleNudgeAim}
        collapsed={matchActive ? false : shotPanelCollapsed}
        onExpand={() => setShotPanelCollapsed(false)}
        cueTip={pullSpeed == null ? cueTipForStage : withCuePower(cueTipForStage, pullSpeed)}
        ballStyleId={prefs.ballStyleId}
        hasCueBall={ballsForStage.some((b) => b.ballType === 'cue') && !matchFrameEnded}
        clothSpeedId={prefs.clothSpeedId}
        hasObstacleAhead={hasObstacleAhead}
        simulation={replaySim}
        currentTime={replayTime}
        isPlaying={isReplayPlaying}
        playbackRate={playbackRate}
        onChangeSpeed={handleSpeedSliderChange}
        onCycleClothSpeed={handleCycleClothSpeed}
        onChangeShotMode={handleChangeShotMode}
        onPlaceCueBall={matchActive ? undefined : handlePlaceCueBall}
        onProjectToAr={matchActive ? undefined : () => handleLaunchAr('spot')}
        onOpenSpinPad={toggleSpinPad}
        onShoot={() => handleShoot()}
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
        matchRolling={isMatchRolling ? { onSkip: commitPendingMatchShot } : undefined}
        matchReview={matchReviewProps}
      />
    );
  };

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
        style={hudHidden ? { padding: 4 } : {
          paddingTop: 'calc(env(safe-area-inset-top) + ' + ((shortLandscape ? 44 : 56) + (activeDrill ? 42 : 0)) + 'px)',
          paddingBottom: shotStacked && bottomStackHeight > 0 ? bottomStackHeight + 4 :
            'calc(max(7px, env(safe-area-inset-bottom)) + ' + (shortLandscape ? 58 : 144) + 'px)',
        }}
        className="absolute inset-0 z-0"
      >
        <TableCanvas
          ref={tableRef}
          balls={ballsForStage}
          annotations={matchActive ? [] : activeFrame.annotations}
          guideAnnotations={matchActive ? [] : currentDrillStep?.guideAnnotations ?? []}
          showGuide={!matchActive && showDrillGuide}
          tableSizeId={tableSizeForStage}
          tableBrandId={prefs.tableBrandId}
          clothColorId={prefs.clothColorId}
          ballStyleId={prefs.ballStyleId}
          isPortrait={isPortrait}
          showDiamondGrid={prefs.showDiamondGrid}
          snapEnabled={prefs.snapEnabled}
          toolMode={toolModeForStage}
          drawColor={drawColor}
          drawStrokeStyle={drawStrokeStyle}
          drawArrowEnd={drawArrowEnd}
          curveBendFactor={CURVE_BEND_PRESETS.find((p) => p.id === curveBendPreset)?.factor}
          selectedAnnotationId={matchActive ? null : selectedAnnotationId}
          isOverRemoveZone={!matchActive && isOverRemoveZone}
          onBallTap={!matchActive && toolMode === 'move' && !hudHidden && !shotListOpen ? setEditId : undefined}
          onPlaceTap={!matchActive && toolMode === 'move' && activePick && !hudHidden && !shotListOpen &&
            !activeDrill && !scanSliderOpen && !spinPadOpen ? (pt) => {
              handleBallPlace(activePick, pt);
              tapFeedback();
              // Reds keep coming until the last one is down; any other ball hands on to the next.
              if (activePick !== 'red') setPick(undefined);
            } : undefined}
          aimTargetFelt={matchFrameEnded || reviewingShot ? null : aimTargetFelt}
          cueTip={cueTipForStage}
          liveSimPreview={liveSimPreview}
          pathMode={prefs.pathMode}
          dropGhost={matchActive ? null : rackDropGhost}
          replaySimulation={replaySim}
          replayTime={replayTime}
          scanOverlayUrl={matchActive ? null : scanOverlayUrl}
          scanOverlayOpacity={matchActive ? 0 : scanOverlayOpacity}
          scanOverlayAnimated={!matchActive && scanOverlayAnimated}
          drillScanGrade={matchActive ? null : drillScanGrade}
          callPocketRequired={matchCallPocketRequired}
          calledPocketId={matchActive ? matchSession.state.calledPocketId : null}
          onCallPocket={matchActive ? handleCallPocket : undefined}
          ballInHand={matchActive && !reviewingShot ? matchSession.state.ballInHand : 'none'}
          targetBallTypes={matchActive && !reviewingShot ? matchTargetBalls : undefined}
          matchLockBalls={matchActive}
          onAimChange={setAimTargetFelt}
          onAimPowerChange={handleReticlePowerChange}
          cuePull={cuePull}
          onCuePullChange={setCuePull}
          onCueStrike={handleShoot}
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

        {!matchActive && !hudHidden && !hasTableContent && !hudAutoFaded && toolMode === 'move' && activePick && (
          <div className="tg-start" style={{marginTop:shortLandscape ? -8 : -38}}>
            <PlusCircle size={28} strokeWidth={1.5} />
            <span>Tap the felt to place {ballName(activePick)}</span>
          </div>
        )}
      </main>

      {cuePull && <CuePullMeter speed={cuePull.speedFine} />}
      {!hudHidden && !cuePull && (
        matchActive ? (
          <MatchTopHud
            session={matchSession}
            ballStyleId={prefs.ballStyleId}
            clockRemaining={matchClockRemaining}
            faded={hudAutoFaded}
            reviewingShot={reviewingShot}
            onExit={handleExitMatchMode}
            onOpenMenu={() => setPanel('match-menu')}
          />
        ) : (
          <TopBar game={game} size={effectiveTableSizeId} onGame={() => setPanel('game')}
            onShare={() => setPanel('share')} onScan={openScanner} faded={hudAutoFaded} />
        )
      )}

      {matchActive && !hudHidden && !cuePull && (
        <MatchBannerOverlay
          session={matchSession}
          banner={matchSession.lastBanner}
          bannerKey={matchBannerKey}
          isSimulating={replaySim !== null}
          reviewingShot={reviewingShot}
          onNextRack={handleNextMatchRack}
          onNewMatch={() => setPanel('match-setup')}
          onSaveMatch={handleSaveMatchToLibrary}
          onRewindLast={() => handleRewindMatchToShot(matchSession.shots.length - 1)}
        />
      )}

      {/* Collapsible Tap-Away Drill Coaching Pill & Popover (mounted outside header stacking context!) */}
      {!matchActive && activeDrill && !hudHidden && (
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
          className={`fixed ${activeDrill ? 'top-24' : 'top-[calc(env(safe-area-inset-top)+56px)]'} right-2.5 sm:right-4 z-30 flex items-center gap-1 p-1 rounded-xl bg-zinc-950/85 border border-white/12 backdrop-blur-xl shadow-lg transition-opacity duration-150 ${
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
      {!matchActive && scanOverlayUrl && !hudHidden && (
        scanSliderExpanded ? (
          <div
            data-popover="scan"
            className="fixed top-[calc(env(safe-area-inset-top)+56px)] left-2.5 sm:left-4 z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-zinc-950/92 border border-sky-400/45 backdrop-blur-xl shadow-xl"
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
            className={`fixed top-[calc(env(safe-area-inset-top)+56px)] left-2.5 sm:left-4 z-30 flex items-center gap-1 p-1 rounded-full bg-zinc-950/88 border border-sky-400/40 backdrop-blur-xl shadow-lg transition-opacity duration-150 ${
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
      {!matchActive &&
        activeFrame.cueTip.enabled &&
        !spinPadOpen &&
        !activeDrill &&
        toolMode !== 'shoot' &&
        !scanOverlayUrl &&
        !hudHidden && (
          <button
            type="button"
            onClick={() => setSpinPadOpen(true)}
            className={`fixed top-[calc(env(safe-area-inset-top)+56px)] left-2.5 sm:left-4 z-30 flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-zinc-950/85 hover:bg-zinc-900 border border-white/15 backdrop-blur-xl shadow-lg transition-opacity duration-150 ${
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
            cueTip={cueTipForStage}
            clothSpeedId={prefs.clothSpeedId}
            onChangeClothSpeed={handleChangeClothSpeed}
            onChange={(nextCueTip: CueTipState) => {
              if (matchActive) setMatchCueTip(nextCueTip);
              else updateActiveFrame((f) => ({ ...f, cueTip: nextCueTip }));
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
          className="tg-bottom fixed bottom-0 inset-x-0 z-30 pointer-events-none flex flex-col items-center gap-1.5"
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

          {/* Contextual Pop-Over Tray 2: Physics Shot Lab Bar (in Shoot Mode & Game Mode) */}
          {shotStacked && (!matchFrameEnded || reviewingShot !== null) && (
            <div
              className={`w-full pointer-events-auto transition-opacity duration-150 ${
                isTableInteracting ? 'opacity-20 pointer-events-none' : 'opacity-100'
              }`}
            >
              {renderShotLab(false)}
            </div>
          )}

          {/* Every shot of the play-by-play, opened from the stepper's counter */}
          {!matchActive && shotListOpen && !activeDrill && !isDraggingTableBall && (
            <div data-popover="shots" className="pointer-events-auto max-w-full px-2">
              <SceneStrip
                frames={frames}
                activeIndex={activeFrameIndex}
                onSelectFrame={handleSelectFrame}
                onAddNextFrame={handleAddNextFrame}
                onDeleteFrame={handleDeleteFrame}
              />
            </div>
          )}

          {!matchActive && !activeDrill && stepperCount > 1 && !isDraggingTableBall && !selectedAnnotation && (
            <div data-popover="shots" className="pointer-events-auto">
              <ShotStepper index={stepperIndex} count={stepperCount} noun="Shot"
                onPrev={() => handleStepShot(-1)} onNext={() => handleStepShot(1)} onAdd={handleAddShotFromHere}
                onOpenList={() => setShotListOpen(v => !v)} listOpen={shotListOpen} />
            </div>
          )}

          {matchActive ? (
            <div
              className={shortLandscape ? 'tg-toolbar' : 'w-full flex justify-center'}
              style={{ opacity: hudAutoFaded ? 0.25 : 1 }}
            >
              {shotInline && (!matchFrameEnded || reviewingShot !== null) && (
                <div className="tg-inline">{renderShotLab(true)}</div>
              )}
              <MatchTimelineBar
                session={matchSession}
                ballStyleId={prefs.ballStyleId}
                historyOpen={matchHistoryOpen}
                reviewingShotIndex={reviewingShotIndex}
                isSimulating={replaySim !== null && reviewingShot === null}
                compact={shortLandscape}
                onToggleRecord={handleToggleMatchRecord}
                onToggleHistory={() => setMatchHistoryOpen((v) => !v)}
                onReviewShot={handleReviewMatchShot}
                onExitReview={handleExitMatchReview}
                onRewindToShot={handleRewindMatchToShot}
                onSaveMatch={handleSaveMatchToLibrary}
              />
            </div>
          ) : (
            <div className="tg-toolbar" style={{ opacity: hudAutoFaded ? .25 : 1 }}>
              {/* A ball lifted off the table can be dropped where the rack was to take it away */}
              {isDraggingTableBall ? <RemoveZone zoneRef={removeZoneRef} over={isOverRemoveZone} /> : !selectedAnnotation && (
                toolMode === 'move' ? <BallRack game={game} balls={activeFrame.balls} pick={activePick}
                  ballStyleId={prefs.ballStyleId} onPick={setPick} onDropFromRack={handleDropFromRack}
                  onRackLiftChange={setIsRackLifting} onRackHover={handleRackHover} onRackHoverEnd={handleRackHoverEnd}
                  onRandom={() => handleRandomLayout(true)}
                  onSetup={() => setPanel('rack')} /> :
                isDrawToolActive ? <InkPicks mode={toolMode} color={drawColor} onTool={handleSelectTool}
                  onMore={() => openWheel('ink')} /> :
                shotInline ? <div className="tg-inline">{renderShotLab(true)}</div> : null
              )}
              <Dock mode={toolMode}
                onBalls={() => {
                  if (toolMode === 'move' && !selectedAnnotation) setPick(activePick ? null : undefined);
                  else setPick(undefined);
                  handleSelectTool('move');
                }}
                onDraw={() => {
                  if (isDrawToolActive) openWheel('ink');
                  else handleSelectTool(lastDrawToolRef.current);
                }}
                onMenu={pointer => openWheel('menu', pointer)}
                onInk={pointer => openWheel('ink', pointer)}
                onShoot={() => handleSelectTool(toolMode === 'shoot' ? 'move' : 'shoot')}
                onSetup={() => handleLaunchAr('spot')}
                undo={undoStack.length ? handleUndo : undefined} redo={redoStack.length ? handleRedo : undefined} />
            </div>
          )}
        </div>
      )}

      {editingBall && <BallEditor ball={editingBall} balls={activeFrame.balls} game={game} style={prefs.ballStyleId}
        onEdit={balls => { pushUndo(); updateActiveFrame(f => ({...f, balls})); setEditId(null); }}
        onRemove={() => { handleBallRemove(editingBall.id); setEditId(null); }} onClose={() => setEditId(null)} />}

      {panel === 'game' && <Sheet title="Choose a game" onClose={() => setPanel(null)}>
        <div className="grid gap-1.5">
          <Action
            icon={<Trophy />}
            onClick={() => setPanel('match-setup')}
          >
            {matchSession ? 'Play / Resume Match' : 'Play a Match'}
            <small>Scoreboard, rules, Call Pocket &amp; auto shot snapshots</small>
          </Action>
          {(Object.keys(games) as Game[]).map(id => <Action key={id} icon={<GameBall game={id} />} active={game === id}
            onClick={() => {
              const targetSize = id === 'snooker' ? '12ft-snooker' : isSnooker ? '8ft' : effectiveTableSizeId;
              if (targetSize !== effectiveTableSizeId) handleChangeTableSize(targetSize);
              setPrefs(p => ({ ...p, game: id }));
              setPick(undefined);
              handleSelectTool('move');
              setPanel(null);
            }}>{games[id]}{id === 'custom' && <small>All 15 balls, no set rack</small>}</Action>)}
        </div>
        <p>Table size</p>
        <div className="tg-switch">{(Object.keys(TABLE_SIZES) as TableSizeId[]).map(size =>
          <button key={size} aria-pressed={size === effectiveTableSizeId} onClick={() => {
            handleChangeTableSize(size);
            setPick(undefined);
          }}>{TABLE_SIZES[size].shortLabel}</button>)}</div>
      </Sheet>}

      {panel === 'rack' && <Sheet title="Rack and reset" onClose={() => setPanel(null)}>
        <div className="grid gap-1.5">
          {game !== 'custom' && <Action icon={<Triangle />} onClick={() => { setPanel(null); handleQuickRack(game); }}>
            Rack {games[game]}<small>{RACK_NOTES[game]}</small>
          </Action>}
          <Action icon={<Dices />} onClick={() => { setPanel(null); handleRandomLayout(); }}>
            {activeFrame.balls.length >= 2 ? 'Scatter these balls' : 'Random spread'}
            <small>{activeFrame.balls.length >= 2 ? 'Throws the balls on the table to new spots' : 'Deals the cue ball and seven others'}</small>
          </Action>
          <Action icon={<Trash2 />} disabled={!hasTableContent && !scanOverlayUrl} onClick={() => {
            setPanel(null); handleClearAll(); setPick(undefined);
          }}>Clear table</Action>
        </div>
      </Sheet>}

      {panel === 'ink' && <InkSettings pointer={wheelPointer.current} onClose={() => setPanel(null)}
          mode={toolMode} color={drawColor} onColor={handleChangeDrawColor}
          stroke={drawStrokeStyle} onStroke={setDrawStrokeStyle} arrow={drawArrowEnd}
          toggleArrow={() => setDrawArrowEnd(v => !v)} curve={curveBendPreset} onCurve={handleChangeCurveBendPreset}
          snap={prefs.snapEnabled} toggleSnap={() => setPrefs(p => ({ ...p, snapEnabled: !p.snapEnabled }))}
          onClear={activeFrame.annotations.length ? () => { handleClearAnnotations(); setPanel(null); } : undefined}
          onTool={(...args) => { handleSelectTool(...args); setPanel(null); }} />}

      <RemoteControl layout={projection} />
      {panel === 'project' && <ProjectionView onClose={() => setPanel(null)} onBack={() => openWheel('menu')} layout={projection} />}

      {panel === 'share' && <ShareShot title={title} link={getShotLink()} annotations={activeFrame.annotations}
        makeDiagram={makeDiagram} onClose={() => setPanel(null)} onSave={() => openDrawer('saved')} />}

      {panel === 'match-setup' && (
        <MatchSetupSheet
          initialGame={toMatchGame(game)}
          initialTableSize={effectiveTableSizeId}
          hasActiveMatch={matchSession !== null}
          onStart={handleStartMatch}
          onResume={handleResumeMatch}
          onClose={() => setPanel(null)}
        />
      )}

      {panel === 'match-menu' && matchSession && (
        <MatchMenuSheet
          session={matchSession}
          onNewRack={handleNextMatchRack}
          onNewMatch={() => setPanel('match-setup')}
          onSaveMatch={handleSaveMatchToLibrary}
          onToggleRecord={handleToggleMatchRecord}
          onExit={handleExitMatchMode}
          onClose={() => setPanel(null)}
        />
      )}

      {panel === 'menu' && <ThumbWheel title="Tangent" pointer={wheelPointer.current}
        onClose={() => setPanel(null)} items={[
          { label:'Play game', icon:<Trophy />, color:'#34d399', select:() => setPanel('match-setup') },
          { label:'My shots', icon:<Library />, color:'#fcb949', select:() => openDrawer('saved') },
          { label:'Drills', icon:<Target />, color:'#63bcff', select:() => openDrawer('drills') },
          { label:'Live drill', icon:<Camera />, color:'#60deb4', select:() => { setPanel(null); handleLaunchAr('drill'); } },
          { label:'Project', icon:<Projector />, color:'#be9aff', select:() => setPanel('project') },
          { label:'Table style', icon:<Palette />, color:'#ff8095', select:() => openDrawer('table') },
          { label:'Add shot', icon:<Layers />, color:'#ff9955', select:() => { setPanel(null); handleAddShotFromHere(); } },
          { label:'Grid', icon:<Grid3X3 />, color:'#96e6cf', active:prefs.showDiamondGrid,
            select:() => { setPanel(null); setPrefs(p => ({...p, showDiamondGrid: !p.showDiamondGrid})); } },
          { label:'Rotate', icon:<RotateCw />, color:'#9dc5ff', select:() => { setPanel(null); setIsPortrait(v => !v); } },
          { label:'More', icon:<Settings2 />, color:'#f3e6ce', select:() => setPanel('view') },
        ]} />}
      {panel === 'view' && <Sheet title="Table controls" onClose={() => setPanel(null)} onBack={() => openWheel('menu')}>
        <ImportShotLink onLoad={shot => {
          handleLoadDiagram({ ...shot, name:shot.title });
          setPanel(null);
        }} />
        <div className="grid gap-1.5">
          <Action icon={<EyeOff />} onClick={() => { setPanel(null); setHudHidden(true); }}>Hide tools</Action>
          {fullscreen.available && <Action icon={fullscreen.active ? <Minimize /> : <Maximize />}
            onClick={() => { setPanel(null); fullscreen.toggle(); }}>{fullscreen.active ? 'Exit full screen' : 'Full screen'}</Action>}
          {installPrompt.canInstall && <Action icon={<Download />} onClick={() => { setPanel(null); installPrompt.install(); }}>Install app</Action>}
          <Action icon={<Trash2 />} disabled={!hasTableContent && !scanOverlayUrl} onClick={() => {
            setPanel(null); handleClearAll(); setPick(undefined); handleSelectTool('move');
          }}>Clear table</Action>
        </div>
      </Sheet>}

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
        onApplyRack={handleQuickRack}
        onRandomLayout={() => handleRandomLayout(false)}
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
        game={game}
        tableSizeId={effectiveTableSizeId}
        ballStyleId={prefs.ballStyleId}
        activeDrillName={activeDrill?.name ?? null}
        activeDrillStep={currentDrillStep}
        isDrillAfterShotMode={scannerDrillMode}
        onClose={() => setScannerOpen(false)}
        onLiveCamera={() => { setScannerOpen(false); handleLaunchAr('capture'); }}
        onImport={handleScannerImport}
      />

      {/* Unified Full-Screen Live 3D AR Experience (WebXR 6-DoF + Camera Vision + Simulator) */}
      <ArSpotterModal
        ref={arSpotterRef}
        game={game}
        ballStyleId={prefs.ballStyleId}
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
        onBack={intent => { if (intent === 'capture') openScanner(); }}
        onSelectDrillFromAr={handleSelectDrill}
        onSyncVirtualBalls={(nextBalls) => {
          pushUndo();
          const sanitized = sanitizeAllBalls(nextBalls, effectiveTableSizeId);
          updateActiveFrame((f) => ({ ...f, balls: sanitized }));
        }}
        onOpenPhotoScanner={openScanner}
      />

      {appUpdate.updateAvailable && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="New version available"
          data-testid="app-update-modal"
          onClick={e => { if (e.target === e.currentTarget && !appUpdate.isUpdating) appUpdate.dismissUpdate(); }}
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

      {toastMsg && !cuePull && (
        <div
          role="status"
          data-testid="toast"
          className={`fixed ${matchActive ? 'top-[calc(env(safe-area-inset-top)+62px)]' : 'top-[max(0.75rem,env(safe-area-inset-top))]'} md:top-auto md:bottom-24 left-1/2 -translate-x-1/2 z-[90] max-w-[86vw] px-4 py-2 rounded-full bg-zinc-900/95 border border-emerald-400/40 text-xs font-medium text-emerald-100 text-center shadow-2xl backdrop-blur-md pointer-events-none`}
        >
          {toastMsg}
        </div>
      )}
    </div>
  );
}
