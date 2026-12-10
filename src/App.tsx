import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Camera,
  ChevronDown,
  Disc,
  Download,
  Eye,
  EyeOff,
  Grid3X3,
  Maximize,
  Minimize,
  MousePointer2,
  Palette,
  Pencil,
  Redo2,
  RotateCw,
  ScanEye,
  Target,
  Trash2,
  Undo2,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  Annotation,
  BallStyleId,
  BallType,
  ClothColorId,
  CueSpeed,
  CueTipState,
  Drill,
  DrillProgress,
  FeltPoint,
  PlacedBall,
  SavedDiagram,
  ShotFrame,
  ShotSimulationResult,
  StrokeStyle,
  TableBrandId,
  TableSizeId,
  ToolMode,
} from '@/types/tangent';
import {
  generateRandomLayout,
  scatterBalls,
  resolveBallPlaceFelt,
  sanitizeAllBalls,
} from '@/lib/ball-placement';
import { simulateShot } from '@/lib/billiards-physics';
import { playCueStrike, playSimSoundEvent } from '@/lib/pool-audio';
import { gradeDrillOutcome, type DrillScanGrade } from '@/lib/table-scanner';
import { TABLE_SIZES } from '@/lib/table-spec';
import {
  decodeShareHash,
  encodeShareHash,
  loadDrillProgress,
  loadPrefs,
  loadSavedDiagrams,
  saveDrillProgress,
  savePrefs,
  saveSavedDiagrams,
  type UserPrefs,
} from '@/lib/storage';
import { exportDiagramToPng } from '@/lib/export-png';
import { describeCueTip } from '@/lib/geometry';
import { BACK_PRIORITY, useBackDismiss } from '@/lib/back-stack';
import {
  SHORT_LANDSCAPE_QUERY,
  useFitLevel,
  useFullscreen,
  useInstallPrompt,
  useMediaQuery,
} from '@/lib/app-shell';
import TableCanvas, {
  TABLE_ASSET_SRCS,
  type TableCanvasHandle,
} from '@/components/TableCanvas';
import BallRack from '@/components/BallRack';
import DrawToolbar, {
  CURVE_BEND_PRESETS,
  type CurveBendPreset,
} from '@/components/DrawToolbar';
import CueSpinPad from '@/components/CueSpinPad';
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
  frames: ShotFrame[];
  activeFrameIndex: number;
}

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

  // Sleek mobile-first collapsible HUD + Magic Radial Wheel + Auto-Fade state
  const [radialWheelOpen, setRadialWheelOpen] = useState(false);
  const [rackOpen, setRackOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : false
  );
  const [drawTrayOpen, setDrawTrayOpen] = useState(false);
  const [hudHidden, setHudHidden] = useState(false);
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
  const [pendingTextPoint, setPendingTextPoint] = useState<FeltPoint | null>(null);
  const [pendingTextValue, setPendingTextValue] = useState('');

  // Camera Table Scanner + Cinematic Real->Virtual Crossfade + Before/After Drill Grade
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerDrillMode, setScannerDrillMode] = useState(false);
  const [scanOverlayUrl, setScanOverlayUrl] = useState<string | null>(null);
  const [scanOverlayOpacity, setScanOverlayOpacity] = useState(0);
  const [scanOverlayAnimated, setScanOverlayAnimated] = useState(false);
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

  const activeFrame = frames[activeFrameIndex] ?? frames[0];
  const isSnooker = TABLE_SIZES[prefs.tableSizeId].isSnooker;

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
        ballStyleId: shared.ballStyleId || p.ballStyleId,
      }));
      notify(`Loaded shared diagram: "${shared.title || 'Shared Shot'}"`);
    }
  }, [notify]);

  const clearReplay = useCallback(() => {
    setReplaySim(null);
    setReplayTime(0);
    setIsReplayPlaying(false);
  }, []);

  // Replay animation loop (supports 0.25x, 0.5x, 1x playback cleanly via requestAnimationFrame + Web Audio SFX)
  useEffect(() => {
    if (!isReplayPlaying || !replaySim) return;
    let rafId = 0;
    let lastTs = performance.now();
    const sfx = replaySim.soundEvents ?? [];

    const tick = (now: number) => {
      const dtSec = Math.min(0.05, (now - lastTs) / 1000) * playbackRate;
      lastTs = now;
      setReplayTime((prev) => {
        const next = prev + dtSec;
        // Fire any physical ball-click, cushion-thud, or pocket-drop sound events in (prev, next]
        for (let i = 0; i < sfx.length; i++) {
          const ev = sfx[i];
          if (ev.t > prev && ev.t <= next && ev.kind !== 'cue') {
            playSimSoundEvent(ev);
          }
        }
        if (next >= replaySim.duration) {
          setIsReplayPlaying(false);
          return replaySim.duration;
        }
        return next;
      });
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isReplayPlaying, playbackRate, replaySim]);

  // Live physics trajectory preview while aiming in Shoot mode!
  const liveSimPreview = useMemo(() => {
    if (toolMode !== 'shoot' || replaySim || !aimTargetFelt) return null;
    const cue = activeFrame.balls.find((b) => b.ballType === 'cue');
    if (!cue) return null;
    return simulateShot({
      balls: activeFrame.balls,
      aimTargetFelt,
      cueTip: activeFrame.cueTip,
      tableSizeId: prefs.tableSizeId,
      tableBrandId: prefs.tableBrandId,
      maxSeconds: 5.5,
      recordFrames: false,
    });
  }, [
    activeFrame.balls,
    activeFrame.cueTip,
    aimTargetFelt,
    prefs.tableBrandId,
    prefs.tableSizeId,
    replaySim,
    toolMode,
  ]);

  // Pick a smart default aim point whenever entering Shoot mode
  const initSmartAim = useCallback((balls: readonly PlacedBall[]) => {
    const cue = balls.find((b) => b.ballType === 'cue');
    if (!cue) return;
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
      setAimTargetFelt({ u: Math.min(0.85, cue.u + 0.3), v: cue.v });
    }
  }, []);

  const snapshotNow = useCallback((): WorkspaceSnapshot => {
    return {
      frames: structuredClone(framesRef.current),
      activeFrameIndex: activeIdxRef.current,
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
      setFrames(last.frames);
      setActiveFrameIndex(Math.min(last.activeFrameIndex, last.frames.length - 1));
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
      setFrames(next.frames);
      setActiveFrameIndex(Math.min(next.activeFrameIndex, next.frames.length - 1));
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
        const resolved = resolveBallPlaceFelt(targetFelt, f.balls, prefs.tableSizeId, existing?.id);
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
    [clearReplay, prefs.tableSizeId, pushUndo, updateActiveFrame]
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

  const handleSelectTool = useCallback(
    (mode: ToolMode, defaultColor?: string, defaultStyle?: StrokeStyle) => {
      clearReplay();
      setToolMode(mode);
      if (defaultColor) setDrawColor(defaultColor);
      if (defaultStyle) setDrawStrokeStyle(defaultStyle);
      if (mode !== 'move') setSelectedAnnotationId(null);

      if (mode === 'shoot') {
        const currBalls = framesRef.current[activeIdxRef.current]?.balls ?? [];
        const hasCue = currBalls.some((b) => b.ballType === 'cue');
        if (!hasCue) {
          // Auto-place cue ball on head spot so Shoot mode is instantly usable
          const placed = resolveBallPlaceFelt({ u: 0.25, v: 0.5 }, currBalls, prefs.tableSizeId);
          if (placed) {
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
    [clearReplay, initSmartAim, prefs.tableSizeId, updateActiveFrame]
  );

  const handleShoot = useCallback(() => {
    if (!aimTargetFelt) return;
    const sim = simulateShot({
      balls: activeFrame.balls,
      aimTargetFelt,
      cueTip: activeFrame.cueTip,
      tableSizeId: prefs.tableSizeId,
      tableBrandId: prefs.tableBrandId,
      maxSeconds: 10,
      recordFrames: true,
    });
    setSpinPadOpen(false);
    playCueStrike(Math.min(1, activeFrame.cueTip.speed / 4.5));
    setReplaySim(sim);
    setReplayTime(0);
    setIsReplayPlaying(true);
  }, [activeFrame.balls, activeFrame.cueTip, aimTargetFelt, prefs.tableBrandId, prefs.tableSizeId]);

  const handleKeepSimResult = useCallback(() => {
    if (!replaySim) return;
    pushUndo();
    const settled = sanitizeAllBalls(replaySim.finalBalls, prefs.tableSizeId);
    updateActiveFrame((f) => ({ ...f, balls: settled }));
    clearReplay();
    initSmartAim(settled);
    notify('Applied final ball positions');
  }, [clearReplay, initSmartAim, notify, prefs.tableSizeId, pushUndo, replaySim, updateActiveFrame]);

  const handleSaveSimAsNextFrame = useCallback(() => {
    if (!replaySim) return;
    pushUndo();
    const settled = sanitizeAllBalls(replaySim.finalBalls, prefs.tableSizeId);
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
    notify('Saved settled layout as next shot frame');
  }, [clearReplay, initSmartAim, notify, prefs.tableSizeId, pushUndo, replaySim]);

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
    if (pendingTextPoint && txt) {
      handleAddAnnotation({
        id: `text-${Date.now()}`,
        type: 'text',
        position: pendingTextPoint,
        text: txt,
        color: drawColor,
      });
    }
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
    if (activeFrame.balls.length === 0 && activeFrame.annotations.length === 0) return;
    clearReplay();
    pushUndo();
    setActiveDrill(null);
    setTitle('Untitled Shot');
    updateActiveFrame((f) => ({
      ...f,
      balls: [],
      annotations: [],
      cueTip: { tipX: 0, tipY: 0, speed: 3, enabled: false },
    }));
    setSelectedAnnotationId(null);
  }, [activeFrame.annotations.length, activeFrame.balls.length, clearReplay, pushUndo, updateActiveFrame]);

  const handleApplyRack = useCallback(
    (rackTitle: string, balls: PlacedBall[], forceSizeId?: TableSizeId) => {
      clearReplay();
      pushUndo();
      const targetSize = forceSizeId ?? prefs.tableSizeId;
      if (forceSizeId) {
        setPrefs((p) => ({ ...p, tableSizeId: forceSizeId }));
      }
      setActiveDrill(null);
      setTitle(rackTitle);
      const sanitized = sanitizeAllBalls(balls, targetSize);
      setFrames([{ ...createEmptyFrame('Shot 1'), balls: sanitized }]);
      setActiveFrameIndex(0);
      setSelectedAnnotationId(null);
      if (toolMode === 'shoot') initSmartAim(sanitized);
    },
    [clearReplay, initSmartAim, prefs.tableSizeId, pushUndo, toolMode]
  );

  /**
   * Roll the dice: the balls already on the table are thrown to new random spots.
   * With an empty (or one-ball) table it deals a fresh spread of the cue ball and seven others.
   */
  const handleRandomLayout = useCallback(() => {
    const size = prefs.tableSizeId;
    const current = activeFrame.balls.map((b) => b.ballType);
    const layout =
      current.length >= 2 ? scatterBalls(size, current) : generateRandomLayout(size, 8);
    handleApplyRack('Random Spread', layout, size);
  }, [activeFrame.balls, handleApplyRack, prefs.tableSizeId]);

  const loadDrillStep = useCallback(
    (drill: Drill, stepIdx: number) => {
      clearReplay();
      const step = drill.steps[stepIdx] ?? drill.steps[0];
      const sizeForDrill = prefs.tableSizeId === '12ft-snooker' ? '8ft' : prefs.tableSizeId;
      if (prefs.tableSizeId === '12ft-snooker') {
        setPrefs((p) => ({ ...p, tableSizeId: '8ft' }));
      }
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
      initSmartAim(sanitized);
    },
    [clearReplay, initSmartAim, prefs.tableSizeId]
  );

  const handleSelectDrill = useCallback(
    (drill: Drill) => {
      pushUndo();
      setDrillScanGrade(null);
      setScanOverlayUrl(null);
      loadDrillStep(drill, 0);
    },
    [loadDrillStep, pushUndo]
  );

  const handleExitDrill = useCallback(() => {
    clearReplay();
    pushUndo();
    setActiveDrill(null);
    setDrillScanGrade(null);
    setScanOverlayUrl(null);
    setTitle('Untitled Shot');
    setFrames([createEmptyFrame('Shot 1')]);
    setActiveFrameIndex(0);
  }, [clearReplay, pushUndo]);

  const recordDrillAttempt = useCallback(
    (made: boolean) => {
      if (!activeDrill) return;
      setDrillProgress((prev) => {
        const curr = prev[activeDrill.id] ?? { made: 0, missed: 0, streak: 0, bestStreak: 0 };
        const streak = made ? curr.streak + 1 : 0;
        const next: DrillProgress = {
          made: curr.made + (made ? 1 : 0),
          missed: curr.missed + (made ? 0 : 1),
          streak,
          bestStreak: Math.max(curr.bestStreak, streak),
        };
        const updated = { ...prev, [activeDrill.id]: next };
        saveDrillProgress(updated);
        return updated;
      });
    },
    [activeDrill]
  );

  // Import scanned real table photo: populate balls + sync cloth color + run smooth Real -> Virtual crossfade!
  const handleScannerImport = useCallback(
    ({ balls, warpedPhotoUrl, isDrillAfterShot, detectedClothColor }: ScanImportPayload) => {
      clearReplay();
      pushUndo();
      const sanitized = sanitizeAllBalls(balls, prefs.tableSizeId);

      // Sync virtual cloth & cushion bumper color to match the real photo seamlessly!
      if (detectedClothColor) {
        setPrefs((p) => ({ ...p, clothColorId: detectedClothColor }));
      }

      // Start with the real flattened table photo at 100%, then smoothly dissolve to virtual cloth!
      setScanOverlayUrl(warpedPhotoUrl);
      setScanOverlayAnimated(false);
      setScanOverlayOpacity(1);
      requestAnimationFrame(() => {
        setTimeout(() => {
          setScanOverlayAnimated(true);
          setScanOverlayOpacity(0);
        }, 180);
      });

      if (isDrillAfterShot && activeDrill) {
        const step = activeDrill.steps[drillStepIndex] ?? activeDrill.steps[0];
        const grade = gradeDrillOutcome(sanitized, step, prefs.tableSizeId);
        setDrillScanGrade(grade);
        recordDrillAttempt(grade.passed);
        updateActiveFrame((f) => ({ ...f, balls: sanitized }));
        notify(`${grade.title}${grade.distanceInches !== null ? ` (${grade.distanceInches}")` : ''}`);
      } else {
        setActiveDrill(null);
        setDrillScanGrade(null);
        setTitle('Scanned Table');
        setFrames([{ ...createEmptyFrame('Shot 1'), balls: sanitized }]);
        setActiveFrameIndex(0);
        setSelectedAnnotationId(null);
        setToolMode('move');
        notify(`Imported ${sanitized.length} balls from table photo`);
      }
    },
    [
      activeDrill,
      clearReplay,
      drillStepIndex,
      notify,
      prefs.tableSizeId,
      pushUndo,
      recordDrillAttempt,
      updateActiveFrame,
    ]
  );

  // Import live 3D AR snapshot (replace table, append next shot frame, or grade active drill!)
  const handleArSnapshotImport = useCallback(
    ({ balls: rawBalls, warpedPhotoUrl, detectedClothColor, mode, drill }: ArSnapshotImport) => {
      if (mode === 'append-frame') {
        clearReplay();
        pushUndo();
        const sanitized = sanitizeAllBalls(rawBalls, prefs.tableSizeId);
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
        // Map & Shoot: mirror the real table, then drop straight into the physics Shot Lab
        let simBalls = sanitizeAllBalls(rawBalls, prefs.tableSizeId);
        if (!simBalls.some((b) => b.ballType === 'cue')) {
          const placed = resolveBallPlaceFelt({ u: 0.25, v: 0.5 }, simBalls, prefs.tableSizeId);
          if (placed) {
            simBalls = [
              ...simBalls,
              { id: `cue-${Date.now()}`, ballType: 'cue', u: placed.u, v: placed.v },
            ];
          }
        }
        handleScannerImport({
          balls: simBalls,
          warpedPhotoUrl,
          detectedClothColor,
          isDrillAfterShot: false,
        });
        setToolMode('shoot');
        setDrawTrayOpen(false);
        initSmartAim(simBalls);
        notify(`Table mapped: ${simBalls.length} balls. Aim, then SHOOT`);
        return;
      }

      if (mode === 'grade-drill' && drill) {
        if (!activeDrill || activeDrill.id !== drill.id) {
          setActiveDrill(drill);
          setDrillStepIndex(0);
        }
        handleScannerImport({
          balls: rawBalls,
          warpedPhotoUrl,
          detectedClothColor,
          isDrillAfterShot: true,
        });
        return;
      }

      handleScannerImport({
        balls: rawBalls,
        warpedPhotoUrl,
        detectedClothColor,
        isDrillAfterShot: false,
      });
    },
    [activeDrill, clearReplay, handleScannerImport, initSmartAim, notify, prefs.tableSizeId, pushUndo]
  );

  const handleLaunchAr = useCallback((intent: ArEntryIntent) => {
    arSpotterRef.current?.launch(intent);
  }, []);

  const handleSaveDiagram = useCallback(
    (name: string) => {
      const item: SavedDiagram = {
        id: `saved-${Date.now()}`,
        name,
        frames: structuredClone(framesRef.current),
        tableSizeId: prefs.tableSizeId,
        tableBrandId: prefs.tableBrandId,
        clothColorId: prefs.clothColorId,
        ballStyleId: prefs.ballStyleId,
        updatedAt: new Date().toISOString(),
      };
      const next = [item, ...savedDiagrams];
      saveSavedDiagrams(next);
      setSavedDiagrams(next);
      setTitle(name);
      notify(`Saved "${name}"`);
    },
    [notify, prefs.ballStyleId, prefs.clothColorId, prefs.tableBrandId, prefs.tableSizeId, savedDiagrams]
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
    try {
      await exportDiagramToPng({
        svgElement: svg,
        clothSrc: TABLE_ASSET_SRCS.cloth,
        railsSrc: TABLE_ASSET_SRCS.rails,
        clothColorId: prefs.clothColorId,
        tableBrandId: prefs.tableBrandId,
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
        frames: framesRef.current,
        tableSizeId: prefs.tableSizeId,
        tableBrandId: prefs.tableBrandId,
        clothColorId: prefs.clothColorId,
        ballStyleId: prefs.ballStyleId,
      });
      const url = `${window.location.origin}${window.location.pathname}${hash}`;
      window.history.replaceState(window.history.state, '', hash);
      await navigator.clipboard.writeText(url);
      notify('Shareable shot link copied!');
    } catch {
      notify('URL updated — copy from address bar');
    }
  }, [notify, prefs.ballStyleId, prefs.clothColorId, prefs.tableBrandId, prefs.tableSizeId, title]);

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

  const handleChangeBallStyle = useCallback((ballStyleId: BallStyleId) => {
    setPrefs((p) => ({ ...p, ballStyleId }));
  }, []);

  const openDrawer = (tab: DrawerTab) => {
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

  // Phone held sideways: the Shot Lab moves into the bottom row so nothing covers the table.
  const shortLandscape = useMediaQuery(SHORT_LANDSCAPE_QUERY);
  const shotInline = toolMode === 'shoot' && shortLandscape;
  const shotStacked = toolMode === 'shoot' && !shortLandscape;
  const fullscreen = useFullscreen();
  const installPrompt = useInstallPrompt();

  // Bottom dock: drop labels one at a time rather than let the wheel button slide off the screen
  const dockRowRef = useRef<HTMLDivElement>(null);
  const dockSqueeze = useFitLevel(
    dockRowRef,
    2,
    `${toolMode}|${isDrawToolActive || drawTrayOpen}|${shotInline}|${hudHidden}|${String(activeFrame.balls.length).length}`
  );

  // Android Back: step out of whatever is open instead of leaving the app.
  useBackDismiss(Boolean(activeDrill), handleExitDrill, BACK_PRIORITY.mode);
  useBackDismiss(
    toolMode !== 'move',
    () => {
      handleSelectTool('move');
      setDrawTrayOpen(false);
    },
    BACK_PRIORITY.mode
  );
  useBackDismiss(hudHidden, () => setHudHidden(false), BACK_PRIORITY.mode);
  useBackDismiss(drawerOpen, () => setDrawerOpen(false));
  useBackDismiss(radialWheelOpen, () => setRadialWheelOpen(false));
  useBackDismiss(spinPadOpen, () => setSpinPadOpen(false));
  useBackDismiss(pendingTextPoint !== null, () => setPendingTextPoint(null));

  const renderShotLab = (inline: boolean) => (
    <ShotLabBar
      inline={inline}
      cueTip={activeFrame.cueTip}
      ballStyleId={prefs.ballStyleId}
      hasCueBall={activeFrame.balls.some((b) => b.ballType === 'cue')}
      simulation={replaySim}
      currentTime={replayTime}
      isPlaying={isReplayPlaying}
      playbackRate={playbackRate}
      onChangeSpeed={(speed: CueSpeed, speedFine: number) =>
        updateActiveFrame((f) => ({
          ...f,
          cueTip: { ...f.cueTip, speed, speedFine, enabled: true },
        }))
      }
      onOpenSpinPad={() => setSpinPadOpen((v) => !v)}
      onShoot={handleShoot}
      onTogglePlay={() => {
        if (!replaySim) return;
        if (replayTime >= replaySim.duration - 0.01) setReplayTime(0);
        setIsReplayPlaying((v) => !v);
      }}
      onScrub={(t) => {
        setIsReplayPlaying(false);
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
          'radial-gradient(ellipse at 50% 48%, rgba(16, 62, 36, 0.28) 0%, #090b0f 72%)',
      }}
    >
      {/* FULL-BLEED EDGE-TO-EDGE POOL TABLE STAGE (100% viewport!) */}
      <main
        className={`absolute inset-0 z-0 transition-[padding] duration-200 ${
          hudHidden
            ? 'p-1'
            : `${activeDrill ? 'pt-[96px] sm:pt-[108px]' : 'pt-[48px] md:pt-[52px]'} ${
                shotStacked
                  ? 'pb-[158px] md:pb-[170px]'
                  : activeDrill
                    ? 'pb-[64px] md:pb-[70px]'
                    : 'pb-[62px] md:pb-[74px]'
              }`
        }`}
      >
        <TableCanvas
          ref={tableRef}
          balls={activeFrame.balls}
          annotations={activeFrame.annotations}
          guideAnnotations={currentDrillStep?.guideAnnotations ?? []}
          showGuide={showDrillGuide}
          tableSizeId={prefs.tableSizeId}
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
          aimTargetFelt={aimTargetFelt}
          cueTip={activeFrame.cueTip}
          liveSimPreview={liveSimPreview}
          replaySimulation={replaySim}
          replayTime={replayTime}
          scanOverlayUrl={scanOverlayUrl}
          scanOverlayOpacity={scanOverlayOpacity}
          scanOverlayAnimated={scanOverlayAnimated}
          drillScanGrade={drillScanGrade}
          onAimChange={setAimTargetFelt}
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
            setPendingTextPoint(felt);
            setPendingTextValue('');
          }}
          onZoomChange={setZoomLevel}
          onInteractingChange={setIsTableInteracting}
        />

        {/* Subtle Empty-Table Hint */}
        {activeFrame.balls.length === 0 &&
          activeFrame.annotations.length === 0 &&
          !activeDrill &&
          toolMode !== 'shoot' &&
          !hudHidden && (
            <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 w-max max-w-[82%] flex flex-col items-center gap-2.5">
            <div className="px-4 py-2 rounded-full bg-zinc-950/72 border border-white/10 backdrop-blur-md text-center shadow-xl">
              <span className="text-xs sm:text-sm font-medium text-zinc-200">
                Tap <strong className="text-emerald-300">Balls</strong> to rack — or open the{' '}
                <strong className="text-emerald-300">✦ Wheel</strong> for AR, Scan &amp; Drills
              </span>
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
          className={`fixed top-0 inset-x-0 z-30 px-2.5 sm:px-4 pt-[max(0.4rem,env(safe-area-inset-top))] pointer-events-none transition-opacity duration-150 ${
            hudAutoFaded ? 'opacity-15' : 'opacity-100'
          }`}
        >
          <div className="mx-auto max-w-6xl flex items-center justify-between gap-2">
            {/* Brand + Active Title Pill (never clipped on narrow phones!) */}
            <button
              type="button"
              data-testid="brand-library-button"
              onClick={() => openDrawer('drills')}
              className="pointer-events-auto flex-shrink-0 flex items-center gap-1.5 sm:gap-2 h-9 px-3 rounded-2xl bg-zinc-950/78 hover:bg-zinc-900/90 border border-white/12 backdrop-blur-xl text-left transition-colors shadow-xl"
            >
              <span className="text-xs font-extrabold tracking-wider text-emerald-400">
                TANGENT
              </span>
              <span className="hidden sm:inline-block w-px h-3.5 bg-white/15" />
              <span className="hidden sm:inline text-xs sm:text-sm font-medium text-white truncate max-w-[180px]">
                {title}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400 flex-shrink-0" />
            </button>

            {/* Center Play-by-Play Frame Strip (Desktop, or Mobile when multi-frame) */}
            {!activeDrill && (
              <div className={`${frames.length > 1 ? 'flex' : 'hidden lg:flex'} pointer-events-auto`}>
                <SceneStrip
                  frames={frames}
                  activeIndex={activeFrameIndex}
                  onSelectFrame={(i) => {
                    clearReplay();
                    setActiveFrameIndex(i);
                    setSelectedAnnotationId(null);
                  }}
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
                className="w-8 h-7 rounded-xl flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none"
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
                onClick={() => handleLaunchAr('spot')}
                title="Live 3D AR Ball Spotter (Virtual → Real Table)"
                aria-label="AR Ball Spotter"
                className="hidden md:flex h-7 px-2 rounded-xl items-center gap-1 text-xs font-medium text-emerald-300 hover:text-white hover:bg-emerald-500/20 transition-colors"
              >
                <ScanEye className="w-3.5 h-3.5" />
                <span>AR</span>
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
                onClick={() => setSpinPadOpen((v) => !v)}
                title="Cue Ball Contact / English & Speed"
                aria-label="Cue ball spin"
                className={`hidden md:flex h-7 px-2 rounded-xl items-center gap-1 text-xs font-medium transition-colors ${
                  spinPadOpen || activeFrame.cueTip.enabled
                    ? 'bg-sky-500/20 text-sky-200'
                    : 'text-zinc-300 hover:text-white hover:bg-white/10'
                }`}
              >
                <Disc className="w-3.5 h-3.5" />
                <span>Spin</span>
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
                disabled={activeFrame.balls.length === 0 && activeFrame.annotations.length === 0}
                title="Clear table & markups"
                aria-label="Clear table"
                className="hidden lg:flex w-8 h-7 rounded-xl items-center justify-center text-zinc-300 hover:text-rose-300 hover:bg-rose-500/15 disabled:opacity-30 disabled:pointer-events-none"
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
                onClick={() => openDrawer('saved')}
                title="Save, Load & Share"
                aria-label="Save and share"
                className="h-7 px-2.5 rounded-xl flex items-center gap-1 bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition-colors"
              >
                <Bookmark className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Save</span>
              </button>
            </div>
          </div>

          {/* Floating Active Drill Coaching HUD (drops right beneath the top bar) */}
          {activeDrill && (
            <div className="pointer-events-auto mt-1">
              <DrillCoachBar
                drill={activeDrill}
                stepIndex={drillStepIndex}
                showGuide={showDrillGuide}
                progress={currentDrillProg}
                scanGrade={drillScanGrade}
                onSelectStep={(idx) => {
                  setDrillScanGrade(null);
                  setScanOverlayUrl(null);
                  loadDrillStep(activeDrill, idx);
                }}
                onToggleGuide={() => setShowDrillGuide((v) => !v)}
                onRecordMade={() => recordDrillAttempt(true)}
                onRecordMissed={() => recordDrillAttempt(false)}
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
            </div>
          )}
        </header>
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
          className={`fixed top-12 right-2.5 sm:right-4 z-30 flex items-center gap-1 p-1 rounded-xl bg-zinc-950/85 border border-white/12 backdrop-blur-xl shadow-lg transition-opacity duration-150 ${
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

      {/* Real ↔ Virtual Photo Crossfade Peek Pill (floats cleanly when scanned photo backdrop active) */}
      {scanOverlayUrl && !hudHidden && (
        <div className="fixed top-12 left-2.5 sm:left-4 z-30 flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-zinc-950/88 border border-sky-400/40 backdrop-blur-xl shadow-lg">
          <span className="text-[11px] font-semibold text-sky-200 whitespace-nowrap">
            Real ↔ Virtual
          </span>
          <input
            type="range"
            aria-label="Blend scanned real photo with virtual table"
            min={0}
            max={1}
            step={0.02}
            value={scanOverlayOpacity}
            onChange={(e) => {
              setScanOverlayAnimated(false);
              setScanOverlayOpacity(parseFloat(e.target.value));
            }}
            className="w-20 sm:w-24 accent-sky-400 cursor-pointer"
          />
          <button
            type="button"
            onClick={() => setScanOverlayUrl(null)}
            aria-label="Hide scanned photo backdrop"
            className="w-5 h-5 rounded-md hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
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
            className={`fixed top-12 left-2.5 sm:left-4 z-30 flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-zinc-950/85 hover:bg-zinc-900 border border-white/15 backdrop-blur-xl shadow-lg transition-opacity duration-150 ${
              hudAutoFaded ? 'opacity-15 pointer-events-none' : 'opacity-100'
            }`}
          >
            <svg width="20" height="20" viewBox="-14 -14 28 28">
              <circle cx="0" cy="0" r="12" fill="#faf7ef" />
              <circle
                cx={activeFrame.cueTip.tipX * 11}
                cy={-activeFrame.cueTip.tipY * 11}
                r="2.8"
                fill="#dc2626"
              />
            </svg>
            <span className="text-[11px] font-medium text-zinc-200">
              {describeCueTip(activeFrame.cueTip.tipX, activeFrame.cueTip.tipY)} · {activeFrame.cueTip.speed}/5
            </span>
          </button>
        )}

      {/* Interactive Cue-Ball Spin & Speed Popover */}
      {spinPadOpen && (
        <div
          data-testid="spin-pad-backdrop"
          className="fixed inset-0 z-[29]"
          onPointerDown={() => setSpinPadOpen(false)}
        />
      )}
      {spinPadOpen && (
        <div
          className={`fixed right-2.5 sm:right-4 z-40 ${
            shortLandscape ? 'top-[max(0.4rem,env(safe-area-inset-top))]' : 'top-12'
          }`}
        >
          <CueSpinPad
            wide={shortLandscape}
            cueTip={activeFrame.cueTip}
            onChange={(nextCueTip: CueTipState) => {
              updateActiveFrame((f) => ({ ...f, cueTip: nextCueTip }));
            }}
            onClose={() => setSpinPadOpen(false)}
          />
        </div>
      )}

      {/* Inline Text Callout Input Popover */}
      {pendingTextPoint && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] px-4"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setPendingTextPoint(null);
          }}
        >
          <form
            onSubmit={handleCommitText}
            className="w-full max-w-xs rounded-2xl bg-zinc-950 border border-white/15 p-3.5 shadow-2xl space-y-2.5"
          >
            <div className="text-xs font-semibold text-white">Add Shot Label</div>
            <input
              autoFocus
              type="text"
              maxLength={24}
              value={pendingTextValue}
              onChange={(e) => setPendingTextValue(e.target.value)}
              placeholder="e.g. 1, STUN, 2 RAILS..."
              className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-white/15 focus:border-emerald-400 focus:outline-none text-sm text-white"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingTextPoint(null)}
                className="px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!pendingTextValue.trim()}
                className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-zinc-950 text-xs font-semibold"
              >
                Place Label
              </button>
            </div>
          </form>
        </div>
      )}

      {/* FLOATING BOTTOM THUMB DOCK + COLLAPSIBLE TRAYS + MAGIC RADIAL COMMAND WHEEL */}
      {!hudHidden && (
        <div className="fixed bottom-0 inset-x-0 z-30 pointer-events-none pb-[max(0.45rem,env(safe-area-inset-bottom))] flex flex-col items-center gap-1.5">
          {/* Contextual Pop-Over Tray 1: Draw Tools Ribbon (only when Draw tray open!) */}
          {drawTrayOpen && !isDraggingTableBall && toolMode !== 'shoot' && (
            <div
              className={`w-full pointer-events-auto transition-opacity duration-150 ${
                hudAutoFaded ? 'opacity-15 pointer-events-none' : 'opacity-100'
              }`}
            >
              <DrawToolbar
                toolMode={toolMode}
                drawColor={drawColor}
                drawStrokeStyle={drawStrokeStyle}
                drawArrowEnd={drawArrowEnd}
                curveBendPreset={curveBendPreset}
                snapEnabled={prefs.snapEnabled}
                annotationCount={activeFrame.annotations.length}
                selectedAnnotationId={selectedAnnotationId}
                selectedIsCurve={selectedIsCurve}
                onChangeCurveBendPreset={handleChangeCurveBendPreset}
                onFlipSelectedCurve={handleFlipSelectedCurve}
                onSelectTool={(mode, color, style) => {
                  handleSelectTool(mode, color, style);
                  if (mode === 'move' || mode === 'shoot') {
                    setDrawTrayOpen(false);
                  }
                }}
                onChangeColor={setDrawColor}
                onChangeStrokeStyle={setDrawStrokeStyle}
                onToggleArrowEnd={() => setDrawArrowEnd((v) => !v)}
                onToggleSnap={() => setPrefs((p) => ({ ...p, snapEnabled: !p.snapEnabled }))}
                onDeleteSelected={() => {
                  if (selectedAnnotationId) handleDeleteAnnotation(selectedAnnotationId);
                }}
                onClearAnnotations={handleClearAnnotations}
              />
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
          {(isDraggingTableBall || (rackOpen && toolMode !== 'shoot')) && (
            <div className="w-full pointer-events-auto">
              <BallRack
                floating
                activeBallTypes={activeBallTypes}
                ballStyleId={prefs.ballStyleId}
                isSnooker={isSnooker}
                isDraggingTableBall={isDraggingTableBall}
                isOverRemoveZone={isOverRemoveZone}
                removeZoneRef={removeZoneRef}
                onToggleBall={handleToggleRackBall}
                onDropFromRack={handleDropFromRack}
                onRackLiftChange={setIsRackLifting}
                onRandomize={handleRandomLayout}
              />
            </div>
          )}

          {/* Slim Floating Thumb Dock (Balls · Move / Shoot / Draw · Magic Radial Command Wheel) */}
          <div
            ref={dockRowRef}
            data-testid="thumb-dock"
            className={`w-full flex items-center justify-between gap-1.5 sm:gap-2 ${
              shotInline
                ? 'pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))]'
                : 'max-w-xl px-2 sm:px-4'
            }`}
          >
            {/* Left: Collapsible Ball Rack Pill */}
            {!shotInline && (
            <button
              type="button"
              data-testid="toggle-rack-button"
              onClick={() => {
                if (toolMode === 'shoot') {
                  handleSelectTool('move');
                  setRackOpen(true);
                  setDrawTrayOpen(false);
                  return;
                }
                setRackOpen((v) => {
                  const next = !v;
                  if (next && window.innerWidth < 768) setDrawTrayOpen(false);
                  return next;
                });
              }}
              className={`pointer-events-auto flex-shrink-0 h-11 px-2.5 sm:px-3 rounded-2xl border backdrop-blur-xl shadow-xl flex items-center gap-1.5 transition-all duration-150 ${
                hudAutoFaded ? 'opacity-15 pointer-events-none' : 'opacity-100'
              } ${
                rackOpen && toolMode !== 'shoot'
                  ? 'bg-emerald-500/22 border-emerald-400/55 text-emerald-200'
                  : 'bg-zinc-950/82 border-white/12 text-zinc-200 hover:bg-zinc-900/90'
              }`}
            >
              <span className="flex items-center -space-x-1.5">
                <span className="w-3.5 h-3.5 rounded-full bg-[#faf7ef] border border-zinc-400/60 shadow-sm inline-block" />
                <span className="w-3.5 h-3.5 rounded-full bg-zinc-900 border border-white/40 text-[7.5px] font-extrabold text-white flex items-center justify-center">
                  8
                </span>
              </span>
              {dockSqueeze < 1 && <span className="text-[11px] sm:text-xs font-bold">Balls</span>}
              {activeFrame.balls.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-white/10 text-[10px] font-bold tabular-nums text-zinc-200">
                  {activeFrame.balls.length}
                </span>
              )}
            </button>
            )}

            {/* Center: Ultra-Clean 3-Mode Segmented Glass Pill (Move · Shoot · Draw) */}
            <div
              className={`pointer-events-auto flex-shrink-0 h-11 p-1 rounded-2xl bg-zinc-950/82 border border-white/12 backdrop-blur-xl shadow-xl flex items-center gap-0.5 transition-opacity duration-150 ${
                hudAutoFaded ? 'opacity-15 pointer-events-none' : 'opacity-100'
              }`}
            >
              <button
                type="button"
                data-testid="dock-mode-move"
                onClick={() => {
                  handleSelectTool('move');
                  setDrawTrayOpen(false);
                }}
                className={`h-9 px-2.5 sm:px-3 rounded-xl text-[11px] sm:text-xs font-bold flex items-center gap-1 transition-colors ${
                  toolMode === 'move'
                    ? 'bg-emerald-500 text-zinc-950 shadow-sm'
                    : 'text-zinc-300 hover:text-white hover:bg-white/10'
                }`}
              >
                <MousePointer2 className="w-3.5 h-3.5 flex-shrink-0" />
                <span className={shotInline || (dockSqueeze >= 2 && toolMode !== 'move') ? 'hidden' : ''}>Move</span>
              </button>

              <button
                type="button"
                data-testid="dock-mode-shoot"
                onClick={() => {
                  handleSelectTool('shoot');
                  setDrawTrayOpen(false);
                  setRackOpen(false);
                }}
                className={`h-9 px-2.5 sm:px-3 rounded-xl text-[11px] sm:text-xs font-bold flex items-center gap-1 transition-colors ${
                  toolMode === 'shoot'
                    ? 'bg-amber-400 text-zinc-950 shadow-sm'
                    : 'text-zinc-300 hover:text-amber-200 hover:bg-white/10'
                }`}
              >
                <Zap className="w-3.5 h-3.5 flex-shrink-0" />
                <span className={shotInline || (dockSqueeze >= 2 && toolMode !== 'shoot') ? 'hidden' : ''}>Shoot</span>
              </button>

              <button
                type="button"
                data-testid="dock-mode-draw"
                onClick={() => {
                  if (!isDrawToolActive) {
                    handleSelectTool('object-line', '#fbbf24', 'solid');
                    setDrawTrayOpen(true);
                    if (window.innerWidth < 768) setRackOpen(false);
                  } else {
                    setDrawTrayOpen((v) => {
                      const next = !v;
                      if (next && window.innerWidth < 768) setRackOpen(false);
                      return next;
                    });
                  }
                }}
                className={`h-9 px-2.5 sm:px-3 rounded-xl text-[11px] sm:text-xs font-bold flex items-center gap-1 transition-colors ${
                  isDrawToolActive || drawTrayOpen
                    ? 'bg-sky-500 text-zinc-950 shadow-sm'
                    : 'text-zinc-300 hover:text-sky-200 hover:bg-white/10'
                }`}
              >
                <Pencil className="w-3.5 h-3.5 flex-shrink-0" />
                <span className={shotInline || (dockSqueeze >= 2 && !(isDrawToolActive || drawTrayOpen)) ? 'hidden' : ''}>Draw</span>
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

            {/* Right: Tangent Magic Radial Command Wheel Hub Orb */}
            <div className="pointer-events-auto flex-shrink-0">
              <RadialNavWheel
                open={radialWheelOpen}
                onOpenChange={setRadialWheelOpen}
                hidden={hudAutoFaded}
                activeDrill={Boolean(activeDrill)}
                spinEnabled={activeFrame.cueTip.enabled || spinPadOpen}
                showDiamondGrid={prefs.showDiamondGrid}
                isPortrait={isPortrait}
                canClear={activeFrame.balls.length > 0 || activeFrame.annotations.length > 0}
                onLaunchAr={handleLaunchAr}
                onOpenPhotoScanner={() => {
                  setScannerDrillMode(false);
                  setScannerOpen(true);
                }}
                onOpenDrills={() => openDrawer('drills')}
                onToggleSpin={() => setSpinPadOpen((v) => !v)}
                onOpenTableStyle={() => openDrawer('table')}
                onOpenSaveShare={() => openDrawer('saved')}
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
        ballCount={activeFrame.balls.length}
        annotationCount={activeFrame.annotations.length}
        frameCount={frames.length}
        tableSizeId={prefs.tableSizeId}
        tableBrandId={prefs.tableBrandId}
        clothColorId={prefs.clothColorId}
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
        onChangeBallStyle={handleChangeBallStyle}
        onToggleDiamondGrid={() =>
          setPrefs((p) => ({ ...p, showDiamondGrid: !p.showDiamondGrid }))
        }
      />

      {/* Camera Photo -> Virtual Table Scanner Modal */}
      <TableScannerModal
        open={scannerOpen}
        tableSizeId={prefs.tableSizeId}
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
        tableSizeId={prefs.tableSizeId}
        clothColorId={prefs.clothColorId}
        activeDrill={activeDrill}
        onImportSnapshot={handleArSnapshotImport}
        onSelectDrillFromAr={handleSelectDrill}
        onSyncVirtualBalls={(nextBalls) => {
          const sanitized = sanitizeAllBalls(nextBalls, prefs.tableSizeId);
          updateActiveFrame((f) => ({ ...f, balls: sanitized }));
        }}
      />

      {toastMsg && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[90] px-4 py-2 rounded-full bg-zinc-900/95 border border-emerald-400/40 text-xs font-medium text-emerald-100 shadow-2xl backdrop-blur-md">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
