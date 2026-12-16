import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  BookmarkPlus,
  Clock,
  Crosshair,
  Film,
  History,
  MoreHorizontal,
  Play,
  RotateCcw,
  Save,
  Sparkles,
  Trophy,
  Undo2,
  User,
  Users,
  X,
} from 'lucide-react';
import type { BallStyleId, BallType, TableSizeId } from '@/types/tangent';
import {
  getTargetBallTypes,
  isShootingEightBall,
  needsPocketCall,
  pocketLabel,
  type MatchBanner,
  type MatchConfig,
  type MatchGame,
  type MatchPlayer,
  type MatchSession,
  type MatchShotSnapshot,
} from '@/lib/match-engine';
import { games, tapFeedback } from '@/lib/game';
import { TABLE_SIZES } from '@/lib/table-spec';
import Ball from './Ball';
import { Action, GameBall, Sheet } from './Workbench';

const MATCH_GAMES: readonly MatchGame[] = ['8-ball', '9-ball', '10-ball', 'snooker'];
const SOLIDS: readonly BallType[] = ['1', '2', '3', '4', '5', '6', '7'];
const STRIPES: readonly BallType[] = ['9', '10', '11', '12', '13', '14', '15'];

interface MatchSetupSheetProps {
  initialGame: MatchGame;
  initialTableSize: TableSizeId;
  hasActiveMatch: boolean;
  onStart: (config: MatchConfig) => void;
  onResume?: () => void;
  onClose: () => void;
}

export function MatchSetupSheet({
  initialGame,
  initialTableSize,
  hasActiveMatch,
  onStart,
  onResume,
  onClose,
}: MatchSetupSheetProps) {
  const [game, setGame] = useState<MatchGame>(initialGame);
  const [mode, setMode] = useState<'2p' | 'solo'>('2p');
  const [tableSizeId, setTableSizeId] = useState<TableSizeId>(
    initialGame === 'snooker'
      ? '12ft-snooker'
      : initialTableSize === '12ft-snooker'
        ? '8ft'
        : initialTableSize
  );
  const [raceTo, setRaceTo] = useState<number>(3);
  const [callPocket, setCallPocket] = useState<'eight-only' | 'all-shots'>('eight-only');
  const [shotClockSec, setShotClockSec] = useState<0 | 30 | 45>(0);
  const [recordShots, setRecordShots] = useState(true);
  const [p1Name, setP1Name] = useState('Player 1');
  const [p2Name, setP2Name] = useState('Player 2');

  const handleSelectGame = (g: MatchGame) => {
    setGame(g);
    if (g === 'snooker') setTableSizeId('12ft-snooker');
    else if (tableSizeId === '12ft-snooker') setTableSizeId('8ft');
  };

  const handleSubmit = () => {
    tapFeedback();
    onStart({
      game,
      mode,
      tableSizeId,
      raceTo: mode === 'solo' ? 0 : raceTo,
      callPocket,
      shotClockSec,
      recordShots,
      playerNames: [
        mode === 'solo' ? (p1Name === 'Player 1' ? 'You' : p1Name) : p1Name,
        p2Name,
      ],
    });
  };

  return (
    <Sheet title="Play a Match" onClose={onClose}>
      <div className="space-y-3.5 pb-1" data-testid="match-setup-sheet">
        {hasActiveMatch && onResume && (
          <button
            type="button"
            data-testid="match-resume-button"
            onClick={() => {
              tapFeedback();
              onResume();
            }}
            className="w-full h-11 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/45 text-emerald-200 text-sm font-bold flex items-center justify-center gap-2"
          >
            <Play className="w-4 h-4 fill-current" />
            <span>Resume Current Match</span>
          </button>
        )}

        {/* Format: 2P Pass & Play vs Solo Runout */}
        <div>
          <p className="!mt-0 !mb-1.5 text-xs uppercase tracking-wider text-zinc-400">Players</p>
          <div className="tg-switch">
            <button
              type="button"
              data-testid="match-mode-2p"
              aria-pressed={mode === '2p'}
              onClick={() => setMode('2p')}
              className="flex items-center justify-center gap-1.5"
            >
              <Users className="w-4 h-4" />
              <span>2 Players</span>
            </button>
            <button
              type="button"
              data-testid="match-mode-solo"
              aria-pressed={mode === 'solo'}
              onClick={() => setMode('solo')}
              className="flex items-center justify-center gap-1.5"
            >
              <User className="w-4 h-4" />
              <span>Solo Runout</span>
            </button>
          </div>
          {mode === '2p' && (
            <div className="grid grid-cols-2 gap-2 mt-2">
              <input
                type="text"
                maxLength={16}
                aria-label="Player 1 name"
                value={p1Name}
                onChange={(e) => setP1Name(e.target.value)}
                placeholder="Player 1"
                className="h-9 px-3 rounded-xl bg-white/5 border border-white/12 focus:border-amber-300/60 focus:outline-none text-sm text-white font-medium"
              />
              <input
                type="text"
                maxLength={16}
                aria-label="Player 2 name"
                value={p2Name}
                onChange={(e) => setP2Name(e.target.value)}
                placeholder="Player 2"
                className="h-9 px-3 rounded-xl bg-white/5 border border-white/12 focus:border-amber-300/60 focus:outline-none text-sm text-white font-medium"
              />
            </div>
          )}
        </div>

        {/* Game selection */}
        <div>
          <p className="!mt-0 !mb-1.5 text-xs uppercase tracking-wider text-zinc-400">Game</p>
          <div className="grid grid-cols-2 gap-1.5">
            {MATCH_GAMES.map((g) => (
              <button
                key={g}
                type="button"
                data-testid={`match-game-${g}`}
                aria-pressed={game === g}
                onClick={() => handleSelectGame(g)}
                className={`h-11 px-2.5 rounded-xl border flex items-center gap-2 text-sm font-semibold transition-colors ${
                  game === g
                    ? 'bg-amber-300/15 border-amber-300/55 text-amber-200'
                    : 'bg-white/5 border-white/10 text-zinc-300 hover:bg-white/10'
                }`}
              >
                <GameBall game={g} />
                <span>{games[g]}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Table size (for pool games) */}
        {game !== 'snooker' && (
          <div>
            <p className="!mt-0 !mb-1.5 text-xs uppercase tracking-wider text-zinc-400">Table</p>
            <div className="tg-switch">
              {(['7ft', '8ft', '9ft'] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  aria-pressed={tableSizeId === sz}
                  onClick={() => setTableSizeId(sz)}
                >
                  {TABLE_SIZES[sz].shortLabel}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Race to (in 2P) */}
        {mode === '2p' && (
          <div>
            <p className="!mt-0 !mb-1.5 text-xs uppercase tracking-wider text-zinc-400">Match Length</p>
            <div className="tg-switch">
              {[
                { val: 0, label: 'Open' },
                { val: 1, label: '1 Rack' },
                { val: 3, label: 'Race to 3' },
                { val: 5, label: 'Race to 5' },
              ].map((opt) => (
                <button
                  key={opt.val}
                  type="button"
                  aria-pressed={raceTo === opt.val}
                  onClick={() => setRaceTo(opt.val)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Call Pocket rule (pool games) */}
        {game !== 'snooker' && (
          <div>
            <p className="!mt-0 !mb-1.5 text-xs uppercase tracking-wider text-zinc-400">
              Call Pocket
            </p>
            <div className="tg-switch">
              <button
                type="button"
                aria-pressed={callPocket === 'eight-only'}
                onClick={() => setCallPocket('eight-only')}
              >
                {game === '8-ball' ? '8-Ball only' : game === '10-ball' ? '10-Ball only' : 'Standard'}
              </button>
              <button
                type="button"
                aria-pressed={callPocket === 'all-shots'}
                onClick={() => setCallPocket('all-shots')}
              >
                All shots (Pro)
              </button>
            </div>
          </div>
        )}

        {/* Shot clock + Auto-Record */}
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <p className="!mt-0 !mb-1.5 text-xs uppercase tracking-wider text-zinc-400">
              Shot Clock
            </p>
            <div className="tg-switch">
              {([0, 30, 45] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  aria-pressed={shotClockSec === sec}
                  onClick={() => setShotClockSec(sec)}
                >
                  {sec === 0 ? 'Off' : `${sec}s`}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="!mt-0 !mb-1.5 text-xs uppercase tracking-wider text-zinc-400">
              Shot Recorder
            </p>
            <div className="tg-switch">
              <button
                type="button"
                aria-pressed={recordShots}
                onClick={() => setRecordShots(true)}
              >
                Auto REC
              </button>
              <button
                type="button"
                aria-pressed={!recordShots}
                onClick={() => setRecordShots(false)}
              >
                Off
              </button>
            </div>
          </div>
        </div>

        <button
          type="button"
          data-testid="match-start-button"
          onClick={handleSubmit}
          className="w-full h-12 rounded-2xl bg-gradient-to-b from-[#fae5b7] to-[#ddba79] hover:brightness-105 text-[#1c160e] text-base font-extrabold flex items-center justify-center gap-2 shadow-xl active:scale-[0.98] transition-transform"
        >
          <Trophy className="w-5 h-5" />
          <span>Rack &amp; Play {games[game]}</span>
        </button>
      </div>
    </Sheet>
  );
}

interface MatchTopHudProps {
  session: MatchSession;
  ballStyleId: BallStyleId;
  clockRemaining: number | null;
  faded: boolean;
  reviewingShot: MatchShotSnapshot | null;
  onExit: () => void;
  onOpenMenu: () => void;
}

function MiniBallStrip({
  balls,
  group,
  ballStyleId,
  alignRight,
}: {
  balls: readonly { ballType: BallType }[];
  group: 'solid' | 'stripe' | null;
  ballStyleId: BallStyleId;
  alignRight?: boolean;
}) {
  if (!group) return null;
  const present = new Set(balls.map((b) => b.ballType));
  const list = group === 'solid' ? SOLIDS : STRIPES;
  const remaining = list.filter((t) => present.has(t));
  const onEight = remaining.length === 0;

  return (
    <div
      className={`flex items-center gap-[2px] mt-0.5 ${alignRight ? 'justify-end' : 'justify-start'}`}
      aria-label={onEight ? 'Shooting the 8-ball' : `${group}s: ${remaining.length} left`}
    >
      {onEight ? (
        <span className="inline-flex items-center gap-1 px-1.5 py-px rounded-full bg-amber-400/20 border border-amber-300/45 text-[9.5px] font-bold text-amber-200">
          <svg width="12" height="12" viewBox="-12 -12 24 24">
            <Ball ballType="8" radius={10} ballStyle={ballStyleId} showShadow={false} />
          </svg>
          8-BALL
        </span>
      ) : (
        list.map((t) => {
          const alive = present.has(t);
          return (
            <svg
              key={t}
              width="13"
              height="13"
              viewBox="-12 -12 24 24"
              className={alive ? 'opacity-100' : 'opacity-20'}
            >
              <Ball ballType={t} radius={10.5} ballStyle={ballStyleId} showShadow={false} />
            </svg>
          );
        })
      )}
    </div>
  );
}

function PlayerCard({
  player,
  active,
  side,
  session,
  ballStyleId,
  clockRemaining,
}: {
  player: MatchPlayer;
  active: boolean;
  side: 'left' | 'right';
  session: MatchSession;
  ballStyleId: BallStyleId;
  clockRemaining: number | null;
}) {
  const { config, state } = session;
  const isRight = side === 'right';
  const showClock = active && clockRemaining !== null && config.shotClockSec > 0 && state.frameWinner === null;
  const clockPct = showClock ? Math.max(0, Math.min(100, (clockRemaining / config.shotClockSec) * 100)) : 0;
  const clockUrgent = showClock && clockRemaining <= 5;
  const clockWarn = showClock && clockRemaining <= 10 && !clockUrgent;

  return (
    <div
      data-testid={`match-player-${side}`}
      data-active={active || undefined}
      className={`relative flex-1 min-w-0 rounded-xl px-2 py-1 border transition-all overflow-hidden ${
        active
          ? 'bg-emerald-950/85 border-emerald-400/70 shadow-[0_0_16px_rgba(52,211,153,0.22)]'
          : 'bg-zinc-950/80 border-white/10 opacity-75'
      }`}
    >
      <div className={`flex items-center gap-1.5 ${isRight ? 'flex-row-reverse text-right' : ''}`}>
        <span
          className={`w-2 h-2 rounded-full flex-shrink-0 ${
            active ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]' : 'bg-zinc-600'
          }`}
        />
        <span className="text-xs font-bold text-white truncate flex-1">{player.name}</span>
        {config.game === 'snooker' ? (
          <span className="text-xs font-extrabold tabular-nums text-amber-200 flex-shrink-0">
            {player.points}
          </span>
        ) : (
          player.currentRun >= 2 && active && (
            <span className="px-1 py-px rounded bg-amber-400/20 text-amber-200 text-[9.5px] font-bold tabular-nums flex-shrink-0">
              {player.currentRun}×
            </span>
          )
        )}
      </div>

      {config.game === '8-ball' ? (
        player.group ? (
          <MiniBallStrip
            balls={state.balls}
            group={player.group}
            ballStyleId={ballStyleId}
            alignRight={isRight}
          />
        ) : (
          <div className={`text-[10px] text-zinc-400 truncate mt-0.5 ${isRight ? 'text-right' : ''}`}>
            {state.isBreakShot ? (active ? 'Breaking' : 'Waiting') : 'Open table'}
          </div>
        )
      ) : config.game === 'snooker' ? (
        <div className={`text-[10px] text-zinc-400 truncate mt-0.5 ${isRight ? 'text-right' : ''}`}>
          {active && player.currentRun > 0
            ? `Break ${player.currentRun}`
            : `Frames: ${player.framesWon}`}
        </div>
      ) : (
        <div className={`text-[10px] text-zinc-400 truncate mt-0.5 ${isRight ? 'text-right' : ''}`}>
          Potted {player.ballsPotted}
          {player.fouls > 0 ? ` · ${player.fouls}F` : ''}
        </div>
      )}

      {/* Shot Clock bar along the bottom edge of the active player's card (Miniclip style!) */}
      {showClock && (
        <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/10">
          <div
            className={`h-full transition-[width] duration-200 ${
              clockUrgent ? 'bg-rose-500' : clockWarn ? 'bg-amber-400' : 'bg-emerald-400'
            }`}
            style={{ width: `${clockPct}%` }}
          />
        </div>
      )}
    </div>
  );
}

export function MatchTopHud({
  session,
  ballStyleId,
  clockRemaining,
  faded,
  reviewingShot,
  onExit,
  onOpenMenu,
}: MatchTopHudProps) {
  const { config, state } = session;
  const targets = getTargetBallTypes(state, config);
  const soloPlayer = state.players[0];

  return (
    <header
      data-testid="match-top-hud"
      data-faded={faded}
      className="tg-top !h-auto min-h-[54px] py-1 gap-1.5"
    >
      <button
        type="button"
        data-testid="match-exit-button"
        onClick={onExit}
        aria-label="Exit game mode"
        title="Back to diagram editor"
        className="w-9 h-9 rounded-full bg-zinc-950/85 hover:bg-zinc-900 border border-white/12 text-zinc-200 flex items-center justify-center flex-shrink-0"
      >
        <ArrowLeft className="w-4 h-4" />
      </button>

      {config.mode === '2p' ? (
        <div className="flex-1 min-w-0 flex items-center gap-1.5">
          <PlayerCard
            player={state.players[0]}
            active={state.activePlayerIndex === 0 && state.frameWinner === null}
            side="left"
            session={session}
            ballStyleId={ballStyleId}
            clockRemaining={clockRemaining}
          />

          {/* Center Score Pill */}
          <div className="px-2 py-1 rounded-xl bg-zinc-950/90 border border-amber-300/30 text-center flex-shrink-0 min-w-[54px]">
            <div className="text-sm font-extrabold tabular-nums leading-none text-amber-100">
              {state.players[0].framesWon}
              <span className="text-zinc-500 mx-0.5">–</span>
              {state.players[1].framesWon}
            </div>
            <div className="text-[9px] uppercase tracking-wider text-zinc-400 mt-0.5 leading-none">
              {reviewingShot
                ? `Shot #${reviewingShot.index}`
                : config.raceTo > 0
                  ? `Race ${config.raceTo}`
                  : `Rack ${state.rackNumber}`}
            </div>
          </div>

          <PlayerCard
            player={state.players[1]}
            active={state.activePlayerIndex === 1 && state.frameWinner === null}
            side="right"
            session={session}
            ballStyleId={ballStyleId}
            clockRemaining={clockRemaining}
          />
        </div>
      ) : (
        /* Solo Runout Scoreboard */
        <div className="flex-1 min-w-0 rounded-xl bg-zinc-950/85 border border-emerald-400/35 px-2.5 py-1 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-extrabold text-amber-200 uppercase tracking-wide">
                {games[config.game]}
              </span>
              <span className="text-[10px] text-zinc-400">· Rack {state.rackNumber}</span>
              {clockRemaining !== null && config.shotClockSec > 0 && state.frameWinner === null && (
                <span
                  className={`inline-flex items-center gap-0.5 px-1.5 py-px rounded-full text-[10px] font-bold tabular-nums ${
                    clockRemaining <= 5
                      ? 'bg-rose-500/25 text-rose-200'
                      : 'bg-white/10 text-zinc-200'
                  }`}
                >
                  <Clock className="w-2.5 h-2.5" />
                  {clockRemaining}s
                </span>
              )}
            </div>
            {config.game === '8-ball' && soloPlayer.group ? (
              <MiniBallStrip
                balls={state.balls}
                group={soloPlayer.group}
                ballStyleId={ballStyleId}
              />
            ) : (
              <div className="flex items-center gap-1.5 text-[10.5px] text-zinc-300 mt-0.5">
                {targets.length === 1 && (
                  <svg width="14" height="14" viewBox="-12 -12 24 24">
                    <Ball ballType={targets[0]} radius={10} ballStyle={ballStyleId} showShadow={false} />
                  </svg>
                )}
                <span>
                  {config.game === 'snooker'
                    ? `Pts ${soloPlayer.points} · Break ${soloPlayer.currentRun}`
                    : state.isBreakShot
                      ? 'Break shot'
                      : targets.length === 1
                        ? `Target: ${targets[0]}`
                        : 'Open table'}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5 text-center flex-shrink-0 tabular-nums">
            <div>
              <div className="text-xs font-extrabold text-emerald-300 leading-none">
                {soloPlayer.framesWon}
              </div>
              <div className="text-[9px] uppercase text-zinc-400">Racks</div>
            </div>
            <div>
              <div className="text-xs font-extrabold text-amber-200 leading-none">
                {soloPlayer.currentRun}
              </div>
              <div className="text-[9px] uppercase text-zinc-400">
                {config.game === 'snooker' ? 'Break' : 'Run'}
              </div>
            </div>
            <div>
              <div className="text-xs font-extrabold text-zinc-200 leading-none">
                {state.shotsInRack}
              </div>
              <div className="text-[9px] uppercase text-zinc-400">Shots</div>
            </div>
          </div>
        </div>
      )}

      <button
        type="button"
        data-testid="match-menu-button"
        onClick={onOpenMenu}
        aria-label="Match options"
        title="Match options"
        className="w-9 h-9 rounded-full bg-zinc-950/85 hover:bg-zinc-900 border border-white/12 text-zinc-200 flex items-center justify-center flex-shrink-0"
      >
        <MoreHorizontal className="w-4 h-4" />
      </button>
    </header>
  );
}

interface MatchBannerOverlayProps {
  session: MatchSession;
  banner: MatchBanner | null;
  bannerKey: number;
  isSimulating: boolean;
  reviewingShot: MatchShotSnapshot | null;
  onNextRack: () => void;
  onNewMatch: () => void;
  onSaveMatch: () => void;
  onRewindLast: () => void;
}

export function MatchBannerOverlay({
  session,
  banner,
  bannerKey,
  isSimulating,
  reviewingShot,
  onNextRack,
  onNewMatch,
  onSaveMatch,
  onRewindLast,
}: MatchBannerOverlayProps) {
  const { config, state } = session;
  const [visible, setVisible] = useState(Boolean(banner));

  useEffect(() => {
    if (!banner) {
      setVisible(false);
      return;
    }
    setVisible(true);
    if (state.frameWinner !== null) return;
    const timer = window.setTimeout(() => setVisible(false), 2600);
    return () => window.clearTimeout(timer);
  }, [banner, bannerKey, state.frameWinner]);

  const callNeeded = !reviewingShot && !isSimulating && needsPocketCall(state, config);
  const shootingEight = isShootingEightBall(state, config);
  const showBallInHand =
    !reviewingShot && !isSimulating && state.frameWinner === null && state.ballInHand !== 'none';

  // Frame / Match End Card (actionable!)
  if (state.frameWinner !== null && !reviewingShot) {
    const isMatchOver = state.matchWinner !== null;
    const winnerName = state.players[state.frameWinner].name;
    const soloLost = config.mode === 'solo' && state.frameWinner === 1;
    return (
      <div
        data-testid="match-frame-end"
        className="fixed inset-x-0 top-[calc(env(safe-area-inset-top)+66px)] z-30 flex justify-center px-4 pointer-events-none"
      >
        <div className="pointer-events-auto w-full max-w-sm rounded-2xl bg-zinc-950/94 border border-amber-300/45 backdrop-blur-xl shadow-2xl p-4 text-center space-y-3 tg-chip-in">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-400/15 border border-amber-300/40 text-amber-200 text-xs font-extrabold uppercase tracking-wider">
            <Trophy className="w-3.5 h-3.5" />
            <span>
              {soloLost
                ? `Rack ${state.rackNumber} Lost`
                : isMatchOver
                  ? `${winnerName} Wins the Match!`
                  : `${winnerName} Wins Rack ${state.rackNumber}`}
            </span>
          </div>
          {state.frameEndReason && (
            <p className="text-xs text-zinc-300">{state.frameEndReason}</p>
          )}
          {config.mode === '2p' && (
            <div className="text-2xl font-extrabold tabular-nums text-white">
              {state.players[0].name}{' '}
              <span className="text-amber-300">{state.players[0].framesWon}</span>
              <span className="text-zinc-500 mx-2">–</span>
              <span className="text-amber-300">{state.players[1].framesWon}</span>{' '}
              {state.players[1].name}
            </div>
          )}
          <div className="flex items-center gap-2 pt-1">
            {session.shots.length > 0 && (
              <button
                type="button"
                onClick={onRewindLast}
                className="h-10 px-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span>Rewind</span>
              </button>
            )}
            {session.shots.length > 0 && (
              <button
                type="button"
                onClick={onSaveMatch}
                className="h-10 px-3 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-xs font-semibold text-sky-200 flex items-center justify-center gap-1.5"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                <span>Save</span>
              </button>
            )}
            <button
              type="button"
              data-testid="match-next-rack-button"
              onClick={isMatchOver ? onNewMatch : onNextRack}
              className="flex-1 h-10 px-4 rounded-xl bg-gradient-to-b from-[#fae5b7] to-[#ddba79] hover:brightness-105 text-[#1c160e] text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-lg"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isMatchOver ? 'New Match' : `Rack ${state.rackNumber + 1}`}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-x-0 top-[calc(env(safe-area-inset-top)+62px)] z-20 flex flex-col items-center gap-1.5 px-3 pointer-events-none">
      {/* Bold animated referee callout */}
      {visible && banner && (
        <div
          key={bannerKey}
          data-testid="match-referee-banner"
          className={`tg-chip-in px-3.5 py-1.5 rounded-2xl border backdrop-blur-xl shadow-2xl text-center max-w-[90vw] ${
            banner.tone === 'foul'
              ? 'bg-rose-950/92 border-rose-400/60 text-rose-100'
              : banner.tone === 'win' || banner.tone === 'gold'
                ? 'bg-zinc-950/92 border-amber-300/55 text-amber-100'
                : banner.tone === 'good'
                  ? 'bg-emerald-950/92 border-emerald-400/55 text-emerald-100'
                  : 'bg-zinc-950/88 border-white/15 text-zinc-100'
          }`}
        >
          <div className="text-xs font-extrabold uppercase tracking-wider leading-tight">
            {banner.headline}
          </div>
          <div className="text-[11px] opacity-85 leading-tight mt-0.5">{banner.detail}</div>
        </div>
      )}

      {/* Actionable status chips (Call Pocket / Ball in Hand) */}
      {!visible && (callNeeded || showBallInHand) && (
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          {callNeeded && (
            <div
              data-testid="match-call-pocket-pill"
              className={`px-2.5 py-1 rounded-full border backdrop-blur-md text-[11px] font-bold flex items-center gap-1.5 shadow-lg ${
                state.calledPocketId
                  ? 'bg-emerald-950/88 border-emerald-400/50 text-emerald-200'
                  : 'bg-amber-950/90 border-amber-300/60 text-amber-200'
              }`}
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>
                {state.calledPocketId
                  ? `Called: ${pocketLabel(state.calledPocketId)}`
                  : shootingEight
                    ? 'Tap a pocket to call the 8-ball'
                    : 'Tap a glowing pocket to call your shot'}
              </span>
            </div>
          )}
          {showBallInHand && (
            <div
              data-testid="match-ball-in-hand-pill"
              className="px-2.5 py-1 rounded-full bg-emerald-950/88 border border-emerald-400/50 backdrop-blur-md text-[11px] font-bold text-emerald-200 shadow-lg"
            >
              {state.ballInHand === 'kitchen'
                ? 'Ball in Hand · drag cue ball behind the line'
                : 'Ball in Hand · drag cue ball anywhere'}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface MatchTimelineBarProps {
  session: MatchSession;
  ballStyleId: BallStyleId;
  historyOpen: boolean;
  reviewingShotIndex: number | null;
  isSimulating: boolean;
  compact?: boolean;
  onToggleRecord: () => void;
  onToggleHistory: () => void;
  onReviewShot: (shotIndex: number) => void;
  onExitReview: () => void;
  onRewindToShot: (shotIndex: number) => void;
  onSaveMatch: () => void;
}

export function MatchTimelineBar({
  session,
  ballStyleId,
  historyOpen,
  reviewingShotIndex,
  isSimulating,
  compact = false,
  onToggleRecord,
  onToggleHistory,
  onReviewShot,
  onExitReview,
  onRewindToShot,
  onSaveMatch,
}: MatchTimelineBarProps) {
  const { shots, config } = session;
  const lastIdx = shots.length - 1;
  const reviewingShot = reviewingShotIndex !== null ? shots[reviewingShotIndex] ?? null : null;

  return (
    <div
      className={
        compact
          ? 'relative flex-shrink-0 pointer-events-auto'
          : 'w-full max-w-[468px] pointer-events-auto space-y-1.5'
      }
      data-testid="match-timeline-bar"
    >
      {/* Expandable Automatic Shot Snapshots Strip */}
      {historyOpen && (
        <div
          data-testid="match-history-strip"
          className={
            compact
              ? 'fixed bottom-[56px] left-1/2 -translate-x-1/2 w-[min(92vw,520px)] z-40 rounded-2xl bg-zinc-950/94 border border-white/15 backdrop-blur-xl shadow-2xl p-2 space-y-1.5'
              : 'rounded-2xl bg-zinc-950/92 border border-white/15 backdrop-blur-xl shadow-2xl p-2 space-y-1.5'
          }
        >
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-200">
              <Film className="w-3.5 h-3.5 text-amber-300" />
              <span>
                Recorded Shots ({shots.length})
              </span>
            </div>
            <div className="flex items-center gap-1">
              {shots.length > 0 && (
                <button
                  type="button"
                  data-testid="match-save-to-library"
                  onClick={onSaveMatch}
                  className="h-6 px-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-[10.5px] font-bold text-sky-200 flex items-center gap-1"
                >
                  <Save className="w-3 h-3" />
                  <span>Save to My Shots</span>
                </button>
              )}
              <button
                type="button"
                aria-label="Close shot history"
                onClick={onToggleHistory}
                className="w-6 h-6 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {shots.length === 0 ? (
            <p className="text-[11px] text-zinc-400 px-1 py-2 text-center">
              Every shot you take is automatically captured here for instant replay or rewind.
            </p>
          ) : (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              {shots.map((shot, idx) => {
                const isSelected = reviewingShotIndex === idx;
                const dotColor =
                  shot.foul
                    ? 'bg-rose-400'
                    : shot.banner.tone === 'win'
                      ? 'bg-amber-300'
                      : shot.pocketed.length > 0
                        ? 'bg-emerald-400'
                        : 'bg-zinc-500';
                return (
                  <button
                    key={shot.id}
                    type="button"
                    data-testid={`match-snapshot-${idx}`}
                    onClick={() => {
                      tapFeedback();
                      onReviewShot(idx);
                    }}
                    className={`flex-shrink-0 px-2.5 py-1.5 rounded-xl border text-left transition-all ${
                      isSelected
                        ? 'bg-amber-300/20 border-amber-300/70 text-white'
                        : 'bg-white/5 hover:bg-white/10 border-white/10 text-zinc-200'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                      <span className="text-[11px] font-bold tabular-nums">#{shot.index}</span>
                      <span className="text-[10px] text-zinc-400 max-w-[68px] truncate">
                        {shot.shooterName}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 mt-0.5 min-h-[14px]">
                      {shot.foul ? (
                        <span className="text-[9.5px] font-bold text-rose-300">FOUL</span>
                      ) : shot.pocketed.length > 0 ? (
                        shot.pocketed.slice(0, 4).map((bt, j) => (
                          <svg key={`${bt}-${j}`} width="13" height="13" viewBox="-12 -12 24 24">
                            <Ball ballType={bt} radius={10} ballStyle={ballStyleId} showShadow={false} />
                          </svg>
                        ))
                      ) : (
                        <span className="text-[9.5px] text-zinc-400">Turn</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Review action strip when inspecting a past snapshot */}
          {reviewingShot && reviewingShotIndex !== null && (
            <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-white/10">
              <div className="text-[11px] text-amber-200 font-semibold truncate">
                #{reviewingShot.index} · {reviewingShot.banner.headline}
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  type="button"
                  data-testid="match-rewind-to-selected"
                  onClick={() => {
                    tapFeedback();
                    onRewindToShot(reviewingShotIndex);
                  }}
                  className="h-7 px-2.5 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/50 text-amber-200 text-[11px] font-bold flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Re-shoot from here</span>
                </button>
                <button
                  type="button"
                  data-testid="match-return-live"
                  onClick={onExitReview}
                  className="h-7 px-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-[11px] font-extrabold"
                >
                  Live
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Compact single-row Match Dock */}
      <div className="h-11 px-1.5 rounded-2xl bg-gradient-to-b from-[#242522] to-[#191a19] border border-white/10 shadow-xl flex items-center justify-between gap-1">
        {/* REC Toggle */}
        <button
          type="button"
          data-testid="match-rec-toggle"
          aria-pressed={config.recordShots}
          onClick={() => {
            tapFeedback();
            onToggleRecord();
          }}
          title={config.recordShots ? 'Recording every shot automatically' : 'Recording paused — tap to enable'}
          className={`h-8 ${compact ? 'px-2' : 'px-2.5'} rounded-xl text-[11px] font-extrabold flex items-center gap-1.5 transition-colors flex-shrink-0 ${
            config.recordShots
              ? 'bg-rose-500/20 border border-rose-400/45 text-rose-200'
              : 'bg-white/5 border border-white/10 text-zinc-400'
          }`}
        >
          <span
            className={`w-2 h-2 rounded-full ${
              config.recordShots ? 'bg-rose-500 animate-pulse' : 'bg-zinc-500'
            }`}
          />
          <span>REC</span>
        </button>

        {/* Quick 1-tap Rewind Last Shot */}
        <button
          type="button"
          data-testid="match-rewind-last"
          disabled={shots.length === 0 || isSimulating}
          onClick={() => {
            tapFeedback();
            onRewindToShot(lastIdx);
          }}
          aria-label="Rewind last shot"
          title="Rewind and re-shoot the previous shot"
          className={`h-8 ${compact ? 'w-8 justify-center' : 'px-2.5 gap-1'} rounded-xl bg-white/8 hover:bg-white/15 disabled:opacity-30 text-zinc-200 text-xs font-semibold flex items-center flex-shrink-0`}
        >
          <Undo2 className="w-3.5 h-3.5" />
          {!compact && <span>Rewind</span>}
        </button>

        {/* Quick 1-tap Replay Last Shot */}
        <button
          type="button"
          data-testid="match-replay-last"
          disabled={shots.length === 0 || isSimulating}
          onClick={() => {
            tapFeedback();
            if (reviewingShotIndex !== null) onExitReview();
            else onReviewShot(lastIdx);
          }}
          aria-label={reviewingShotIndex !== null ? 'Back to live game' : 'Replay previous shot'}
          title={reviewingShotIndex !== null ? 'Back to live game' : 'Replay previous shot'}
          className={`h-8 ${compact ? 'w-8 justify-center' : 'px-2.5 gap-1'} rounded-xl text-xs font-semibold flex items-center flex-shrink-0 ${
            reviewingShotIndex !== null
              ? 'bg-emerald-500 text-zinc-950 font-extrabold'
              : 'bg-white/8 hover:bg-white/15 disabled:opacity-30 text-zinc-200'
          }`}
        >
          <Play className="w-3.5 h-3.5 fill-current" />
          {!compact && <span>{reviewingShotIndex !== null ? 'Live' : 'Replay'}</span>}
        </button>

        {/* Recorded Snapshots Browser Pill */}
        <button
          type="button"
          data-testid="match-history-toggle"
          aria-pressed={historyOpen}
          onClick={() => {
            tapFeedback();
            onToggleHistory();
          }}
          className={`${compact ? 'px-2.5 flex-shrink-0' : 'flex-1 px-2.5 min-w-0'} h-8 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
            historyOpen
              ? 'bg-amber-300/20 border-amber-300/55 text-amber-200'
              : 'bg-white/6 hover:bg-white/12 border-white/10 text-zinc-200'
          }`}
        >
          <History className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate tabular-nums">
            {compact
              ? shots.length > 0
                ? `${shots.length}`
                : 'Log'
              : shots.length === 0
                ? 'Snapshots'
                : `${shots.length} ${shots.length === 1 ? 'Shot' : 'Shots'}`}
          </span>
        </button>
      </div>
    </div>
  );
}

interface MatchMenuSheetProps {
  session: MatchSession;
  onNewRack: () => void;
  onNewMatch: () => void;
  onSaveMatch: () => void;
  onToggleRecord: () => void;
  onExit: () => void;
  onClose: () => void;
}

export function MatchMenuSheet({
  session,
  onNewRack,
  onNewMatch,
  onSaveMatch,
  onToggleRecord,
  onExit,
  onClose,
}: MatchMenuSheetProps) {
  return (
    <Sheet title="Match Options" onClose={onClose}>
      <div className="grid gap-1.5" data-testid="match-menu-sheet">
        <Action
          icon={<RotateCcw />}
          onClick={() => {
            onClose();
            onNewRack();
          }}
        >
          Start Next Rack
          <small>Re-rack {games[session.config.game]} and keep the match score</small>
        </Action>
        <Action
          icon={<Trophy />}
          onClick={() => {
            onClose();
            onNewMatch();
          }}
        >
          New Match Setup
          <small>Change game, players, race length, or Call Pocket rules</small>
        </Action>
        <Action
          icon={<BookmarkPlus />}
          disabled={session.shots.length === 0}
          onClick={() => {
            onClose();
            onSaveMatch();
          }}
        >
          Save Recorded Match to My Shots
          <small>
            {session.shots.length > 0
              ? `Exports all ${session.shots.length} shots as editable frames`
              : 'Take at least one recorded shot first'}
          </small>
        </Action>
        <Action
          icon={<Film />}
          active={session.config.recordShots}
          onClick={onToggleRecord}
        >
          Auto-Record Shot Snapshots
          <small>
            {session.config.recordShots
              ? 'On — every shot is captured for replay and rewind'
              : 'Off — shots will not be saved to the timeline'}
          </small>
        </Action>
        <Action
          icon={<ArrowLeft />}
          onClick={() => {
            onClose();
            onExit();
          }}
        >
          Exit to Diagram Editor
          <small>Your match stays saved so you can resume anytime</small>
        </Action>
      </div>
    </Sheet>
  );
}
