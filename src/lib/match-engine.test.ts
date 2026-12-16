import { describe, expect, it } from 'vitest';
import type { BallType, CueTipState, PlacedBall, ShotSimulationResult } from '@/types/tangent';
import {
  applyShotClockFoul,
  createMatchSession,
  matchToShotFrames,
  needsPocketCall,
  resolveMatchShot,
  rewindToBeforeShot,
  startNextRack,
  type MatchConfig,
} from './match-engine';

const DEFAULT_TIP: CueTipState = { tipX: 0, tipY: 0, speed: 3, enabled: true };
const AIM = { u: 0.75, v: 0.5 };

function makeConfig(overrides: Partial<MatchConfig> = {}): MatchConfig {
  return {
    game: '8-ball',
    mode: '2p',
    tableSizeId: '8ft',
    raceTo: 3,
    callPocket: 'eight-only',
    shotClockSec: 0,
    recordShots: true,
    playerNames: ['Alice', 'Bob'],
    ...overrides,
  };
}

function makeSim(
  balls: PlacedBall[],
  opts: {
    pocketed?: Array<{ ballType: BallType; pocketId?: string }>;
    firstContactBallType?: BallType | null;
    scratched?: boolean;
    railAfterContact?: boolean;
    breakRailBallCount?: number;
    jumpedOffTable?: boolean;
  } = {}
): ShotSimulationResult {
  const toRemove = new Map<BallType, number>();
  for (const p of opts.pocketed ?? []) {
    toRemove.set(p.ballType, (toRemove.get(p.ballType) ?? 0) + 1);
  }
  const finalBalls = balls.filter((b) => {
    if (b.ballType === 'cue' && opts.scratched) return false;
    const count = toRemove.get(b.ballType) ?? 0;
    if (count > 0) {
      toRemove.set(b.ballType, count - 1);
      return false;
    }
    return true;
  });
  return {
    duration: 1.5,
    frames: [],
    trails: [],
    pocketed: (opts.pocketed ?? []).map((p, idx) => ({
      id: `p-${idx}`,
      ballType: p.ballType,
      t: 0.5 + idx * 0.1,
      pocketId: p.pocketId ?? 'top-right',
    })),
    finalBalls,
    scratched: Boolean(opts.scratched),
    firstContactBallId: opts.firstContactBallType ? 'hit-1' : null,
    firstContactBallType: opts.firstContactBallType ?? null,
    railAfterContact: opts.railAfterContact ?? true,
    breakRailBallCount: opts.breakRailBallCount ?? 4,
    jumpedOffTable: Boolean(opts.jumpedOffTable),
    settled: true,
  };
}

describe('match-engine: 8-Ball rules, Call Pocket & auto-recorded snapshots', () => {
  it('keeps table open after break pot, assigns groups on next legal pot, and records snapshots', () => {
    let session = createMatchSession(makeConfig());
    expect(session.state.isBreakShot).toBe(true);
    expect(session.state.tableOpen).toBe(true);
    expect(session.state.ballInHand).toBe('kitchen');

    // Break shot: pockets 3-ball cleanly -> Alice keeps turn, table stays open!
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, {
        firstContactBallType: '1',
        pocketed: [{ ballType: '3', pocketId: 'top-right' }],
        breakRailBallCount: 5,
      }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.isBreakShot).toBe(false);
    expect(session.state.tableOpen).toBe(true);
    expect(session.state.activePlayerIndex).toBe(0);
    expect(session.state.players[0].group).toBeNull();
    expect(session.shots).toHaveLength(1);

    // Second shot: Alice legally pockets 11 (stripe) -> Alice=stripes, Bob=solids
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, {
        firstContactBallType: '11',
        pocketed: [{ ballType: '11', pocketId: 'bottom-right' }],
      }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.tableOpen).toBe(false);
    expect(session.state.players[0].group).toBe('stripe');
    expect(session.state.players[1].group).toBe('solid');
    expect(session.state.activePlayerIndex).toBe(0);
    expect(session.state.players[0].currentRun).toBe(2);
    expect(session.shots).toHaveLength(2);
  });

  it('enforces wrong-ball-first and no-rail fouls with Ball in Hand, and supports full rewind', () => {
    let session = createMatchSession(makeConfig());
    // Dry legal break -> switches to Bob
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, { firstContactBallType: '1', breakRailBallCount: 4 }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.activePlayerIndex).toBe(1);

    // Bob pockets solid 2 -> Bob=solid, Alice=stripe
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, {
        firstContactBallType: '2',
        pocketed: [{ ballType: '2' }],
      }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.players[1].group).toBe('solid');

    // Bob hits Alice's stripe 10 first -> FOUL, Alice gets Ball in Hand anywhere
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, { firstContactBallType: '10', railAfterContact: true }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.activePlayerIndex).toBe(0);
    expect(session.state.ballInHand).toBe('anywhere');
    expect(session.state.players[1].fouls).toBe(1);
    expect(session.shots).toHaveLength(3);

    // Alice hits stripe 10 with NO rail after contact and no pot -> FOUL!
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, { firstContactBallType: '10', railAfterContact: false }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.activePlayerIndex).toBe(1);
    expect(session.state.ballInHand).toBe('anywhere');
    expect(session.shots[3].foul).toMatch(/No rail/i);

    // Rewind to before shot #3 (index 2) -> restores exact state before Bob's foul!
    const rewound = rewindToBeforeShot(session, 2);
    expect(rewound.shots).toHaveLength(2);
    expect(rewound.state.activePlayerIndex).toBe(1);
    expect(rewound.state.players[1].fouls).toBe(0);
    expect(rewound.state.ballInHand).toBe('none');
  });

  it('requires calling the pocket on the 8-ball and distinguishes win vs wrong-pocket loss', () => {
    const base = createMatchSession(makeConfig({ raceTo: 1 }));
    const balls: PlacedBall[] = [
      { id: 'cue', ballType: 'cue', u: 0.3, v: 0.5 },
      { id: '8', ballType: '8', u: 0.75, v: 0.25 },
      { id: '9', ballType: '9', u: 0.5, v: 0.7 },
    ];
    const onEight = {
      ...base,
      state: {
        ...base.state,
        isBreakShot: false,
        tableOpen: false,
        balls,
        players: [
          { ...base.state.players[0], group: 'solid' as const },
          { ...base.state.players[1], group: 'stripe' as const },
        ] as typeof base.state.players,
        calledPocketId: 'top-right',
      },
    };
    expect(needsPocketCall(onEight.state, onEight.config)).toBe(true);

    // Potting 8-ball in called pocket -> Alice wins frame AND race-to-1 match!
    const won = resolveMatchShot(
      onEight,
      makeSim(balls, {
        firstContactBallType: '8',
        pocketed: [{ ballType: '8', pocketId: 'top-right' }],
      }),
      AIM,
      DEFAULT_TIP
    );
    expect(won.state.frameWinner).toBe(0);
    expect(won.state.matchWinner).toBe(0);
    expect(won.state.players[0].framesWon).toBe(1);

    // Potting 8-ball in wrong pocket -> Bob wins frame!
    const lost = resolveMatchShot(
      onEight,
      makeSim(balls, {
        firstContactBallType: '8',
        pocketed: [{ ballType: '8', pocketId: 'bottom-right' }],
      }),
      AIM,
      DEFAULT_TIP
    );
    expect(lost.state.frameWinner).toBe(1);
    expect(lost.state.players[1].framesWon).toBe(1);
  });

  it('alternates breaker on next rack and exports recorded shots to Tangent ShotFrames', () => {
    let session = createMatchSession(makeConfig());
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, { firstContactBallType: '1', breakRailBallCount: 5 }),
      AIM,
      DEFAULT_TIP
    );
    const frames = matchToShotFrames(session);
    expect(frames).toHaveLength(2); // 1 recorded shot + final table state
    expect(frames[0].notes).toBeTruthy();

    const rack2 = startNextRack(session);
    expect(rack2.state.rackNumber).toBe(2);
    expect(rack2.state.breakerIndex).toBe(1);
    expect(rack2.state.activePlayerIndex).toBe(1);
    expect(rack2.state.isBreakShot).toBe(true);
  });
});

describe('match-engine: 9-Ball, Snooker & Shot Clock', () => {
  it('enforces lowest-ball first in 9-Ball, respots 9 on foul, and awards frame on legal 9', () => {
    let session = createMatchSession(makeConfig({ game: '9-ball' }));
    // Break hitting 1-ball first without potting -> legal dry break
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, { firstContactBallType: '1', breakRailBallCount: 4 }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.activePlayerIndex).toBe(1);

    // Bob hits 2 instead of 1 and flukes 9 -> FOUL, 9 respotted, Alice Ball in Hand
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, {
        firstContactBallType: '2',
        pocketed: [{ ballType: '9' }],
      }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.activePlayerIndex).toBe(0);
    expect(session.state.ballInHand).toBe('anywhere');
    expect(session.state.frameWinner).toBeNull();
    expect(session.state.balls.some((b) => b.ballType === '9')).toBe(true);

    // Alice hits 1 first and combos the 9 in legally -> Alice wins rack!
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, {
        firstContactBallType: '1',
        pocketed: [{ ballType: '9' }],
      }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.frameWinner).toBe(0);
  });

  it('tracks Snooker points, red-to-color alternation, color respot, and foul points', () => {
    let session = createMatchSession(makeConfig({ game: 'snooker', tableSizeId: '12ft-snooker' }));
    expect(session.state.snookerTarget).toBe('red');

    // Alice pots a red (+1) -> now on any colour
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, {
        firstContactBallType: 'red',
        pocketed: [{ ballType: 'red' }],
      }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.players[0].points).toBe(1);
    expect(session.state.players[0].currentRun).toBe(1);
    expect(session.state.snookerTarget).toBe('color');

    // Alice pots the black (+7, break=8) -> black respots while reds remain, back on red
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, {
        firstContactBallType: 'black',
        pocketed: [{ ballType: 'black' }],
      }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.players[0].points).toBe(8);
    expect(session.state.players[0].currentRun).toBe(8);
    expect(session.state.snookerTarget).toBe('red');
    expect(session.state.balls.some((b) => b.ballType === 'black')).toBe(true);

    // Alice hits blue instead of red -> 5-pt foul to Bob
    session = resolveMatchShot(
      session,
      makeSim(session.state.balls, { firstContactBallType: 'blue' }),
      AIM,
      DEFAULT_TIP
    );
    expect(session.state.players[1].points).toBe(5);
    expect(session.state.players[0].currentRun).toBe(0);
    expect(session.state.activePlayerIndex).toBe(1);
  });

  it('penalizes shot clock expiration with Ball in Hand to opponent', () => {
    const session = createMatchSession(makeConfig({ shotClockSec: 30 }));
    const timedOut = applyShotClockFoul(session);
    expect(timedOut.state.activePlayerIndex).toBe(1);
    expect(timedOut.state.ballInHand).toBe('anywhere');
    expect(timedOut.state.players[0].fouls).toBe(1);
    expect(timedOut.lastBanner?.headline).toContain('TIME OUT');
  });
});
