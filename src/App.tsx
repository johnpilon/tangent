import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  Disc,
  Download,
  Grid3X3,
  Palette,
  Redo2,
  RotateCw,
  Target,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  Annotation,
  BallStyleId,
  BallType,
  ClothColorId,
  CueTipState,
  Drill,
  DrillProgress,
  FeltPoint,
  PlacedBall,
  SavedDiagram,
  ShotFrame,
  StrokeStyle,
  TableSizeId,
  ToolMode,
} from '@/types/tangent';
import {
  generateRandomLayout,
  resolveBallPlaceFelt,
  sanitizeAllBalls,
} from '@/lib/ball-placement';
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
import TableCanvas, {
  TABLE_ASSET_SRCS,
  type TableCanvasHandle,
} from '@/components/TableCanvas';
import BallRack from '@/components/BallRack';
import DrawToolbar from '@/components/DrawToolbar';
import CueSpinPad from '@/components/CueSpinPad';
import SceneStrip from '@/components/SceneStrip';
import DrillCoachBar from '@/components/DrillCoachBar';
import StudioDrawer, { type DrawerTab } from '@/components/StudioDrawer';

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

  // Undo / Redo history
  const [undoStack, setUndoStack] = useState<WorkspaceSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<WorkspaceSnapshot[]>([]);

  // Active Drill state (null by default: launches cleanly on an empty table!)
  const [activeDrill, setActiveDrill] = useState<Drill | null>(null);
  const [drillStepIndex, setDrillStepIndex] = useState(0);
  const [showDrillGuide, setShowDrillGuide] = useState(true);
  const [drillProgress, setDrillProgress] = useState<Record<string, DrillProgress>>(() =>
    loadDrillProgress()
  );

  // Orientation: smart mobile-first default (portrait on mobile, landscape on desktop)
  const [isPortrait, setIsPortrait] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : true
  );
  const [zoomLevel, setZoomLevel] = useState(1);

  // Drawing & Tool state
  const [toolMode, setToolMode] = useState<ToolMode>('move');
  const [drawColor, setDrawColor] = useState('#fbbf24');
  const [drawStrokeStyle, setDrawStrokeStyle] = useState<StrokeStyle>('solid');
  const [drawArrowEnd, setDrawArrowEnd] = useState(true);
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);

  // Panels & Popovers
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('drills');
  const [spinPadOpen, setSpinPadOpen] = useState(false);
  const [pendingTextPoint, setPendingTextPoint] = useState<FeltPoint | null>(null);
  const [pendingTextValue, setPendingTextValue] = useState('');

  // Saved Diagrams & Toast
  const [savedDiagrams, setSavedDiagrams] = useState<SavedDiagram[]>(() => loadSavedDiagrams());
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Drag-to-remove feedback
  const [isDraggingTableBall, setIsDraggingTableBall] = useState(false);
  const [isOverRemoveZone, setIsOverRemoveZone] = useState(false);

  const tableRef = useRef<TableCanvasHandle>(null);
  const removeZoneRef = useRef<HTMLDivElement>(null);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const activeIdxRef = useRef(activeFrameIndex);
  activeIdxRef.current = activeFrameIndex;

  const activeFrame = frames[activeFrameIndex] ?? frames[0];

  const notify = useCallback((message: string) => {
    setToastMsg(message);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 2600);
    return () => clearTimeout(t);
  }, [toastMsg]);

  // Persist user preferences
  useEffect(() => {
    savePrefs(prefs);
  }, [prefs]);

  // Load shared diagram from URL hash if present
  useEffect(() => {
    const shared = decodeShareHash(window.location.hash);
    if (shared) {
      setTitle(shared.title || 'Shared Shot');
      setFrames(shared.frames);
      setActiveFrameIndex(0);
      setPrefs((p) => ({
        ...p,
        tableSizeId: shared.tableSizeId || p.tableSizeId,
        clothColorId: shared.clothColorId || p.clothColorId,
        ballStyleId: shared.ballStyleId || p.ballStyleId,
      }));
      notify(`Loaded shared diagram: "${shared.title || 'Shared Shot'}"`);
    }
  }, [notify]);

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
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setRedoStack((r) => [...r.slice(-(MAX_HISTORY - 1)), snapshotNow()]);
      setFrames(last.frames);
      setActiveFrameIndex(Math.min(last.activeFrameIndex, last.frames.length - 1));
      setSelectedAnnotationId(null);
      return prev.slice(0, -1);
    });
  }, [snapshotNow]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1];
      setUndoStack((u) => [...u.slice(-(MAX_HISTORY - 1)), snapshotNow()]);
      setFrames(next.frames);
      setActiveFrameIndex(Math.min(next.activeFrameIndex, next.frames.length - 1));
      setSelectedAnnotationId(null);
      return prev.slice(0, -1);
    });
  }, [snapshotNow]);

  const updateActiveFrame = useCallback((updater: (frame: ShotFrame) => ShotFrame) => {
    setFrames((prev) =>
      prev.map((f, idx) => (idx === activeIdxRef.current ? updater(f) : f))
    );
  }, []);

  // Keyboard shortcuts: Ctrl+Z / Ctrl+Shift+Z / Delete / Escape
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
        setToolMode('move');
        setSelectedAnnotationId(null);
        setPendingTextPoint(null);
        setSpinPadOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRedo, handleUndo, pushUndo, selectedAnnotationId, updateActiveFrame]);

  // ---------- Ball Operations ----------

  const handleBallPlace = useCallback(
    (ballType: BallType, targetFelt: FeltPoint) => {
      pushUndo();
      updateActiveFrame((f) => {
        const existing = f.balls.find((b) => b.ballType === ballType);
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
              id: `${ballType}-${Date.now()}`,
              ballType,
              u: resolved.u,
              v: resolved.v,
            },
          ],
        };
      });
    },
    [prefs.tableSizeId, pushUndo, updateActiveFrame]
  );

  const handleBallRemove = useCallback(
    (ballId: string) => {
      pushUndo();
      updateActiveFrame((f) => ({
        ...f,
        balls: f.balls.filter((b) => b.id !== ballId),
      }));
    },
    [pushUndo, updateActiveFrame]
  );

  const handleToggleRackBall = useCallback(
    (ballType: BallType) => {
      const existing = activeFrame.balls.find((b) => b.ballType === ballType);
      if (existing) {
        handleBallRemove(existing.id);
      } else {
        // Place cleanly near center (or head spot for cue ball)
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

  // ---------- Annotation Operations ----------

  const handleAddAnnotation = useCallback(
    (ann: Annotation) => {
      pushUndo();
      updateActiveFrame((f) => ({
        ...f,
        annotations: [...f.annotations, ann],
      }));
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

  // ---------- Frame / Scene Operations ----------

  const handleAddNextFrame = useCallback(() => {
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
  }, [pushUndo]);

  const handleDeleteFrame = useCallback(
    (index: number) => {
      if (framesRef.current.length <= 1) return;
      pushUndo();
      setFrames((prev) => {
        const filtered = prev.filter((_, i) => i !== index).map((f, i) => ({
          ...f,
          label: `Shot ${i + 1}`,
        }));
        setActiveFrameIndex((cur) => Math.min(cur, filtered.length - 1));
        return filtered;
      });
      setSelectedAnnotationId(null);
    },
    [pushUndo]
  );

  // ---------- Racks, Drills, Clear, Save, Export ----------

  const handleClearAll = useCallback(() => {
    if (activeFrame.balls.length === 0 && activeFrame.annotations.length === 0) return;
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
  }, [activeFrame.annotations.length, activeFrame.balls.length, pushUndo, updateActiveFrame]);

  const handleApplyRack = useCallback(
    (rackTitle: string, balls: PlacedBall[]) => {
      pushUndo();
      setActiveDrill(null);
      setTitle(rackTitle);
      setFrames([
        {
          ...createEmptyFrame('Shot 1'),
          balls: sanitizeAllBalls(balls, prefs.tableSizeId),
        },
      ]);
      setActiveFrameIndex(0);
      setSelectedAnnotationId(null);
    },
    [prefs.tableSizeId, pushUndo]
  );

  const handleRandomLayout = useCallback(() => {
    handleApplyRack('Random Spread', generateRandomLayout(prefs.tableSizeId, 8));
  }, [handleApplyRack, prefs.tableSizeId]);

  const loadDrillStep = useCallback(
    (drill: Drill, stepIdx: number) => {
      const step = drill.steps[stepIdx] ?? drill.steps[0];
      setActiveDrill(drill);
      setDrillStepIndex(stepIdx);
      setShowDrillGuide(true);
      setTitle(drill.name);
      setFrames([
        {
          id: `drill-${drill.id}-${stepIdx}`,
          label: step.label,
          balls: sanitizeAllBalls(structuredClone(step.balls), prefs.tableSizeId),
          annotations: [],
          cueTip: { ...step.cueTip },
        },
      ]);
      setActiveFrameIndex(0);
      setToolMode('move');
      setSelectedAnnotationId(null);
    },
    [prefs.tableSizeId]
  );

  const handleSelectDrill = useCallback(
    (drill: Drill) => {
      pushUndo();
      loadDrillStep(drill, 0);
    },
    [loadDrillStep, pushUndo]
  );

  const handleExitDrill = useCallback(() => {
    pushUndo();
    setActiveDrill(null);
    setTitle('Untitled Shot');
    setFrames([createEmptyFrame('Shot 1')]);
    setActiveFrameIndex(0);
  }, [pushUndo]);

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

  const handleSaveDiagram = useCallback(
    (name: string) => {
      const item: SavedDiagram = {
        id: `saved-${Date.now()}`,
        name,
        frames: structuredClone(framesRef.current),
        tableSizeId: prefs.tableSizeId,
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
    [notify, prefs.ballStyleId, prefs.clothColorId, prefs.tableSizeId, savedDiagrams]
  );

  const handleLoadDiagram = useCallback(
    (item: SavedDiagram) => {
      pushUndo();
      setActiveDrill(null);
      setTitle(item.name);
      setFrames(structuredClone(item.frames));
      setActiveFrameIndex(0);
      setPrefs((p) => ({
        ...p,
        tableSizeId: item.tableSizeId,
        clothColorId: item.clothColorId,
        ballStyleId: item.ballStyleId,
      }));
      setSelectedAnnotationId(null);
      notify(`Loaded "${item.name}"`);
    },
    [notify, pushUndo]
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
        title,
        frameLabel: frames.length > 1 || activeDrill ? activeFrame.label : undefined,
        cueTip: activeFrame.cueTip,
      });
      notify('Exported high-res PNG diagram');
    } catch {
      notify('Could not export PNG');
    }
  }, [activeDrill, activeFrame.cueTip, activeFrame.label, frames.length, notify, prefs.clothColorId, title]);

  const handleCopyShareLink = useCallback(async () => {
    try {
      const hash = encodeShareHash({
        title,
        frames: framesRef.current,
        tableSizeId: prefs.tableSizeId,
        clothColorId: prefs.clothColorId,
        ballStyleId: prefs.ballStyleId,
      });
      const url = `${window.location.origin}${window.location.pathname}${hash}`;
      window.history.replaceState(null, '', hash);
      await navigator.clipboard.writeText(url);
      notify('Shareable shot link copied!');
    } catch {
      notify('URL updated — copy from address bar');
    }
  }, [notify, prefs.ballStyleId, prefs.clothColorId, prefs.tableSizeId, title]);

  // Re-sanitize ball spacing when table size changes (e.g., 9ft -> 7ft makes balls larger)
  const handleChangeTableSize = useCallback((size: TableSizeId) => {
    setPrefs((p) => ({ ...p, tableSizeId: size }));
    setFrames((prev) =>
      prev.map((f) => ({ ...f, balls: sanitizeAllBalls(f.balls, size) }))
    );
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

  return (
    <div
      className="h-full w-full overflow-hidden flex flex-col select-none relative"
      style={{
        background:
          'radial-gradient(ellipse at 50% 48%, rgba(16, 62, 36, 0.24) 0%, #090b0f 70%)',
      }}
    >
      {/* Slim Frosted Top Bar */}
      <header className="flex-shrink-0 z-30 px-2 sm:px-4 pt-[max(0.45rem,env(safe-area-inset-top))] pb-1">
        <div className="mx-auto max-w-6xl flex items-center justify-between gap-2">
          {/* Brand + Active Title Pill */}
          <button
            type="button"
            data-testid="brand-library-button"
            onClick={() => openDrawer('drills')}
            className="min-w-0 flex items-center gap-2 h-9 px-2.5 sm:px-3 rounded-xl bg-zinc-900/90 hover:bg-zinc-800 border border-white/10 backdrop-blur-md text-left transition-colors shadow-lg"
          >
            <span className="text-xs font-extrabold tracking-wider text-emerald-400">TANGENT</span>
            <span className="w-px h-3.5 bg-white/15" />
            <span className="text-xs sm:text-sm font-medium text-white truncate max-w-[110px] sm:max-w-[210px]">
              {title}
            </span>
            <ChevronDown className="w-3.5 h-3.5 text-zinc-400 flex-shrink-0" />
          </button>

          {/* Center Play-by-Play Frame Strip on Desktop (shown below header on small phones when multi-frame) */}
          {!activeDrill && (
            <div className="hidden lg:flex">
              <SceneStrip
                frames={frames}
                activeIndex={activeFrameIndex}
                onSelectFrame={(i) => {
                  setActiveFrameIndex(i);
                  setSelectedAnnotationId(null);
                }}
                onAddNextFrame={handleAddNextFrame}
                onDeleteFrame={handleDeleteFrame}
              />
            </div>
          )}

          {/* Right Action Toolbar */}
          <div className="flex items-center gap-0.5 sm:gap-1 p-1 rounded-xl bg-zinc-900/90 border border-white/10 backdrop-blur-md shadow-lg">
            <button
              type="button"
              onClick={handleUndo}
              disabled={undoStack.length === 0}
              title="Undo (Ctrl+Z)"
              aria-label="Undo"
              className="w-8 h-7 rounded-lg flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none"
            >
              <Undo2 className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleRedo}
              disabled={redoStack.length === 0}
              title="Redo (Ctrl+Shift+Z)"
              aria-label="Redo"
              className="hidden sm:flex w-8 h-7 rounded-lg items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 disabled:opacity-30 disabled:pointer-events-none"
            >
              <Redo2 className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => openDrawer('drills')}
              title="Drills Library"
              aria-label="Drills Library"
              className={`h-7 px-2 rounded-lg flex items-center gap-1 text-xs font-medium transition-colors ${
                activeDrill
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'text-zinc-300 hover:text-white hover:bg-white/10'
              }`}
            >
              <Target className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Drills</span>
            </button>

            <button
              type="button"
              onClick={() => setSpinPadOpen((v) => !v)}
              title="Cue Ball Contact / English & Speed"
              aria-label="Cue ball spin"
              className={`h-7 px-2 rounded-lg flex items-center gap-1 text-xs font-medium transition-colors ${
                spinPadOpen || activeFrame.cueTip.enabled
                  ? 'bg-sky-500/20 text-sky-200'
                  : 'text-zinc-300 hover:text-white hover:bg-white/10'
              }`}
            >
              <Disc className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Spin</span>
            </button>

            <button
              type="button"
              onClick={() => setPrefs((p) => ({ ...p, showDiamondGrid: !p.showDiamondGrid }))}
              title="Toggle 8×4 Diamond Grid"
              aria-label="Toggle diamond grid"
              className={`hidden sm:flex w-8 h-7 rounded-lg items-center justify-center transition-colors ${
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
              title="Cloth Color, Table Size & Ball Style"
              aria-label="Table appearance"
              className="w-8 h-7 rounded-lg flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10"
            >
              <Palette className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setIsPortrait((v) => !v)}
              title={isPortrait ? 'Switch to Landscape' : 'Switch to Portrait'}
              aria-label="Rotate table"
              className="w-8 h-7 rounded-lg flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10"
            >
              <RotateCw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleClearAll}
              disabled={activeFrame.balls.length === 0 && activeFrame.annotations.length === 0}
              title="Clear table & markups"
              aria-label="Clear table"
              className="w-8 h-7 rounded-lg flex items-center justify-center text-zinc-300 hover:text-rose-300 hover:bg-rose-500/15 disabled:opacity-30 disabled:pointer-events-none"
            >
              <Trash2 className="w-4 h-4" />
            </button>

            <div className="w-px h-4 bg-white/10 mx-0.5" />

            <button
              type="button"
              onClick={handleExportPng}
              title="Export high-res PNG"
              aria-label="Export PNG"
              className="hidden sm:flex w-8 h-7 rounded-lg items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10"
            >
              <Download className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => openDrawer('saved')}
              title="Save, Load & Share"
              aria-label="Save and share"
              className="h-7 px-2.5 rounded-lg flex items-center gap-1 bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition-colors"
            >
              <Bookmark className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Save</span>
            </button>
          </div>
        </div>
      </header>

      {/* Active Drill Coaching HUD (only shown while practicing a drill) */}
      {activeDrill && (
        <DrillCoachBar
          drill={activeDrill}
          stepIndex={drillStepIndex}
          showGuide={showDrillGuide}
          progress={currentDrillProg}
          onSelectStep={(idx) => loadDrillStep(activeDrill, idx)}
          onToggleGuide={() => setShowDrillGuide((v) => !v)}
          onRecordMade={() => recordDrillAttempt(true)}
          onRecordMissed={() => recordDrillAttempt(false)}
          onResetStepBalls={() => loadDrillStep(activeDrill, drillStepIndex)}
          onExitDrill={handleExitDrill}
        />
      )}

      {/* Main Unobstructed Pool Table Stage */}
      <main className="flex-1 min-h-0 relative">
        <TableCanvas
          ref={tableRef}
          balls={activeFrame.balls}
          annotations={activeFrame.annotations}
          guideAnnotations={currentDrillStep?.guideAnnotations ?? []}
          showGuide={showDrillGuide}
          tableSizeId={prefs.tableSizeId}
          clothColorId={prefs.clothColorId}
          ballStyleId={prefs.ballStyleId}
          isPortrait={isPortrait}
          showDiamondGrid={prefs.showDiamondGrid}
          snapEnabled={prefs.snapEnabled}
          toolMode={toolMode}
          drawColor={drawColor}
          drawStrokeStyle={drawStrokeStyle}
          drawArrowEnd={drawArrowEnd}
          selectedAnnotationId={selectedAnnotationId}
          isOverRemoveZone={isOverRemoveZone}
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
        />

        {/* Mobile/Tablet Play-by-Play Strip (floating top-left when free diagramming) */}
        {!activeDrill && (
          <div className="lg:hidden absolute top-1.5 left-2 z-20">
            <SceneStrip
              frames={frames}
              activeIndex={activeFrameIndex}
              onSelectFrame={(i) => {
                setActiveFrameIndex(i);
                setSelectedAnnotationId(null);
              }}
              onAddNextFrame={handleAddNextFrame}
              onDeleteFrame={handleDeleteFrame}
            />
          </div>
        )}

        {/* Compact Zoom Controls (bottom-right of stage) */}
        <div className="absolute bottom-2 right-2 sm:right-4 z-20 flex items-center gap-1 p-1 rounded-xl bg-zinc-900/85 border border-white/10 backdrop-blur-md shadow-lg">
          <button
            type="button"
            onClick={() => tableRef.current?.zoomBy(0.85)}
            disabled={zoomLevel <= 1.01}
            aria-label="Zoom out"
            className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-300 hover:bg-white/10 disabled:opacity-30"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => tableRef.current?.resetView()}
            title="Reset Zoom"
            className="px-1.5 h-7 rounded-lg text-[11px] font-semibold text-zinc-300 hover:bg-white/10 tabular-nums"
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

        {/* Active Cue-Spin Indicator Pill (when spin is enabled and pad closed) */}
        {activeFrame.cueTip.enabled && !spinPadOpen && !activeDrill && (
          <button
            type="button"
            onClick={() => setSpinPadOpen(true)}
            className="absolute bottom-2 left-2 sm:left-4 z-20 flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-zinc-900/90 hover:bg-zinc-800 border border-white/15 backdrop-blur-md shadow-lg"
          >
            <svg width="22" height="22" viewBox="-14 -14 28 28">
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
          <div className="absolute top-2 right-2 sm:right-4 z-40">
            <CueSpinPad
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
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/45 backdrop-blur-[1px] px-4">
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

        {/* Subtle empty-table onboarding hint */}
        {activeFrame.balls.length === 0 && activeFrame.annotations.length === 0 && !activeDrill && (
          <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 px-4 py-2 rounded-full bg-zinc-950/65 border border-white/10 backdrop-blur-sm text-center">
            <span className="text-xs sm:text-sm font-medium text-zinc-200">
              Drag balls up from the rack — or pick a tool below to diagram a shot
            </span>
          </div>
        )}
      </main>

      {/* Drawing / Diagramming Toolbar */}
      <DrawToolbar
        toolMode={toolMode}
        drawColor={drawColor}
        drawStrokeStyle={drawStrokeStyle}
        drawArrowEnd={drawArrowEnd}
        snapEnabled={prefs.snapEnabled}
        annotationCount={activeFrame.annotations.length}
        selectedAnnotationId={selectedAnnotationId}
        onSelectTool={(mode, defaultColor, defaultStyle) => {
          setToolMode(mode);
          if (defaultColor) setDrawColor(defaultColor);
          if (defaultStyle) setDrawStrokeStyle(defaultStyle);
          if (mode !== 'move') setSelectedAnnotationId(null);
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

      {/* Persistent Virtual Ball Rack */}
      <BallRack
        activeBallTypes={activeBallTypes}
        ballStyleId={prefs.ballStyleId}
        isDraggingTableBall={isDraggingTableBall}
        isOverRemoveZone={isOverRemoveZone}
        removeZoneRef={removeZoneRef}
        onToggleBall={handleToggleRackBall}
        onDropFromRack={handleDropFromRack}
      />

      {/* Unified Library & Customization Drawer */}
      <StudioDrawer
        open={drawerOpen}
        initialTab={drawerTab}
        activeDrillId={activeDrill?.id ?? null}
        ballCount={activeFrame.balls.length}
        annotationCount={activeFrame.annotations.length}
        frameCount={frames.length}
        tableSizeId={prefs.tableSizeId}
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
        onChangeClothColor={handleChangeClothColor}
        onChangeBallStyle={handleChangeBallStyle}
        onToggleDiamondGrid={() =>
          setPrefs((p) => ({ ...p, showDiamondGrid: !p.showDiamondGrid }))
        }
      />

      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[90] px-4 py-2 rounded-full bg-zinc-900/95 border border-emerald-400/40 text-xs font-medium text-emerald-100 shadow-2xl backdrop-blur-md">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
