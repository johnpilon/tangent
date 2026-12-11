import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BACK_PRIORITY, useBackDismiss } from '@/lib/back-stack';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ChevronLeft,
  Crop,
  Image as ImageIcon,
  Plus,
  RotateCw,
  ScanLine,
  Trash2,
  X,
} from 'lucide-react';
import CueIcon from '@/components/CueIcon';
import type {
  BallStyleId,
  BallType,
  ClothColorId,
  DrillStep,
  PlacedBall,
  TableSizeId,
} from '@/types/tangent';
import {
  applyHomography,
  computeHomography,
  createDemoSkewedTablePhoto,
  detectBallsFromWarpedPixels,
  detectClothColorPreset,
  detectTableCornersAuto,
  WARP_HEIGHT,
  WARP_WIDTH,
  warpPixelsPerspective,
  type DetectedBall,
  type ImagePoint,
  type QuadCorners,
} from '@/lib/table-scanner';
import { CLOTH_COLORS, TABLE_SIZES } from '@/lib/table-spec';
import {
  solveTablePoseAutoOrient,
  solveTablePoseFromCorners,
  tableQuadAtHeight,
  type TableCameraPose,
} from '@/lib/ar-pose';
import { detectBallsInCameraFrame, squareUpWarpedPhoto } from '@/lib/ar-spotter';
import Ball from './Ball';

const POOL_TYPES: BallType[] = [
  'cue', '1', '2', '3', '4', '5', '6', '7',
  '8', '9', '10', '11', '12', '13', '14', '15',
];
const SNOOKER_TYPES: BallType[] = [
  'cue', 'red', 'yellow', 'green', 'brown', 'blue', 'pink', 'black',
];

export interface ScanImportPayload {
  balls: PlacedBall[];
  warpedPhotoUrl: string;
  isDrillAfterShot: boolean;
  detectedClothColor?: ClothColorId;
  /** When true, open straight into Shot Lab ('shoot' mode) ready to aim & fire */
  openInShootMode?: boolean;
}

interface TableScannerModalProps {
  open: boolean;
  tableSizeId: TableSizeId;
  ballStyleId: BallStyleId;
  activeDrillName?: string | null;
  activeDrillStep?: DrillStep | null;
  isDrillAfterShotMode?: boolean;
  onClose: () => void;
  onImport: (payload: ScanImportPayload) => void;
}

type StepPhase = 'capture' | 'align' | 'verify';

const CORNER_LABELS = ['TL', 'TR', 'BR', 'BL'] as const;

type PhotoQualityTier = 'good' | 'fair' | 'poor';

type PhotoPickerPlatform = 'ios' | 'android-samsung' | 'android' | 'desktop';

function detectPhotoPickerPlatform(): PhotoPickerPlatform {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIos) return 'ios';
  if (/Android/i.test(ua)) {
    return /SamsungBrowser/i.test(ua) ? 'android-samsung' : 'android';
  }
  return 'desktop';
}

function assessPhotoQuality(
  confidence: number,
  corners: QuadCorners,
  w: number,
  h: number
): { tier: PhotoQualityTier; label: string; hint: string } {
  let area2 = 0;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  const areaFrac = Math.abs(area2) * 0.5 / Math.max(1, w * h);
  const minSide = Math.min(w, h);

  if (confidence >= 0.72 && areaFrac >= 0.08 && areaFrac <= 0.96 && minSide >= 300) {
    return {
      tier: 'good',
      label: 'Great photo · Table locked cleanly',
      hint: 'All 4 rails detected accurately — fine-tune any corner handle if needed, then tap Flatten & Detect Balls.',
    };
  }
  if (confidence >= 0.42 && areaFrac >= 0.05 && minSide >= 240) {
    return {
      tier: 'fair',
      label: 'Usable angle · Double-check the 4 corner handles',
      hint: 'Perspective is workable — confirm the green handles sit on the 4 corner pockets.',
    };
  }
  return {
    tier: 'poor',
    label: 'Hard to auto-detect table',
    hint: 'Drag the 4 handles to the corner pockets, or pick a clearer photo showing all 4 rails with less glare.',
  };
}

export default function TableScannerModal({
  open,
  tableSizeId,
  ballStyleId,
  activeDrillName,
  activeDrillStep,
  isDrillAfterShotMode = false,
  onClose,
  onImport,
}: TableScannerModalProps) {
  const [phase, setPhase] = useState<StepPhase>('capture');
  const [alignReturnPhase, setAlignReturnPhase] = useState<'capture' | 'verify'>('capture');
  const [photoSrc, setPhotoSrc] = useState<string | null>(null);
  const [photoSize, setPhotoSize] = useState<{ w: number; h: number }>({ w: 960, h: 640 });
  const [corners, setCorners] = useState<QuadCorners>([
    { x: 140, y: 140 },
    { x: 820, y: 140 },
    { x: 860, y: 500 },
    { x: 100, y: 500 },
  ]);
  const [activeCornerIdx, setActiveCornerIdx] = useState<number | null>(null);

  const [warpedDataUrl, setWarpedDataUrl] = useState<string | null>(null);
  const [warpedPixels, setWarpedPixels] = useState<Uint8ClampedArray | null>(null);
  const [sensitivity, setSensitivity] = useState(0.5);
  const [detectedBalls, setDetectedBalls] = useState<DetectedBall[]>([]);
  const [detectedCloth, setDetectedCloth] = useState<ClothColorId | null>(null);
  const [syncClothColor, setSyncClothColor] = useState(true);
  const [autoCornerConfidence, setAutoCornerConfidence] = useState<number>(0);
  const [editingBallId, setEditingBallId] = useState<string | null>(null);
  const [overlayOpacity, setOverlayOpacity] = useState(0.9);
  const [isProcessing, setIsProcessing] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const alignContainerRef = useRef<HTMLDivElement>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement>(null);
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // Real photos: the detected outline is where the cloth ends on top of the rails, and balls are
  // found in the camera image using a true 3D pose. The built-in demo is a flat drawing with exact
  // playing-surface corners, so it keeps the simple flatten-then-detect path.
  const isDemoPhotoRef = useRef(false);
  const photoPoseRef = useRef<TableCameraPose | null>(null);

  const isSnooker = TABLE_SIZES[tableSizeId].isSnooker;
  const selectableBallTypes = isSnooker ? SNOOKER_TYPES : POOL_TYPES;

  // Reset modal cleanly when reopened
  useEffect(() => {
    if (!open) return;
    setPhase('capture');
    setAlignReturnPhase('capture');
    setPhotoSrc(null);
    setWarpedDataUrl(null);
    setWarpedPixels(null);
    setDetectedBalls([]);
    setEditingBallId(null);
    setActiveCornerIdx(null);
    setImageError(null);
  }, [open]);

  const runWarpAndDetectOn = useCallback(
    (srcCanvas: HTMLCanvasElement, targetCorners: QuadCorners, sens: number) => {
      const ctx = srcCanvas.getContext('2d')!;
      const srcData = ctx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
      const pose = isDemoPhotoRef.current
        ? null
        : solveTablePoseFromCorners(
            targetCorners,
            srcCanvas.width,
            srcCanvas.height,
            tableSizeId,
            undefined,
            'cloth-edge'
          );
      photoPoseRef.current = pose;
      // Flatten the plane the ball centres sit in so the Verify overlay lines up with the photo.
      const flattenQuad =
        (pose && tableQuadAtHeight(pose, pose.ballRadiusM)) || targetCorners;
      const warped = warpPixelsPerspective(
        srcData.data,
        srcCanvas.width,
        srcCanvas.height,
        flattenQuad,
        WARP_WIDTH,
        WARP_HEIGHT
      );
      if (!warped) return false;

      const matchedCloth = detectClothColorPreset(warped, WARP_WIDTH, WARP_HEIGHT);
      setDetectedCloth(matchedCloth);

      const detected = pose
        ? detectBallsInCameraFrame(srcData.data, srcCanvas.width, srcCanvas.height, pose, sens)
        : detectBallsFromWarpedPixels(warped, WARP_WIDTH, WARP_HEIGHT, tableSizeId, sens);

      // Flattening smears each ball into a streak: tidy the picture so balls are round again
      const shown = new Uint8ClampedArray(warped);
      if (pose) {
        squareUpWarpedPhoto(
          srcData.data,
          srcCanvas.width,
          srcCanvas.height,
          pose,
          shown,
          WARP_WIDTH,
          WARP_HEIGHT,
          detected
        );
      }
      const wCanvas = document.createElement('canvas');
      wCanvas.width = WARP_WIDTH;
      wCanvas.height = WARP_HEIGHT;
      const wCtx = wCanvas.getContext('2d')!;
      wCtx.putImageData(new ImageData(shown, WARP_WIDTH, WARP_HEIGHT), 0, 0);

      setWarpedPixels(warped);
      setWarpedDataUrl(wCanvas.toDataURL('image/jpeg', 0.92));

      setDetectedBalls(detected);
      setEditingBallId(null);
      return true;
    },
    [tableSizeId]
  );

  // Load any photo URL/File onto an offscreen canvas -> AUTO-DETECT 4 corners -> AUTO-FLATTEN & DETECT BALLS!
  const loadPhotoFromUrl = useCallback(
    (url: string) => {
      setImageError(null);
      setIsProcessing(true);
      const img = new Image();
      img.onload = () => {
        const maxSide = 1200;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(200, Math.round(img.naturalWidth * scale));
        const h = Math.max(200, Math.round(img.naturalHeight * scale));

        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const ctx = off.getContext('2d')!;
        ctx.drawImage(img, 0, 0, w, h);
        sourceCanvasRef.current = off;

        const imgData = ctx.getImageData(0, 0, w, h);
        const auto = detectTableCornersAuto(imgData.data, w, h);
        // Work out which pair of sides are the long rails from the 3D fit (not from how the
        // photo happens to be framed), so end-on photos don't come out turned 90 degrees.
        const oriented = isDemoPhotoRef.current
          ? null
          : solveTablePoseAutoOrient(
              auto.corners,
              w,
              h,
              tableSizeId,
              'cloth-edge',
              auto.longRailEdge
            );
        const startCorners = oriented?.corners ?? auto.corners;

        setPhotoSrc(off.toDataURL('image/jpeg', 0.92));
        setPhotoSize({ w, h });
        setCorners(startCorners);
        setAutoCornerConfidence(auto.confidence);

        // When automatic 4-corner detection succeeds cleanly, jump straight to Verify (with Adjust Corners 1 tap away!)
        if (auto.autoDetected && runWarpAndDetectOn(off, startCorners, sensitivity)) {
          setAlignReturnPhase('verify');
          setPhase('verify');
        } else {
          setAlignReturnPhase('capture');
          setPhase('align');
        }
        setIsProcessing(false);
      };
      img.onerror = () => {
        setImageError('Could not read that image file. Try a standard JPG/PNG/HEIC photo from your camera roll.');
        setIsProcessing(false);
      };
      img.src = url;
    },
    [runWarpAndDetectOn, sensitivity, tableSizeId]
  );

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImageError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        isDemoPhotoRef.current = false;
        loadPhotoFromUrl(reader.result);
      }
    };
    reader.onerror = () => {
      setImageError('Could not read that image file. Try a standard JPG/PNG/HEIC photo from your camera roll.');
      setIsProcessing(false);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleTryDemoPhoto = () => {
    // Runs genuine automatic 4-corner detection on the skewed demo photo (no hardcoded corners!)
    const demo = createDemoSkewedTablePhoto();
    isDemoPhotoRef.current = true;
    loadPhotoFromUrl(demo.dataUrl);
  };

  // Draw live 2.5x magnifying loupe while dragging a corner handle on mobile!
  useEffect(() => {
    if (activeCornerIdx === null || !sourceCanvasRef.current || !loupeCanvasRef.current) return;
    const pt = corners[activeCornerIdx];
    const lCanvas = loupeCanvasRef.current;
    const lCtx = lCanvas.getContext('2d');
    if (!lCtx) return;

    const size = lCanvas.width;
    const zoom = 2.6;
    const cropSize = size / zoom;

    lCtx.fillStyle = '#0e0d0b';
    lCtx.fillRect(0, 0, size, size);
    lCtx.drawImage(
      sourceCanvasRef.current,
      pt.x - cropSize / 2,
      pt.y - cropSize / 2,
      cropSize,
      cropSize,
      0,
      0,
      size,
      size
    );

    // Crisp crosshair
    lCtx.strokeStyle = 'rgba(52, 211, 153, 0.95)';
    lCtx.lineWidth = 1.5;
    lCtx.beginPath();
    lCtx.moveTo(size / 2 - 14, size / 2);
    lCtx.lineTo(size / 2 + 14, size / 2);
    lCtx.moveTo(size / 2, size / 2 - 14);
    lCtx.lineTo(size / 2, size / 2 + 14);
    lCtx.stroke();
    lCtx.beginPath();
    lCtx.arc(size / 2, size / 2, 4, 0, Math.PI * 2);
    lCtx.stroke();
  }, [activeCornerIdx, corners]);

  const clientToPhotoPt = (clientX: number, clientY: number): ImagePoint | null => {
    const el = alignContainerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { x: nx * photoSize.w, y: ny * photoSize.h };
  };

  // Internal warped 8x4 diamond grid lines projected onto the skewed photo quad!
  const previewGridLines = useMemo(() => {
    const unitRect: QuadCorners = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const H = computeHomography(unitRect, corners);
    if (!H) return [];
    const lines: Array<{ a: ImagePoint; b: ImagePoint; strong?: boolean }> = [];
    for (const d of [0.25, 0.5, 0.75]) {
      lines.push({
        a: applyHomography(H, { x: d, y: 0 }),
        b: applyHomography(H, { x: d, y: 1 }),
        strong: d === 0.5,
      });
    }
    lines.push({
      a: applyHomography(H, { x: 0, y: 0.5 }),
      b: applyHomography(H, { x: 1, y: 0.5 }),
      strong: true,
    });
    return lines;
  }, [corners]);

  const handleRotateCorners = () => {
    // Cycle TL -> TR -> BR -> BL so end-rail photos align cleanly with long axis
    setCorners(([tl, tr, br, bl]) => [bl, tl, tr, br]);
  };

  const handleResetAutoCorners = () => {
    const src = sourceCanvasRef.current;
    if (!src) return;
    const ctx = src.getContext('2d')!;
    const data = ctx.getImageData(0, 0, src.width, src.height);
    const auto = detectTableCornersAuto(data.data, src.width, src.height);
    const oriented = isDemoPhotoRef.current
      ? null
      : solveTablePoseAutoOrient(
          auto.corners,
          src.width,
          src.height,
          tableSizeId,
          'cloth-edge',
          auto.longRailEdge
        );
    setCorners(oriented?.corners ?? auto.corners);
    setAutoCornerConfidence(auto.confidence);
  };

  const handleWarpAndDetect = () => {
    const src = sourceCanvasRef.current;
    if (!src) return;
    setIsProcessing(true);

    requestAnimationFrame(() => {
      if (runWarpAndDetectOn(src, corners, sensitivity)) {
        setPhase('verify');
      }
      setIsProcessing(false);
    });
  };

  // Live re-run detection when user adjusts sensitivity slider
  const handleSensitivityChange = (nextVal: number) => {
    setSensitivity(nextVal);
    if (!warpedPixels) return;
    const pose = photoPoseRef.current;
    const src = sourceCanvasRef.current;
    let detected: DetectedBall[];
    if (pose && src) {
      const data = src.getContext('2d')!.getImageData(0, 0, src.width, src.height);
      detected = detectBallsInCameraFrame(data.data, src.width, src.height, pose, nextVal);
      // Re-square the flattened photo around the balls found now, so a ball the new setting
      // picked up is drawn round instead of as a smeared streak
      const shown = new Uint8ClampedArray(warpedPixels);
      squareUpWarpedPhoto(
        data.data,
        src.width,
        src.height,
        pose,
        shown,
        WARP_WIDTH,
        WARP_HEIGHT,
        detected
      );
      const wCanvas = document.createElement('canvas');
      wCanvas.width = WARP_WIDTH;
      wCanvas.height = WARP_HEIGHT;
      const wCtx = wCanvas.getContext('2d');
      if (wCtx) {
        wCtx.putImageData(new ImageData(shown, WARP_WIDTH, WARP_HEIGHT), 0, 0);
        setWarpedDataUrl(wCanvas.toDataURL('image/jpeg', 0.92));
      }
    } else {
      detected = detectBallsFromWarpedPixels(
        warpedPixels,
        WARP_WIDTH,
        WARP_HEIGHT,
        tableSizeId,
        nextVal
      );
    }
    setDetectedBalls(detected);
    setEditingBallId(null);
  };

  const handleAddBallOnWarpedClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (editingBallId) {
      setEditingBallId(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const u = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
    const v = Math.max(0.04, Math.min(0.96, (e.clientY - rect.top) / rect.height));
    const used = new Set(detectedBalls.map((b) => b.ballType));
    const nextType = isSnooker
      ? !used.has('cue')
        ? 'cue'
        : 'red'
      : selectableBallTypes.find((t) => !used.has(t)) ?? '1';

    const added: DetectedBall = {
      id: `manual-${nextType}-${Date.now()}`,
      ballType: nextType,
      u: Number(u.toFixed(4)),
      v: Number(v.toFixed(4)),
      confidence: 1,
      meanRgb: [240, 240, 240],
    };
    setDetectedBalls((prev) => [...prev, added]);
    setEditingBallId(added.id);
  };

  const handleChangeBallType = (ballId: string, nextType: BallType) => {
    setDetectedBalls((prev) => {
      const current = prev.find((b) => b.id === ballId);
      if (!current) return prev;
      // Every ball but a red is one of a kind: if another ball already carries the new type,
      // the two swap names instead of leaving two 7s on the table
      const holder =
        nextType !== 'red'
          ? prev.find((b) => b.id !== ballId && b.ballType === nextType)
          : undefined;
      return prev.map((b) =>
        b.id === ballId
          ? { ...b, ballType: nextType }
          : holder && b.id === holder.id
          ? { ...b, ballType: current.ballType }
          : b
      );
    });
    setEditingBallId(null);
  };

  const handleRemoveDetectedBall = (ballId: string) => {
    setDetectedBalls((prev) => prev.filter((b) => b.id !== ballId));
    setEditingBallId(null);
  };

  const handleConfirmImport = (openInShootMode = false) => {
    if (!warpedDataUrl) return;
    const balls: PlacedBall[] = detectedBalls.map((b) => ({
      id: b.id,
      ballType: b.ballType,
      u: b.u,
      v: b.v,
    }));
    onImport({
      balls,
      warpedPhotoUrl: warpedDataUrl,
      isDrillAfterShot: isDrillAfterShotMode,
      detectedClothColor: syncClothColor && detectedCloth ? detectedCloth : undefined,
      openInShootMode,
    });
    onClose();
  };

  const photoQuality = useMemo(
    () => assessPhotoQuality(autoCornerConfidence, corners, photoSize.w, photoSize.h),
    [autoCornerConfidence, corners, photoSize.h, photoSize.w]
  );

  const pickerPlatform = useMemo(() => detectPhotoPickerPlatform(), []);

  const handleBackFromAlign = useCallback(() => {
    if (alignReturnPhase === 'verify' && warpedDataUrl) {
      setPhase('verify');
    } else {
      setPhase('capture');
    }
  }, [alignReturnPhase, warpedDataUrl]);

  const handleHeaderBack = useCallback(() => {
    if (phase === 'align') {
      handleBackFromAlign();
      return;
    }
    if (phase === 'verify') {
      if (editingBallId) {
        setEditingBallId(null);
        return;
      }
      setPhase('capture');
    }
  }, [editingBallId, handleBackFromAlign, phase]);

  // Layered Android / browser Back navigation: step back inside the scanner
  // (ball picker -> verify / align -> import photo -> close) instead of exiting straight to main app!
  useBackDismiss(open, onClose, BACK_PRIORITY.fullView);
  useBackDismiss(
    open && phase === 'verify',
    () => setPhase('capture'),
    BACK_PRIORITY.fullViewPanel
  );
  useBackDismiss(
    open && phase === 'align',
    handleBackFromAlign,
    BACK_PRIORITY.fullViewPanel + 1
  );
  useBackDismiss(
    open && phase === 'verify' && editingBallId !== null,
    () => setEditingBallId(null),
    BACK_PRIORITY.fullViewPanel + 2
  );

  if (!open) return null;

  const editingBall = detectedBalls.find((b) => b.id === editingBallId) ?? null;
  const spec = TABLE_SIZES[tableSizeId];
  // The loupe sits in the top corner away from the dragged handle, so the finger never covers it
  const dragCorner = activeCornerIdx !== null ? corners[activeCornerIdx] : null;
  const loupeOnRight =
    dragCorner !== null &&
    dragCorner !== undefined &&
    dragCorner.x < (sourceCanvasRef.current?.width ?? 0) / 2;
  const verifyBallR = Math.max(9, ((spec.ballDiameterM / 2 / spec.bedWidthM) * WARP_WIDTH) * 1.15);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-sm p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label="Table Photo Scanner"
        className="w-full max-w-2xl max-h-[94dvh] rounded-3xl bg-zinc-950 border border-white/15 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Modal Header */}
        <div className="px-4 sm:px-5 py-3 border-b border-white/10 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {phase !== 'capture' && (
              <button
                type="button"
                onClick={handleHeaderBack}
                aria-label="Back step"
                className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center text-zinc-300 flex-shrink-0"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base font-semibold text-white truncate">
                  {isDrillAfterShotMode && activeDrillName
                    ? `Scan After-Shot · ${activeDrillName}`
                    : 'Scan Real Table Photo'}
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-bold text-emerald-300 uppercase flex-shrink-0">
                  {phase === 'capture' ? '1 / 3' : phase === 'align' ? '2 / 3' : '3 / 3'}
                </span>
              </div>
              <p className="text-[11px] text-zinc-400 leading-snug">
                {phase === 'capture' &&
                  'Snap or import from any angle — perspective flattens automatically'}
                {phase === 'align' &&
                  'Drag the 4 green handles to the corner pockets'}
                {phase === 'verify' &&
                  `${detectedBalls.length} balls detected · review numbers below or adjust corners`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close scanner"
            className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 flex items-center justify-center text-zinc-400 hover:text-white flex-shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Hidden Native Camera & Gallery Inputs (accept="image/*" without capture opens
            Photo Library on iOS and Android's native Photo Picker in Chrome) */}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
          onChange={handleFileSelected}
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
          onChange={handleFileSelected}
        />

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 space-y-3">
          {/* STEP 1: CAPTURE / UPLOAD */}
          {phase === 'capture' && (
            <div className="space-y-3">
              {imageError && (
                <div
                  data-testid="scanner-image-error"
                  className="rounded-2xl bg-rose-500/15 border border-rose-400/40 p-3 flex items-start gap-2.5 text-xs text-rose-100"
                >
                  <AlertTriangle className="w-4 h-4 text-rose-300 flex-shrink-0 mt-0.5" />
                  <span>{imageError}</span>
                </div>
              )}

              {isDrillAfterShotMode && activeDrillStep && (
                <div className="rounded-2xl bg-emerald-950/35 border border-emerald-500/30 p-3 text-xs text-emerald-100">
                  <div className="font-semibold text-emerald-300 mb-0.5">
                    Before / After Drill Grading Active
                  </div>
                  Shoot <strong>{activeDrillStep.label}</strong> on your real table, snap a quick
                  after-photo, and Tangent will measure how close your cue ball finished to the
                  target landing zone in inches &amp; ball-widths!
                </div>
              )}

              <div className="grid sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  data-testid="scanner-camera-btn"
                  onClick={() => cameraInputRef.current?.click()}
                  className="p-5 rounded-2xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/40 flex flex-col items-center justify-center gap-2 text-center transition-all"
                >
                  <div className="w-12 h-12 rounded-2xl bg-emerald-500 text-zinc-950 flex items-center justify-center shadow-lg">
                    <Camera className="w-6 h-6" />
                  </div>
                  <div className="text-sm font-bold text-white">Take Table Photo</div>
                  <div className="text-xs text-zinc-400">
                    Opens your phone&apos;s rear camera right at the table
                  </div>
                </button>

                <button
                  type="button"
                  data-testid="scanner-gallery-btn"
                  onClick={() => galleryInputRef.current?.click()}
                  className="p-5 rounded-2xl bg-sky-500/10 hover:bg-sky-500/20 border border-sky-400/35 hover:border-sky-300/60 flex flex-col items-center justify-center gap-2 text-center transition-all"
                >
                  <div className="w-12 h-12 rounded-2xl bg-sky-500/20 text-sky-300 flex items-center justify-center border border-sky-400/35 shadow-lg">
                    <ImageIcon className="w-6 h-6" />
                  </div>
                  <div className="text-sm font-bold text-white">
                    {pickerPlatform === 'ios'
                      ? 'Choose from Photo Library'
                      : pickerPlatform === 'android' || pickerPlatform === 'android-samsung'
                      ? 'Choose from Gallery / Photos'
                      : 'Import Existing Photo'}
                  </div>
                  <div className="text-xs text-zinc-300">
                    {pickerPlatform === 'ios'
                      ? 'Pick any table photo from your iPhone Photos & Albums'
                      : pickerPlatform === 'android-samsung'
                      ? 'Pick a table photo · tap Files (blue icon) for your visual gallery'
                      : pickerPlatform === 'android'
                      ? 'Opens your Android Photo Picker & Albums'
                      : 'Analyze any pool table picture from your device'}
                  </div>
                </button>
              </div>

              {pickerPlatform === 'android-samsung' && (
                <div className="rounded-xl bg-sky-500/10 border border-sky-400/25 px-3 py-2 text-[11px] text-sky-100/90 leading-snug">
                  <strong className="text-sky-200">Samsung Internet tip:</strong> In Android&apos;s
                  action sheet, tap <strong className="text-white">Files</strong> (blue folder icon)
                  to browse recent photos visually — or open Tangent in{' '}
                  <strong className="text-white">Chrome</strong> for Android&apos;s direct Photo
                  Picker.
                </div>
              )}

              <button
                type="button"
                data-testid="scanner-demo-btn"
                onClick={handleTryDemoPhoto}
                className="w-full py-3 px-4 rounded-2xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/35 flex items-center justify-center gap-2 text-xs sm:text-sm font-semibold text-sky-200 transition-colors"
              >
                <ImageIcon className="w-4 h-4 text-sky-300" />
                <span>Try it with a sample photo</span>
              </button>

              <div className="rounded-xl bg-zinc-900/70 border border-white/10 p-3 text-[11px] text-zinc-400 leading-relaxed">
                <strong className="text-zinc-200">Pro tip for best accuracy:</strong> Stand
                chest-high near the side rail (or end rail) with all 4 corner pockets visible.
                Works on any cloth color (green, blue, burgundy, grey) and 100% offline on-device.
              </div>
            </div>
          )}

          {/* STEP 2: 4-CORNER PERSPECTIVE ALIGNMENT */}
          {phase === 'align' && photoSrc && (
            <div className="space-y-3">
              {/* Photo Suitability Feedback Banner */}
              <div
                data-testid="scanner-photo-quality"
                className={`rounded-2xl border px-3 py-2 flex items-center justify-between gap-2 flex-wrap text-xs ${
                  photoQuality.tier === 'good'
                    ? 'bg-emerald-500/10 border-emerald-400/35 text-emerald-100'
                    : photoQuality.tier === 'fair'
                    ? 'bg-amber-500/12 border-amber-400/35 text-amber-100'
                    : 'bg-rose-500/12 border-rose-400/40 text-rose-100'
                }`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  {photoQuality.tier === 'good' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-300 flex-shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle
                      className={`w-4 h-4 flex-shrink-0 mt-0.5 ${
                        photoQuality.tier === 'fair' ? 'text-amber-300' : 'text-rose-300'
                      }`}
                    />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold">{photoQuality.label}</div>
                    <div className="text-[11px] opacity-85 leading-snug">{photoQuality.hint}</div>
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="scanner-choose-different-btn"
                  onClick={() => galleryInputRef.current?.click()}
                  className="h-7 px-2.5 rounded-lg bg-white/10 hover:bg-white/20 border border-white/15 text-[11px] font-semibold text-white whitespace-nowrap"
                >
                  Choose Different Photo
                </button>
              </div>

              <div className="relative flex justify-center">
                <div
                  ref={alignContainerRef}
                  className="relative w-full max-w-[600px] rounded-2xl overflow-hidden border border-white/15 select-none bg-black"
                  style={{
                    aspectRatio: `${photoSize.w} / ${photoSize.h}`,
                    touchAction: 'none',
                  }}
                >
                  <img
                    src={photoSrc}
                    alt="Captured table"
                    className="block w-full h-full object-contain pointer-events-none select-none"
                    draggable={false}
                  />

                  {/* Interactive Quadrilateral & Live Warped Diamond Preview Overlay */}
                  <svg
                    viewBox={`0 0 ${photoSize.w} ${photoSize.h}`}
                    className="absolute inset-0 w-full h-full"
                    style={{ touchAction: 'none' }}
                  >
                    {/* Shaded outside mask */}
                    <polygon
                      points={corners.map((p) => `${p.x},${p.y}`).join(' ')}
                      fill="rgba(16, 185, 129, 0.1)"
                      stroke="#34d399"
                      strokeWidth={Math.max(2.5, photoSize.w * 0.0032)}
                    />

                    {/* Projected internal center & quarter lines so alignment with side pockets is obvious */}
                    {previewGridLines.map((ln, idx) => (
                      <line
                        key={idx}
                        x1={ln.a.x}
                        y1={ln.a.y}
                        x2={ln.b.x}
                        y2={ln.b.y}
                        stroke={ln.strong ? 'rgba(56, 189, 248, 0.7)' : 'rgba(255, 255, 255, 0.35)'}
                        strokeWidth={ln.strong ? 2 : 1.3}
                        strokeDasharray="6 6"
                      />
                    ))}

                    {/* 4 Draggable Corner Handles */}
                    {corners.map((pt, idx) => {
                      const isActive = activeCornerIdx === idx;
                      const handleR = Math.max(16, photoSize.w * 0.022);
                      return (
                        <g
                          key={CORNER_LABELS[idx]}
                          transform={`translate(${pt.x}, ${pt.y})`}
                          style={{ cursor: 'grab' }}
                          onPointerDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setActiveCornerIdx(idx);
                            try {
                              e.currentTarget.setPointerCapture(e.pointerId);
                            } catch {
                              // ignore
                            }
                          }}
                          onPointerMove={(e) => {
                            if (activeCornerIdx !== idx) return;
                            e.preventDefault();
                            const nextPt = clientToPhotoPt(e.clientX, e.clientY);
                            if (!nextPt) return;
                            setCorners((prev) => {
                              const copy = [...prev] as QuadCorners;
                              copy[idx] = nextPt;
                              return copy;
                            });
                          }}
                          onPointerUp={(e) => {
                            if (activeCornerIdx !== idx) return;
                            try {
                              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                                e.currentTarget.releasePointerCapture(e.pointerId);
                              }
                            } catch {
                              // ignore
                            }
                            setActiveCornerIdx(null);
                          }}
                          onPointerCancel={() => setActiveCornerIdx(null)}
                        >
                          {/* Huge invisible touch hit area */}
                          <circle cx="0" cy="0" r={handleR * 2.1} fill="transparent" />
                          <circle
                            cx="0"
                            cy="0"
                            r={handleR}
                            fill={isActive ? '#34d399' : 'rgba(14, 13, 11, 0.85)'}
                            stroke="#34d399"
                            strokeWidth={3}
                          />
                          <text
                            x="0"
                            y="1"
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={handleR * 0.72}
                            fontWeight="800"
                            fill={isActive ? '#0e0d0b' : '#34d399'}
                          >
                            {CORNER_LABELS[idx]}
                          </text>
                        </g>
                      );
                    })}
                  </svg>

                  {/* 2.5x Magnifying Loupe (top-left corner while dragging so finger never obscures pocket!) */}
                  {activeCornerIdx !== null && (
                    <div
                      className={`absolute top-2.5 ${
                        loupeOnRight ? 'right-2.5' : 'left-2.5'
                      } z-20 rounded-2xl overflow-hidden border-2 border-emerald-400 shadow-2xl pointer-events-none bg-black`}
                    >
                      <canvas ref={loupeCanvasRef} width={104} height={104} className="block" />
                      <div className="text-[10px] font-bold text-center bg-zinc-950/90 text-emerald-300 py-0.5">
                        Corner {CORNER_LABELS[activeCornerIdx]}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: VERIFY & 1-TAP BALL CORRECTION */}
          {phase === 'verify' && warpedDataUrl && (
            <div className="space-y-2.5">
              {/* Compact Photo Quality + Auto-Corner & Cloth Sync Bar */}
              <div
                data-testid="scanner-photo-quality"
                className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 flex-wrap text-xs ${
                  photoQuality.tier === 'good'
                    ? 'bg-emerald-500/10 border-emerald-400/35 text-emerald-100'
                    : photoQuality.tier === 'fair'
                    ? 'bg-amber-500/12 border-amber-400/35 text-amber-100'
                    : 'bg-rose-500/12 border-rose-400/40 text-rose-100'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {photoQuality.tier === 'good' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-300 flex-shrink-0" />
                  ) : (
                    <AlertTriangle
                      className={`w-4 h-4 flex-shrink-0 ${
                        photoQuality.tier === 'fair' ? 'text-amber-300' : 'text-rose-300'
                      }`}
                    />
                  )}
                  <span className="font-semibold truncate">{photoQuality.label}</span>
                  <span className="px-1.5 py-0.5 rounded-full bg-black/25 border border-white/10 text-[10.5px] font-semibold whitespace-nowrap flex-shrink-0">
                    {Math.round(autoCornerConfidence * 100)}%
                  </span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    data-testid="scanner-adjust-corners-btn"
                    onClick={() => {
                      setAlignReturnPhase('verify');
                      setPhase('align');
                    }}
                    className="h-7 px-2.5 rounded-lg bg-white/8 hover:bg-white/15 border border-white/12 text-[11px] font-semibold text-zinc-100 flex items-center gap-1 whitespace-nowrap"
                  >
                    <Crop className="w-3 h-3 text-emerald-300" />
                    <span>Adjust Corners</span>
                  </button>
                  <button
                    type="button"
                    data-testid="scanner-choose-different-btn"
                    onClick={() => galleryInputRef.current?.click()}
                    className="h-7 px-2.5 rounded-lg bg-white/8 hover:bg-white/15 border border-white/12 text-[11px] font-semibold text-zinc-100 flex items-center gap-1 whitespace-nowrap"
                  >
                    <ImageIcon className="w-3 h-3 text-sky-300" />
                    <span>Change Photo</span>
                  </button>
                </div>
              </div>

              <div className="relative rounded-2xl overflow-hidden border border-white/15 bg-black">
                <img
                  src={warpedDataUrl}
                  alt="Perspective-corrected overhead table"
                  className="block w-full h-auto pointer-events-none select-none"
                  draggable={false}
                />

                {/* Detected Virtual Balls Overlaid 1:1 on Real Overhead Felt */}
                <svg
                  viewBox={`0 0 ${WARP_WIDTH} ${WARP_HEIGHT}`}
                  className="absolute inset-0 w-full h-full cursor-crosshair"
                  onClick={handleAddBallOnWarpedClick}
                >
                  {detectedBalls.map((b) => {
                    const cx = b.u * WARP_WIDTH;
                    const cy = b.v * WARP_HEIGHT;
                    const isEditing = editingBallId === b.id;
                    return (
                      <g
                        key={b.id}
                        transform={`translate(${cx}, ${cy})`}
                        opacity={overlayOpacity}
                        style={{ cursor: 'pointer' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingBallId(isEditing ? null : b.id);
                        }}
                      >
                        <circle
                          cx="0"
                          cy="0"
                          r={verifyBallR + 6}
                          fill="transparent"
                          stroke={isEditing ? '#38bdf8' : 'rgba(52, 211, 153, 0.75)'}
                          strokeWidth={isEditing ? 3 : 1.8}
                          strokeDasharray={isEditing ? undefined : '4 3'}
                        />
                        <Ball
                          ballType={b.ballType}
                          radius={verifyBallR}
                          ballStyle={ballStyleId}
                          showShadow={false}
                        />
                      </g>
                    );
                  })}
                </svg>
              </div>

              {/* Tap-balls helper directly under the warped preview so it is never clipped behind the footer */}
              <div className="text-[11px] text-zinc-300/90 flex items-start gap-1.5 leading-snug px-0.5">
                <Plus className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0 mt-0.5" />
                <span>Tap any ball to rename or remove · Tap empty felt to add a missed ball</span>
              </div>

              {/* 1-Tap Ball Number Switcher / Deleter */}
              {editingBall ? (
                <div className="rounded-2xl bg-zinc-900 border border-sky-400/40 p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-sky-200">
                      Swap ball type (currently {editingBall.ballType === 'cue' ? 'Cue' : `#${editingBall.ballType}`})
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveDetectedBall(editingBall.id)}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-xs font-semibold"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Remove
                    </button>
                  </div>
                  <div className="flex items-center gap-1 flex-wrap">
                    {selectableBallTypes.map((bt) => (
                      <button
                        key={bt}
                        type="button"
                        onClick={() => handleChangeBallType(editingBall.id, bt)}
                        className={`w-9 h-9 rounded-xl flex items-center justify-center border transition-all ${
                          editingBall.ballType === bt
                            ? 'bg-emerald-500/25 border-emerald-400 scale-105'
                            : 'bg-zinc-950/70 border-white/10 hover:border-white/30'
                        }`}
                      >
                        <svg width="28" height="28" viewBox="-15 -15 30 30">
                          <Ball ballType={bt} radius={13} ballStyle={ballStyleId} showShadow={false} />
                        </svg>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="grid sm:grid-cols-2 gap-2.5 rounded-2xl bg-zinc-900/80 border border-white/10 p-2.5">
                  <label className="space-y-1 text-xs">
                    <div className="flex justify-between text-zinc-400">
                      <span>Detection Sensitivity</span>
                      <span className="text-zinc-200 font-medium">
                        {sensitivity < 0.35 ? 'Strict' : sensitivity > 0.65 ? 'Sensitive' : 'Balanced'}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={0.9}
                      step={0.05}
                      value={sensitivity}
                      onChange={(e) => handleSensitivityChange(parseFloat(e.target.value))}
                      className="w-full accent-emerald-400"
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <div className="flex justify-between text-zinc-400">
                      <span>Virtual Ball Overlay</span>
                      <span className="text-zinc-200 font-medium">{Math.round(overlayOpacity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={overlayOpacity}
                      onChange={(e) => setOverlayOpacity(parseFloat(e.target.value))}
                      className="w-full accent-sky-400"
                    />
                  </label>

                  {detectedCloth && (
                    <label className="sm:col-span-2 flex items-center gap-2 text-xs text-zinc-300 cursor-pointer pt-0.5">
                      <input
                        type="checkbox"
                        checked={syncClothColor}
                        onChange={(e) => setSyncClothColor(e.target.checked)}
                        className="accent-emerald-500 w-3.5 h-3.5"
                      />
                      <span
                        className="w-3 h-3 rounded-full border border-white/30 inline-block flex-shrink-0"
                        style={{ backgroundColor: CLOTH_COLORS[detectedCloth].swatch }}
                      />
                      <span>Match {CLOTH_COLORS[detectedCloth].label} cloth</span>
                    </label>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Pinned Always-Visible Action Footer (never hidden below the scroll fold on mobile!) */}
        {phase === 'align' && photoSrc && (
          <div className="flex-shrink-0 border-t border-white/10 bg-zinc-950/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleRotateCorners}
                className="h-9 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-xs font-medium text-zinc-200 flex items-center gap-1.5"
              >
                <RotateCw className="w-3.5 h-3.5" />
                Rotate 90°
              </button>
              <button
                type="button"
                onClick={handleResetAutoCorners}
                className="h-9 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-xs font-medium text-zinc-300"
              >
                Auto-Detect
              </button>
            </div>
            <button
              type="button"
              data-testid="scanner-warp-btn"
              disabled={isProcessing}
              onClick={handleWarpAndDetect}
              className="h-10 px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-sm font-bold flex items-center gap-1.5 shadow-lg transition-colors"
            >
              <ScanLine className="w-4 h-4" />
              <span>{isProcessing ? 'Warping...' : 'Flatten & Detect Balls'}</span>
            </button>
          </div>
        )}

        {phase === 'verify' && warpedDataUrl && (
          <div className="flex-shrink-0 border-t border-white/10 bg-zinc-950/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {isDrillAfterShotMode ? (
              <button
                type="button"
                data-testid="scanner-import-btn"
                onClick={() => handleConfirmImport(false)}
                className="w-full h-11 px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-sm font-extrabold flex items-center justify-center gap-1.5 shadow-lg transition-all"
              >
                <Check className="w-4 h-4 stroke-[2.5]" />
                <span>Grade Shot &amp; Crossfade</span>
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="scanner-import-btn"
                  onClick={() => handleConfirmImport(false)}
                  className="h-11 px-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-zinc-100 text-sm font-bold flex items-center justify-center gap-1.5 transition-all"
                >
                  <Check className="w-4 h-4 stroke-[2.5]" />
                  <span>Import Diagram</span>
                </button>
                <button
                  type="button"
                  data-testid="scanner-map-shoot-btn"
                  onClick={() => handleConfirmImport(true)}
                  className="h-11 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-sm font-extrabold flex items-center justify-center gap-1.5 shadow-lg transition-all"
                >
                  <CueIcon className="w-4 h-4 stroke-[2.5]" />
                  <span>Map &amp; Shoot</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
