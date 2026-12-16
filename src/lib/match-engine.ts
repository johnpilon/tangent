import type {
  BallType,
  CueTipState,
  FeltPoint,
  Game,
  PlacedBall,
  ShotFrame,
  ShotSimulationResult,
  TableSizeId,
} from '@/types/tangent';
import {
  generateEightBallRack,
  generateNineBallRack,
  generateSnookerRack,
  generateTenBallRack,
  resolveBallPlaceFelt,
  sanitizeAllBalls,
} from './ball-placement';
import { ballName, groupOf } from './game';
import { SNOOKER_SPOTS, SPOTS, TABLE_ARTWORK } from './table-spec';

export type MatchGame = '8-ball' | '9-ball' | '10-ball' | 'snooker';
export type MatchModeType = '2p' | 'solo';
export type CallPocketRule = 'eight-only' | 'all-shots';
export type BallInHandMode = 'none' | 'kitchen' | 'anywhere';
export type SnookerTarget =
  | 'red'
  | 'color'
  | 'yellow'
  | 'green'
  | 'brown'
  | 'blue'
  | 'pink'
  | 'black';

export interface MatchPlayer {
  name: string;
  framesWon: number;
  /** Assigned ball group in 8-Ball ('solid' | 'stripe' | null when open) */
  group: 'solid' | 'stripe' | null;
  /** Frame points (Snooker) or rack balls potted (Pool) */
  points: number;
  ballsPotted: number;
  fouls: number;
  /** Consecutive balls potted in this visit (Pool) or current break points (Snooker) */
  currentRun: number;
  /** Best single-visit run (Pool) or high break (Snooker) in the match */
  bestRun: number;
}

export interface MatchConfig {
  game: MatchGame;
  mode: MatchModeType;
  tableSizeId: TableSizeId;
  /** 0 = endless / open match, otherwise first player to reach this many frames wins */
  raceTo: number;
  callPocket: CallPocketRule;
  /** 0 = no shot clock, or seconds per shot */
  shotClockSec: 0 | 30 | 45;
  /** Automatically record every shot as a replayable & rewindable snapshot */
  recordShots: boolean;
  playerNames: [string, string];
}

export interface MatchBoardState {
  rackNumber: number;
  breakerIndex: 0 | 1;
  activePlayerIndex: 0 | 1;
  players: [MatchPlayer, MatchPlayer];
  balls: PlacedBall[];
  isBreakShot: boolean;
  tableOpen: boolean;
  ballInHand: BallInHandMode;
  calledPocketId: string | null;
  snookerTarget: SnookerTarget;
  frameWinner: 0 | 1 | null;
  frameEndReason: string | null;
  matchWinner: 0 | 1 | null;
  shotsInRack: number;
}

export type BannerTone = 'neutral' | 'good' | 'gold' | 'foul' | 'win';

export interface MatchBanner {
  headline: string;
  detail: string;
  tone: BannerTone;
}

export interface MatchShotSnapshot {
  id: string;
  index: number;
  rackNumber: number;
  shooterIndex: 0 | 1;
  shooterName: string;
  beforeBalls: PlacedBall[];
  afterBalls: PlacedBall[];
  aimTargetFelt: FeltPoint;
  cueTip: CueTipState;
  calledPocketId: string | null;
  pocketed: BallType[];
  foul: string | null;
  banner: MatchBanner;
  stateBefore: MatchBoardState;
  stateAfter: MatchBoardState;
  timestamp: number;
}

export interface MatchSession {
  id: string;
  config: MatchConfig;
  state: MatchBoardState;
  shots: MatchShotSnapshot[];
  lastBanner: MatchBanner | null;
  startedAt: number;
}

export const MATCH_STORAGE_KEY = 'tangent:active-match:v1';

const SNOOKER_POINTS: Record<string, number> = {
  red: 1,
  yellow: 2,
  green: 3,
  brown: 4,
  blue: 5,
  pink: 6,
  black: 7,
};

const SNOOKER_CLEARANCE_ORDER: readonly Exclude<SnookerTarget, 'red' | 'color'>[] = [
  'yellow',
  'green',
  'brown',
  'blue',
  'pink',
  'black',
];

const SOLIDS: readonly BallType[] = ['1', '2', '3', '4', '5', '6', '7'];
const STRIPES: readonly BallType[] = ['9', '10', '11', '12', '13', '14', '15'];

export function toMatchGame(game: Game): MatchGame {
  return game === 'custom' ? '8-ball' : game;
}

export function pocketLabel(pocketId: string | null): string {
  if (!pocketId) return 'pocket';
  return TABLE_ARTWORK.pockets.find((p) => p.id === pocketId)?.label ?? pocketId;
}

export function rackForMatch(game: MatchGame, tableSizeId: TableSizeId): PlacedBall[] {
  if (game === 'snooker') return generateSnookerRack();
  const poolSize: TableSizeId = tableSizeId === '12ft-snooker' ? '8ft' : tableSizeId;
  if (game === '9-ball') return generateNineBallRack(poolSize);
  if (game === '10-ball') return generateTenBallRack(poolSize);
  return generateEightBallRack(poolSize);
}

export function createMatchPlayer(name: string): MatchPlayer {
  return {
    name,
    framesWon: 0,
    group: null,
    points: 0,
    ballsPotted: 0,
    fouls: 0,
    currentRun: 0,
    bestRun: 0,
  };
}

export function createMatchSession(config: MatchConfig): MatchSession {
  const effectiveSize: TableSizeId =
    config.game === 'snooker'
      ? '12ft-snooker'
      : config.tableSizeId === '12ft-snooker'
        ? '8ft'
        : config.tableSizeId;
  const normalizedConfig: MatchConfig = {
    ...config,
    tableSizeId: effectiveSize,
    playerNames: [
      config.playerNames[0].trim() || (config.mode === 'solo' ? 'You' : 'Player 1'),
      config.playerNames[1].trim() || 'Player 2',
    ],
  };
  const balls = rackForMatch(normalizedConfig.game, effectiveSize);
  const state: MatchBoardState = {
    rackNumber: 1,
    breakerIndex: 0,
    activePlayerIndex: 0,
    players: [
      createMatchPlayer(normalizedConfig.playerNames[0]),
      createMatchPlayer(normalizedConfig.playerNames[1]),
    ],
    balls,
    isBreakShot: true,
    tableOpen: normalizedConfig.game === '8-ball',
    ballInHand: 'kitchen',
    calledPocketId: null,
    snookerTarget: 'red',
    frameWinner: null,
    frameEndReason: null,
    matchWinner: null,
    shotsInRack: 0,
  };
  return {
    id: `match-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    config: normalizedConfig,
    state,
    shots: [],
    lastBanner: {
      headline: `${normalizedConfig.game.toUpperCase()} · RACK 1`,
      detail: `${state.players[0].name} to break`,
      tone: 'gold',
    },
    startedAt: Date.now(),
  };
}

export function startNextRack(session: MatchSession): MatchSession {
  const { config, state } = session;
  const nextBreaker: 0 | 1 = config.mode === '2p' ? (state.breakerIndex === 0 ? 1 : 0) : 0;
  const balls = rackForMatch(config.game, config.tableSizeId);
  const players: [MatchPlayer, MatchPlayer] = [
    { ...state.players[0], group: null, points: 0, currentRun: 0 },
    { ...state.players[1], group: null, points: 0, currentRun: 0 },
  ];
  const nextState: MatchBoardState = {
    rackNumber: state.rackNumber + 1,
    breakerIndex: nextBreaker,
    activePlayerIndex: nextBreaker,
    players,
    balls,
    isBreakShot: true,
    tableOpen: config.game === '8-ball',
    ballInHand: 'kitchen',
    calledPocketId: null,
    snookerTarget: 'red',
    frameWinner: null,
    frameEndReason: null,
    matchWinner: null,
    shotsInRack: 0,
  };
  return {
    ...session,
    state: nextState,
    lastBanner: {
      headline: `RACK ${nextState.rackNumber}`,
      detail: `${players[nextBreaker].name} to break`,
      tone: 'gold',
    },
  };
}

export function remainingGroupBalls(
  balls: readonly PlacedBall[],
  group: 'solid' | 'stripe'
): BallType[] {
  const want = group === 'solid' ? SOLIDS : STRIPES;
  const present = new Set(balls.map((b) => b.ballType));
  return want.filter((t) => present.has(t));
}

export function lowestNumberedBall(balls: readonly PlacedBall[]): BallType | null {
  let lowest = Infinity;
  let result: BallType | null = null;
  for (const b of balls) {
    if (b.ballType === 'cue') continue;
    const n = Number(b.ballType);
    if (Number.isFinite(n) && n > 0 && n < lowest) {
      lowest = n;
      result = b.ballType;
    }
  }
  return result;
}

export function getTargetBallTypes(state: MatchBoardState, config: MatchConfig): BallType[] {
  if (state.frameWinner !== null) return [];
  if (config.game === '8-ball') {
    const active = state.players[state.activePlayerIndex];
    if (state.isBreakShot || state.tableOpen || !active.group) {
      const openBalls = state.balls
        .map((b) => b.ballType)
        .filter((t) => t !== 'cue' && t !== '8');
      return openBalls.length > 0 ? openBalls : ['8'];
    }
    const rem = remainingGroupBalls(state.balls, active.group);
    return rem.length > 0 ? rem : ['8'];
  }
  if (config.game === '9-ball' || config.game === '10-ball') {
    const low = lowestNumberedBall(state.balls);
    return low ? [low] : [];
  }
  // Snooker
  if (state.snookerTarget === 'red') return ['red'];
  if (state.snookerTarget === 'color') {
    const present = new Set(state.balls.map((b) => b.ballType));
    return SNOOKER_CLEARANCE_ORDER.filter((c) => present.has(c));
  }
  return [state.snookerTarget];
}

export function isShootingEightBall(state: MatchBoardState, config: MatchConfig): boolean {
  if (config.game !== '8-ball' || state.isBreakShot || state.tableOpen) return false;
  const active = state.players[state.activePlayerIndex];
  if (!active.group) return false;
  return remainingGroupBalls(state.balls, active.group).length === 0;
}

export function needsPocketCall(state: MatchBoardState, config: MatchConfig): boolean {
  if (state.frameWinner !== null || state.isBreakShot || config.game === 'snooker') return false;
  if (config.callPocket === 'all-shots') return true;
  if (config.game === '8-ball') return isShootingEightBall(state, config);
  if (config.game === '10-ball') return lowestNumberedBall(state.balls) === '10';
  return false;
}

function respotBall(
  balls: PlacedBall[],
  ballType: BallType,
  preferred: FeltPoint,
  tableSizeId: TableSizeId
): PlacedBall[] {
  const without = balls.filter((b) => b.ballType !== ballType);
  const spot = resolveBallPlaceFelt(preferred, without, tableSizeId);
  if (!spot) return without;
  return [
    ...without,
    {
      id: `${ballType}-respot-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      ballType,
      u: spot.u,
      v: spot.v,
    },
  ];
}

function nextSnookerClearanceTarget(balls: readonly PlacedBall[]): SnookerTarget | null {
  const present = new Set(balls.map((b) => b.ballType));
  for (const color of SNOOKER_CLEARANCE_ORDER) {
    if (present.has(color)) return color;
  }
  return null;
}

function cloneBoardState(state: MatchBoardState): MatchBoardState {
  return {
    ...state,
    players: [{ ...state.players[0] }, { ...state.players[1] }],
    balls: state.balls.map((b) => ({ ...b })),
  };
}

function applyFrameVictory(
  next: MatchBoardState,
  config: MatchConfig,
  winner: 0 | 1,
  reason: string
): MatchBanner {
  next.frameWinner = winner;
  next.frameEndReason = reason;
  next.ballInHand = 'none';
  next.calledPocketId = null;
  next.players[winner].framesWon += 1;
  if (config.raceTo > 0 && (config.mode === '2p' || winner === 0) && next.players[winner].framesWon >= config.raceTo) {
    next.matchWinner = winner;
    return {
      headline: `${next.players[winner].name.toUpperCase()} WINS MATCH!`,
      detail: `${reason} · Final ${next.players[0].framesWon}–${next.players[1].framesWon}`,
      tone: 'win',
    };
  }
  return {
    headline:
      config.mode === 'solo' && winner === 1
        ? 'RACK LOST'
        : `${next.players[winner].name.toUpperCase()} WINS RACK ${next.rackNumber}`,
    detail: reason,
    tone: config.mode === 'solo' && winner === 1 ? 'foul' : 'win',
  };
}

/**
 * Evaluate a completed physics simulation against official game rules and advance the match state.
 * Also automatically records a replayable / rewindable snapshot when recording is enabled.
 */
export function resolveMatchShot(
  session: MatchSession,
  sim: ShotSimulationResult,
  aimTargetFelt: FeltPoint,
  cueTip: CueTipState
): MatchSession {
  const { config, state } = session;
  if (state.frameWinner !== null) return session;

  const stateBefore = cloneBoardState(state);
  const next = cloneBoardState(state);
  next.shotsInRack += 1;
  next.calledPocketId = null;

  const shooterIdx = state.activePlayerIndex;
  const oppIdx: 0 | 1 = shooterIdx === 0 ? 1 : 0;
  const nextTurnIdx: 0 | 1 = config.mode === '2p' ? oppIdx : 0;
  const shooter = next.players[shooterIdx];
  const opponent = next.players[oppIdx];

  let settled = sanitizeAllBalls(sim.finalBalls, config.tableSizeId);
  const pottedObj = sim.pocketed.filter((p) => p.ballType !== 'cue');
  const firstHit = sim.firstContactBallType ?? null;
  let foul: string | null = null;
  let banner: MatchBanner;

  const ensureCueBall = (kitchenPreferred = true) => {
    const hasCue = settled.some((b) => b.ballType === 'cue');
    if (hasCue) return;
    const spot: FeltPoint =
      config.game === 'snooker'
        ? { u: SNOOKER_SPOTS.baulkU - 0.055, v: 0.5 }
        : kitchenPreferred
          ? SPOTS.headSpot
          : { u: 0.25, v: 0.5 };
    settled = respotBall(settled, 'cue', spot, config.tableSizeId);
  };

  if (config.game === '8-ball') {
    const pottedEight = pottedObj.find((p) => p.ballType === '8');
    const shootingEight = isShootingEightBall(state, config);

    if (state.isBreakShot) {
      next.isBreakShot = false;
      next.tableOpen = true;
      const nonEightPotted = pottedObj.filter((p) => p.ballType !== '8');

      if (sim.scratched) foul = 'Scratch on break';
      else if (sim.jumpedOffTable) foul = 'Ball jumped off table';
      else if (!firstHit) foul = 'Missed the rack';
      else if (pottedObj.length === 0 && (sim.breakRailBallCount ?? 0) < 4) {
        foul = 'Illegal break (< 4 rails)';
      }

      if (pottedEight) {
        settled = respotBall(settled, '8', SPOTS.footSpot, config.tableSizeId);
      }

      if (foul) {
        shooter.fouls += 1;
        shooter.currentRun = 0;
        ensureCueBall(true);
        next.activePlayerIndex = nextTurnIdx;
        next.ballInHand = 'kitchen';
        banner = {
          headline: `FOUL · ${foul.toUpperCase()}`,
          detail:
            config.mode === '2p'
              ? `${opponent.name} gets Ball in Hand behind the line`
              : 'Ball in Hand behind the line',
          tone: 'foul',
        };
      } else if (pottedObj.length > 0) {
        shooter.ballsPotted += nonEightPotted.length;
        shooter.points += nonEightPotted.length;
        shooter.currentRun += nonEightPotted.length;
        shooter.bestRun = Math.max(shooter.bestRun, shooter.currentRun);
        next.ballInHand = 'none';
        banner = {
          headline: pottedEight ? '8-BALL ON BREAK · RESPOTTED' : 'SOLID BREAK!',
          detail: `${shooter.name} keeps shooting · Table is open`,
          tone: 'good',
        };
      } else {
        shooter.currentRun = 0;
        next.activePlayerIndex = nextTurnIdx;
        next.ballInHand = 'none';
        banner = {
          headline: 'OPEN TABLE',
          detail:
            config.mode === '2p'
              ? `${opponent.name}'s turn · Solids or Stripes open`
              : 'Table is open · Sink any solid or stripe',
          tone: 'neutral',
        };
      }
    } else {
      // Standard 8-Ball shot
      if (sim.scratched) {
        foul = 'Scratch';
      } else if (sim.jumpedOffTable) {
        foul = 'Ball off table';
      } else if (!firstHit) {
        foul = 'No ball hit';
      } else if (state.tableOpen) {
        if (firstHit === '8') foul = 'Hit 8-ball first on open table';
      } else if (shootingEight) {
        if (firstHit !== '8') foul = 'Must hit 8-ball first';
      } else if (shooter.group && groupOf(firstHit) !== shooter.group) {
        foul =
          firstHit === '8'
            ? 'Hit 8-ball early'
            : `Hit ${shooter.group === 'solid' ? 'stripe' : 'solid'} first`;
      }

      if (!foul && pottedObj.length === 0 && !sim.railAfterContact) {
        foul = 'No rail after contact';
      }

      if (pottedEight) {
        ensureCueBall(false);
        if (!shootingEight) {
          shooter.fouls += 1;
          shooter.currentRun = 0;
          banner = applyFrameVictory(next, config, oppIdx, `${shooter.name} pocketed the 8-ball early`);
        } else if (foul) {
          shooter.fouls += 1;
          shooter.currentRun = 0;
          banner = applyFrameVictory(next, config, oppIdx, `${foul} on the 8-ball`);
        } else if (state.calledPocketId && pottedEight.pocketId !== state.calledPocketId) {
          shooter.currentRun = 0;
          banner = applyFrameVictory(
            next,
            config,
            oppIdx,
            `8-ball fell in ${pocketLabel(pottedEight.pocketId)} instead of ${pocketLabel(state.calledPocketId)}`
          );
        } else {
          shooter.ballsPotted += 1;
          shooter.points += 1;
          shooter.currentRun += 1;
          shooter.bestRun = Math.max(shooter.bestRun, shooter.currentRun);
          banner = applyFrameVictory(
            next,
            config,
            shooterIdx,
            `8-ball pocketed cleanly in ${pocketLabel(pottedEight.pocketId)}`
          );
        }
      } else if (foul) {
        shooter.fouls += 1;
        shooter.currentRun = 0;
        ensureCueBall(false);
        next.activePlayerIndex = nextTurnIdx;
        next.ballInHand = 'anywhere';
        banner = {
          headline: `FOUL · ${foul.toUpperCase()}`,
          detail:
            config.mode === '2p'
              ? `${opponent.name} gets Ball in Hand`
              : 'Ball in Hand — drag cue ball anywhere',
          tone: 'foul',
        };
      } else {
        // Legal non-8-ball shot
        const matchCalled = (p: { pocketId: string }) =>
          config.callPocket !== 'all-shots' || !state.calledPocketId || p.pocketId === state.calledPocketId;

        if (state.tableOpen) {
          const legalOpen = pottedObj.filter(
            (p) => (groupOf(p.ballType) === 'solid' || groupOf(p.ballType) === 'stripe') && matchCalled(p)
          );
          if (legalOpen.length > 0) {
            const assigned = groupOf(legalOpen[0].ballType) as 'solid' | 'stripe';
            shooter.group = assigned;
            opponent.group = assigned === 'solid' ? 'stripe' : 'solid';
            next.tableOpen = false;
            shooter.ballsPotted += legalOpen.length;
            shooter.points += legalOpen.length;
            shooter.currentRun += legalOpen.length;
            shooter.bestRun = Math.max(shooter.bestRun, shooter.currentRun);
            next.ballInHand = 'none';
            const cleared = remainingGroupBalls(settled, assigned).length === 0;
            banner = {
              headline: cleared
                ? 'ON THE 8-BALL!'
                : `${shooter.name.toUpperCase()} IS ${assigned === 'solid' ? 'SOLIDS' : 'STRIPES'}`,
              detail: cleared
                ? 'Group cleared — call a pocket for the 8-ball'
                : `${assigned === 'solid' ? 'Solids (1–7)' : 'Stripes (9–15)'} · continue turn`,
              tone: 'gold',
            };
          } else {
            shooter.currentRun = 0;
            next.activePlayerIndex = nextTurnIdx;
            next.ballInHand = 'none';
            banner = {
              headline: config.mode === '2p' ? `${opponent.name.toUpperCase()}'S TURN` : 'OPEN TABLE',
              detail:
                pottedObj.length > 0
                  ? 'Not in called pocket · turn passes'
                  : 'Table remains open',
              tone: 'neutral',
            };
          }
        } else {
          const ownPots = pottedObj.filter(
            (p) => shooter.group && groupOf(p.ballType) === shooter.group && matchCalled(p)
          );
          if (ownPots.length > 0) {
            shooter.ballsPotted += ownPots.length;
            shooter.points += ownPots.length;
            shooter.currentRun += ownPots.length;
            shooter.bestRun = Math.max(shooter.bestRun, shooter.currentRun);
            next.ballInHand = 'none';
            const onEight =
              shooter.group !== null && remainingGroupBalls(settled, shooter.group).length === 0;
            banner = {
              headline: onEight
                ? 'ON THE 8-BALL!'
                : shooter.currentRun >= 3
                  ? `RUN OF ${shooter.currentRun}!`
                  : `NICE SHOT · ${ownPots.map((p) => p.ballType).join(', ')}`,
              detail: onEight
                ? 'Call a pocket and sink the 8-ball to win'
                : `${shooter.name} keeps shooting`,
              tone: onEight ? 'gold' : 'good',
            };
          } else {
            shooter.currentRun = 0;
            next.activePlayerIndex = nextTurnIdx;
            next.ballInHand = 'none';
            banner = {
              headline: config.mode === '2p' ? `${opponent.name.toUpperCase()}'S TURN` : 'NEXT SHOT',
              detail:
                pottedObj.length > 0 && config.callPocket === 'all-shots'
                  ? 'Not in called pocket · turn passes'
                  : 'No group ball pocketed',
              tone: 'neutral',
            };
          }
        }
      }
    }
  } else if (config.game === '9-ball' || config.game === '10-ball') {
    const moneyBall: BallType = config.game === '9-ball' ? '9' : '10';
    const lowest = lowestNumberedBall(state.balls);
    const pottedMoney = pottedObj.find((p) => p.ballType === moneyBall);
    const wasBreak = state.isBreakShot;
    next.isBreakShot = false;

    if (sim.scratched) foul = 'Scratch';
    else if (sim.jumpedOffTable) foul = 'Ball off table';
    else if (!firstHit) foul = 'No ball hit';
    else if (lowest && firstHit !== lowest) foul = `Must hit ${ballName(lowest)} first`;
    else if (wasBreak && pottedObj.length === 0 && (sim.breakRailBallCount ?? 0) < 3) {
      foul = 'Illegal break (< 3 rails)';
    } else if (!wasBreak && pottedObj.length === 0 && !sim.railAfterContact) {
      foul = 'No rail after contact';
    }

    if (foul) {
      shooter.fouls += 1;
      shooter.currentRun = 0;
      if (pottedMoney) {
        settled = respotBall(settled, moneyBall, SPOTS.footSpot, config.tableSizeId);
      }
      ensureCueBall(false);
      next.activePlayerIndex = nextTurnIdx;
      next.ballInHand = 'anywhere';
      banner = {
        headline: `FOUL · ${foul.toUpperCase()}`,
        detail: pottedMoney
          ? `${moneyBall}-ball respotted · Ball in Hand`
          : config.mode === '2p'
            ? `${opponent.name} gets Ball in Hand`
            : 'Ball in Hand — drag cue ball anywhere',
        tone: 'foul',
      };
    } else if (pottedMoney) {
      const mustCallMoney =
        !wasBreak &&
        (config.callPocket === 'all-shots' || (config.game === '10-ball' && lowest === '10'));
      if (mustCallMoney && state.calledPocketId && pottedMoney.pocketId !== state.calledPocketId) {
        settled = respotBall(settled, moneyBall, SPOTS.footSpot, config.tableSizeId);
        shooter.currentRun = 0;
        next.activePlayerIndex = nextTurnIdx;
        next.ballInHand = 'none';
        banner = {
          headline: `${moneyBall}-BALL WRONG POCKET`,
          detail: `${moneyBall}-ball respotted · turn passes`,
          tone: 'neutral',
        };
      } else {
        shooter.ballsPotted += pottedObj.length;
        shooter.points += pottedObj.length;
        shooter.currentRun += pottedObj.length;
        shooter.bestRun = Math.max(shooter.bestRun, shooter.currentRun);
        banner = applyFrameVictory(
          next,
          config,
          shooterIdx,
          wasBreak
            ? `${moneyBall}-ball snapped on the break!`
            : `${moneyBall}-ball pocketed cleanly`
        );
      }
    } else if (pottedObj.length > 0) {
      const legalPot =
        wasBreak ||
        config.callPocket !== 'all-shots' ||
        !state.calledPocketId ||
        pottedObj.some((p) => p.pocketId === state.calledPocketId);
      if (legalPot) {
        shooter.ballsPotted += pottedObj.length;
        shooter.points += pottedObj.length;
        shooter.currentRun += pottedObj.length;
        shooter.bestRun = Math.max(shooter.bestRun, shooter.currentRun);
        next.ballInHand = 'none';
        const nextLow = lowestNumberedBall(settled);
        banner = {
          headline: wasBreak ? 'SOLID BREAK!' : `NICE SHOT · ${pottedObj.map((p) => p.ballType).join(', ')}`,
          detail: nextLow ? `Next target: ${ballName(nextLow)}` : `${shooter.name} continues`,
          tone: 'good',
        };
      } else {
        shooter.currentRun = 0;
        next.activePlayerIndex = nextTurnIdx;
        next.ballInHand = 'none';
        banner = {
          headline: config.mode === '2p' ? `${opponent.name.toUpperCase()}'S TURN` : 'NEXT SHOT',
          detail: 'Not in called pocket · turn passes',
          tone: 'neutral',
        };
      }
    } else {
      shooter.currentRun = 0;
      next.activePlayerIndex = nextTurnIdx;
      next.ballInHand = 'none';
      const nextLow = lowestNumberedBall(settled);
      banner = {
        headline: config.mode === '2p' ? `${opponent.name.toUpperCase()}'S TURN` : 'NEXT SHOT',
        detail: nextLow ? `Target: ${ballName(nextLow)}` : 'Continue rack',
        tone: 'neutral',
      };
    }
  } else {
    // Snooker
    next.isBreakShot = false;
    const target = state.snookerTarget;
    const redsBefore = state.balls.filter((b) => b.ballType === 'red').length;
    const redsAfter = settled.filter((b) => b.ballType === 'red').length;
    const isTargetBall = (t: BallType) =>
      target === 'red' ? t === 'red' : target === 'color' ? t !== 'red' && t !== 'cue' : t === target;

    const wrongPots = pottedObj.filter((p) => !isTargetBall(p.ballType));
    const goodPots = pottedObj.filter((p) => isTargetBall(p.ballType));

    if (sim.scratched) foul = 'In-off (scratch)';
    else if (sim.jumpedOffTable) foul = 'Ball off table';
    else if (!firstHit) foul = 'Miss (no ball hit)';
    else if (!isTargetBall(firstHit)) foul = `Hit ${ballName(firstHit)} first`;
    else if (wrongPots.length > 0) foul = `Potted ${ballName(wrongPots[0].ballType)} illegally`;
    else if (target === 'color' && goodPots.length > 1) foul = 'Potted multiple colours';

    // Respot any colour pocketed while reds remain (or on a foul, or the free colour right after the last red)
    const shouldRespotColor = (color: BallType) => {
      if (color === 'red' || color === 'cue') return false;
      if (foul) return true;
      if (redsBefore > 0 || target === 'color') return true;
      return false;
    };
    for (const p of pottedObj) {
      if (shouldRespotColor(p.ballType)) {
        const spot = SNOOKER_SPOTS[p.ballType as keyof typeof SNOOKER_SPOTS];
        if (spot && typeof spot === 'object') {
          settled = respotBall(settled, p.ballType, spot, '12ft-snooker');
        }
      }
    }

    if (foul) {
      const involvedValues = [
        4,
        firstHit ? SNOOKER_POINTS[firstHit] ?? 4 : 4,
        ...pottedObj.map((p) => SNOOKER_POINTS[p.ballType] ?? 4),
        target !== 'red' && target !== 'color' ? SNOOKER_POINTS[target] ?? 4 : 4,
      ];
      const penalty = Math.max(...involvedValues);
      shooter.fouls += 1;
      shooter.currentRun = 0;
      if (config.mode === '2p') opponent.points += penalty;
      ensureCueBall(true);
      next.activePlayerIndex = nextTurnIdx;
      next.ballInHand = sim.scratched ? 'kitchen' : 'none';
      const nextTarget: SnookerTarget =
        redsAfter > 0 ? 'red' : nextSnookerClearanceTarget(settled) ?? 'black';
      next.snookerTarget = nextTarget;
      banner = {
        headline: `FOUL · +${penalty} PTS`,
        detail:
          config.mode === '2p'
            ? `${foul} · ${penalty} pts to ${opponent.name}`
            : `${foul} · Break ended`,
        tone: 'foul',
      };
    } else if (goodPots.length > 0) {
      const gained = goodPots.reduce((sum, p) => sum + (SNOOKER_POINTS[p.ballType] ?? 0), 0);
      shooter.points += gained;
      shooter.ballsPotted += goodPots.length;
      shooter.currentRun += gained;
      shooter.bestRun = Math.max(shooter.bestRun, shooter.currentRun);
      next.ballInHand = 'none';

      if (target === 'red') {
        next.snookerTarget = 'color';
      } else if (redsAfter > 0) {
        next.snookerTarget = 'red';
      } else {
        const nextClear = nextSnookerClearanceTarget(settled);
        if (!nextClear) {
          const winner: 0 | 1 =
            config.mode === 'solo' || next.players[0].points >= next.players[1].points ? 0 : 1;
          banner = applyFrameVictory(
            next,
            config,
            winner,
            `Table cleared · ${next.players[0].points}–${next.players[1].points}`
          );
          next.balls = settled;
          return finalizeShot(session, stateBefore, next, aimTargetFelt, cueTip, pottedObj, foul, banner);
        }
        next.snookerTarget = nextClear;
      }
      banner = {
        headline: `BREAK ${shooter.currentRun} (+${gained})`,
        detail:
          next.snookerTarget === 'color'
            ? 'On any colour'
            : next.snookerTarget === 'red'
              ? 'On a red'
              : `On the ${next.snookerTarget}`,
        tone: shooter.currentRun >= 20 ? 'gold' : 'good',
      };
    } else {
      shooter.currentRun = 0;
      next.activePlayerIndex = nextTurnIdx;
      next.ballInHand = 'none';
      next.snookerTarget = redsAfter > 0 ? 'red' : nextSnookerClearanceTarget(settled) ?? 'black';
      banner = {
        headline: config.mode === '2p' ? `${opponent.name.toUpperCase()}'S TURN` : 'SAFETY',
        detail:
          next.snookerTarget === 'red' ? 'On a red' : `On the ${next.snookerTarget}`,
        tone: 'neutral',
      };
    }
  }

  next.balls = settled;
  return finalizeShot(session, stateBefore, next, aimTargetFelt, cueTip, pottedObj, foul, banner);
}

function finalizeShot(
  session: MatchSession,
  stateBefore: MatchBoardState,
  stateAfter: MatchBoardState,
  aimTargetFelt: FeltPoint,
  cueTip: CueTipState,
  pottedObj: Array<{ ballType: BallType }>,
  foul: string | null,
  banner: MatchBanner
): MatchSession {
  const shooterIdx = stateBefore.activePlayerIndex;
  const snapshot: MatchShotSnapshot = {
    id: `mshot-${Date.now()}-${session.shots.length + 1}`,
    index: session.shots.length + 1,
    rackNumber: stateBefore.rackNumber,
    shooterIndex: shooterIdx,
    shooterName: stateBefore.players[shooterIdx].name,
    beforeBalls: stateBefore.balls.map((b) => ({ ...b })),
    afterBalls: stateAfter.balls.map((b) => ({ ...b })),
    aimTargetFelt: { ...aimTargetFelt },
    cueTip: { ...cueTip },
    calledPocketId: stateBefore.calledPocketId,
    pocketed: pottedObj.map((p) => p.ballType),
    foul,
    banner,
    stateBefore,
    stateAfter: cloneBoardState(stateAfter),
    timestamp: Date.now(),
  };

  return {
    ...session,
    state: stateAfter,
    shots: session.config.recordShots ? [...session.shots, snapshot] : session.shots,
    lastBanner: banner,
  };
}

export function applyShotClockFoul(session: MatchSession): MatchSession {
  const { config, state } = session;
  if (state.frameWinner !== null) return session;
  const next = cloneBoardState(state);
  const shooterIdx = state.activePlayerIndex;
  const oppIdx: 0 | 1 = shooterIdx === 0 ? 1 : 0;
  const nextTurnIdx: 0 | 1 = config.mode === '2p' ? oppIdx : 0;
  next.players[shooterIdx].fouls += 1;
  next.players[shooterIdx].currentRun = 0;
  if (config.game === 'snooker' && config.mode === '2p') {
    next.players[oppIdx].points += 4;
  }
  next.activePlayerIndex = nextTurnIdx;
  next.ballInHand = config.game === 'snooker' ? 'none' : 'anywhere';
  next.calledPocketId = null;
  return {
    ...session,
    state: next,
    lastBanner: {
      headline: 'FOUL · TIME OUT',
      detail:
        config.mode === '2p'
          ? `${next.players[oppIdx].name} gets Ball in Hand`
          : 'Shot clock expired · Ball in Hand',
      tone: 'foul',
    },
  };
}

/**
 * Rewind the match back to immediately before shot `shotIndex` (0-based into `session.shots`),
 * truncating that shot and any shots after it so you can re-shoot cleanly from that exact state.
 */
export function rewindToBeforeShot(session: MatchSession, shotIndex: number): MatchSession {
  const shot = session.shots[shotIndex];
  if (!shot) return session;
  return {
    ...session,
    state: cloneBoardState(shot.stateBefore),
    shots: session.shots.slice(0, shotIndex),
    lastBanner: {
      headline: `REWOUND TO SHOT ${shot.index}`,
      detail: `${shot.shooterName} to shoot · Rack ${shot.rackNumber}`,
      tone: 'neutral',
    },
  };
}

/**
 * Export all recorded match shots as Tangent ShotFrames so they can be saved in My Shots,
 * annotated, shared as a link, or projected in AR.
 */
export function matchToShotFrames(session: MatchSession): ShotFrame[] {
  if (session.shots.length === 0) {
    return [
      {
        id: `frame-match-current-${Date.now()}`,
        label: `Rack ${session.state.rackNumber}`,
        balls: session.state.balls.map((b) => ({ ...b })),
        annotations: [],
        cueTip: { tipX: 0, tipY: 0, speed: 3, enabled: false },
      },
    ];
  }
  const frames: ShotFrame[] = session.shots.map((shot) => ({
    id: `frame-${shot.id}`,
    label: `R${shot.rackNumber} · #${shot.index} ${shot.shooterName}`,
    balls: shot.beforeBalls.map((b) => ({ ...b })),
    annotations: [],
    cueTip: { ...shot.cueTip, enabled: true },
    notes: `${shot.banner.headline} — ${shot.banner.detail}`,
  }));
  // Include final settled position as the closing frame
  frames.push({
    id: `frame-match-end-${Date.now()}`,
    label: `Final · Rack ${session.state.rackNumber}`,
    balls: session.state.balls.map((b) => ({ ...b })),
    annotations: [],
    cueTip: { tipX: 0, tipY: 0, speed: 3, enabled: false },
  });
  return frames;
}

export function loadActiveMatch(): MatchSession | null {
  try {
    const raw = localStorage.getItem(MATCH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MatchSession | null;
    if (!parsed || !parsed.config || !parsed.state || !Array.isArray(parsed.shots)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveActiveMatch(session: MatchSession | null): void {
  try {
    if (!session) localStorage.removeItem(MATCH_STORAGE_KEY);
    else localStorage.setItem(MATCH_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // ignore quota issues
  }
}
