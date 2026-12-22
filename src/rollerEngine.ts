import { randomInt } from 'node:crypto';
import { RoomStore } from './roomStore';
import {
  BasicPick,
  BETTING_DURATION_SECONDS,
  BIG_WIN_GIFT_THRESHOLD,
  DIE_MAX,
  DIVISIONS,
  getBasicMultiplier,
  getDivisionMultiplier,
  getExactMultiplier,
  getMaxBetForNumber,
  MAX_NUMBER,
  MIN_NUMBER,
  PREP_DURATION_SECONDS,
  REVEAL_DURATION_SECONDS,
  RINGS_PER_DIVISION,
  RollerPhase,
  RollerRollEvent,
  RollerStatePayload,
  ServerBet,
  ServerRoundResult,
  ServerRoundWinner,
} from './types';

interface LiveRollerRoom {
  roomId: string;
  phase: RollerPhase;
  round: number;
  totalTimeLeft: number;
  coopFeverPercent: number;
  bets: ServerBet[];
  history: number[];
  rolledDigits: [number, number, number] | null;
  winningNumber: number | null;
  rollStartEpochMs: number | null;
  lastResult: ServerRoundResult | null;
  clockTimer: ReturnType<typeof setInterval> | null;
  finishTimer: ReturnType<typeof setTimeout> | null;
}

export interface RollerEngineCallbacks {
  onStateChange: (roomId: string, state: RollerStatePayload) => void;
  onRollStart: (roomId: string, event: RollerRollEvent) => void;
  onRoomUpdate: (roomId: string) => void;
  onBanner: (roomId: string, text: string, colorHex: string) => void;
  onRoundSettled?: (
    roomId: string,
    result: ServerRoundResult,
    wageredByPlayer: Record<string, number>,
    wonByPlayer: Record<string, number>,
  ) => void;
}

export class RollerEngineManager {
  private readonly games = new Map<string, LiveRollerRoom>();

  constructor(
    private readonly store: RoomStore,
    private readonly cb: RollerEngineCallbacks,
  ) {}

  public ensureRoom(roomId: string): RollerStatePayload {
    const existing = this.games.get(roomId);
    if (existing) return this.toPayload(existing);

    const game: LiveRollerRoom = {
      roomId,
      phase: 'betting',
      round: 1,
      totalTimeLeft: BETTING_DURATION_SECONDS,
      coopFeverPercent: 25,
      bets: [],
      history: [19, 3, 17, 22, 12, 6, 17, 12, 17, 5],
      rolledDigits: null,
      winningNumber: null,
      rollStartEpochMs: null,
      lastResult: null,
      clockTimer: null,
      finishTimer: null,
    };

    this.games.set(roomId, game);
    this.startClock(game);
    this.scheduleBotBets(game);
    return this.toPayload(game);
  }

  public getState(roomId: string): RollerStatePayload | null {
    const game = this.games.get(roomId);
    return game ? this.toPayload(game) : null;
  }

  public destroyRoom(roomId: string): void {
    const game = this.games.get(roomId);
    if (!game) return;
    this.clearTimers(game);
    this.games.delete(roomId);
  }

  public placeBet(
    socketId: string,
    payload: {
      amount: number;
      round?: number;
      basicPick?: BasicPick;
      division?: number;
      number?: number;
    },
  ): boolean {
    const member = this.store.getMember(socketId);
    if (!member) return false;

    const game = this.games.get(member.roomId);
    if (!game || game.phase !== 'betting' || game.totalTimeLeft <= 0) {
      return false;
    }
    if (
      typeof payload.round === 'number' &&
      Number.isInteger(payload.round) &&
      payload.round !== game.round
    ) {
      return false;
    }

    const rawAmt = Number(payload.amount);
    if (!Number.isFinite(rawAmt)) return false;
    const amount = Math.max(1, Math.min(25000, Math.floor(rawAmt)));

    const bet = this.validateBet(member.player.id, amount, payload);
    if (!bet) return false;

    if (bet.number !== undefined) {
      const cap = getMaxBetForNumber(bet.number);
      const existingOnNumber = game.bets
        .filter((b) => b.playerId === member.player.id && b.number === bet.number)
        .reduce((s, b) => s + b.amount, 0);
      if (existingOnNumber + amount > cap) return false;
    }

    if (!this.store.spendCoins(member.roomId, member.player.id, amount)) {
      return false;
    }

    game.bets.push(bet);
    this.cb.onRoomUpdate(member.roomId);
    this.cb.onStateChange(member.roomId, this.toPayload(game));
    return true;
  }

  private validateBet(
    playerId: string,
    amount: number,
    payload: {
      basicPick?: BasicPick;
      division?: number;
      number?: number;
    },
  ): ServerBet | null {
    if (
      payload.basicPick === 'small' ||
      payload.basicPick === 'big' ||
      payload.basicPick === 'odd' ||
      payload.basicPick === 'even'
    ) {
      return { playerId, amount, basicPick: payload.basicPick };
    }

    if (
      typeof payload.division === 'number' &&
      Number.isInteger(payload.division) &&
      payload.division >= 0 &&
      payload.division < DIVISIONS
    ) {
      return { playerId, amount, division: payload.division };
    }

    if (
      typeof payload.number === 'number' &&
      Number.isInteger(payload.number) &&
      payload.number >= MIN_NUMBER &&
      payload.number <= MAX_NUMBER
    ) {
      return { playerId, amount, number: payload.number };
    }

    return null;
  }

  private startClock(game: LiveRollerRoom): void {
    if (game.clockTimer) clearInterval(game.clockTimer);
    game.clockTimer = setInterval(() => {
      if (game.phase === 'preparing') {
        game.totalTimeLeft = Math.max(0, game.totalTimeLeft - 1);
        if (game.totalTimeLeft <= 0) {
          this.nextRound(game);
          return;
        }
        this.cb.onStateChange(game.roomId, this.toPayload(game));
      } else if (game.phase === 'betting') {
        game.totalTimeLeft = Math.max(0, game.totalTimeLeft - 1);
        if (game.totalTimeLeft <= 0) {
          this.startRoll(game);
          return;
        }
        this.cb.onStateChange(game.roomId, this.toPayload(game));
      } else if (game.phase === 'rolling') {
        game.totalTimeLeft = Math.max(0, game.totalTimeLeft - 1);
        this.cb.onStateChange(game.roomId, this.toPayload(game));
      }
    }, 1000);
  }

  private startRoll(game: LiveRollerRoom): void {
    if (game.phase !== 'betting') return;

    const digits: [number, number, number] = [
      randomInt(0, DIE_MAX + 1),
      randomInt(0, DIE_MAX + 1),
      randomInt(0, DIE_MAX + 1),
    ];
    const winningNumber = digits[0] + digits[1] + digits[2];
    const rollStartEpochMs = Date.now();

    game.phase = 'rolling';
    game.totalTimeLeft = REVEAL_DURATION_SECONDS;
    game.rolledDigits = digits;
    game.winningNumber = winningNumber;
    game.rollStartEpochMs = rollStartEpochMs;

    this.cb.onRollStart(game.roomId, {
      roomId: game.roomId,
      round: game.round,
      digits,
      winningNumber,
      rollStartEpochMs,
      rollElapsedMs: 0,
    });
    this.cb.onStateChange(game.roomId, this.toPayload(game));

    if (game.finishTimer) clearTimeout(game.finishTimer);
    game.finishTimer = setTimeout(() => {
      this.finishRoll(game);
    }, REVEAL_DURATION_SECONDS * 1000); // 2s + 2s + 2s + 1s total reveal = 7s
  }

  private finishRoll(game: LiveRollerRoom): void {
    if (game.phase !== 'rolling' || game.winningNumber === null) return;

    const winNum = game.winningNumber;
    const winDiv = this.divisionForNumber(winNum);
    const digits = game.rolledDigits ?? [0, 0, 0];

    const wageredByPlayer: Record<string, number> = {};
    const wonByPlayer: Record<string, number> = {};

    for (const b of game.bets) {
      wageredByPlayer[b.playerId] = (wageredByPlayer[b.playerId] ?? 0) + b.amount;
      if (b.basicPick && this.matchesBasicPick(b.basicPick, winNum)) {
        wonByPlayer[b.playerId] =
          (wonByPlayer[b.playerId] ?? 0) +
          Math.floor(b.amount * getBasicMultiplier(b.basicPick));
      } else if (
        b.division !== undefined &&
        winDiv !== null &&
        b.division === winDiv
      ) {
        wonByPlayer[b.playerId] =
          (wonByPlayer[b.playerId] ?? 0) +
          Math.floor(b.amount * getDivisionMultiplier(b.division));
      } else if (b.number !== undefined && b.number === winNum) {
        wonByPlayer[b.playerId] =
          (wonByPlayer[b.playerId] ?? 0) +
          Math.floor(b.amount * getExactMultiplier(b.number));
      }
    }

    const winners: ServerRoundWinner[] = [];
    for (const p of this.store.getRoomPlayers(game.roomId)) {
      const w = wageredByPlayer[p.id] ?? 0;
      const g = wonByPlayer[p.id] ?? 0;
      if (g > 0) {
        this.store.creditCoins(game.roomId, p.id, g);
        winners.push({
          playerId: p.id,
          name: p.name,
          colorHex: p.colorHex,
          won: g,
          net: g - w,
        });
      }
      this.store.setPlayerLastNet(game.roomId, p.id, w > 0 ? g - w : null);
    }

    winners.sort((a, b) => b.won - a.won);

    let triggeredCoopBonus = false;
    if (winners.length >= 2) {
      game.coopFeverPercent += 25;
      if (game.coopFeverPercent >= 100) {
        game.coopFeverPercent = 0;
        triggeredCoopBonus = true;
        this.store.awardCoopFeverBeans(game.roomId, 15);
        this.cb.onBanner(
          game.roomId,
          '🔥 CO-OP FEVER! +15 Beans for everyone!',
          '#F43F5E',
        );
      }
    }

    const result: ServerRoundResult = {
      round: game.round,
      digits,
      winningNumber: winNum,
      winners,
      wageredByPlayer,
      wonByPlayer,
      triggeredCoopBonus,
      hasBigWinner: winners.some((w) => w.won > BIG_WIN_GIFT_THRESHOLD),
    };

    const roomPlayers = this.store.getRoomPlayers(game.roomId);
    for (const [playerId, spent] of Object.entries(wageredByPlayer)) {
      if (spent <= 0) continue;
      const returned = wonByPlayer[playerId] ?? 0;
      const playerBets = game.bets.filter((b) => b.playerId === playerId);
      const playerName =
        roomPlayers.find((p) => p.id === playerId)?.name ?? 'PLAYER';
      this.store.recordRoundHistory({
        userId: playerId,
        playerName,
        roomId: game.roomId,
        round: game.round,
        picks: this.summarizePicks(playerBets),
        digits,
        winningNumber: winNum,
        spent,
        returned,
        net: returned - spent,
      });
    }

    game.lastResult = result;
    game.bets = [];
    game.phase = 'preparing';
    game.totalTimeLeft = PREP_DURATION_SECONDS;
    game.history.unshift(winNum);
    if (game.history.length > 40) game.history.pop();

    this.store.addWinAnnouncement(game.roomId, result);
    this.cb.onRoundSettled?.(game.roomId, result, wageredByPlayer, wonByPlayer);
    this.cb.onStateChange(game.roomId, this.toPayload(game));
    this.cb.onRoomUpdate(game.roomId);
  }

  private summarizePicks(bets: ServerBet[]): string {
    const grouped = new Map<string, number>();
    for (const b of bets) {
      let label: string;
      if (b.basicPick) {
        label = b.basicPick.toUpperCase();
      } else if (b.division !== undefined) {
        const start = b.division * RINGS_PER_DIVISION + 1;
        label = `${start},${start + 1},${start + 2}`;
      } else {
        label = `#${b.number ?? 0}`;
      }
      grouped.set(label, (grouped.get(label) ?? 0) + b.amount);
    }
    return Array.from(grouped.entries())
      .map(([k, v]) => `${k} (${v}c)`)
      .join(', ');
  }

  private nextRound(game: LiveRollerRoom): void {
    if (!this.games.has(game.roomId)) return;
    game.round += 1;
    game.phase = 'betting';
    game.totalTimeLeft = BETTING_DURATION_SECONDS;
    game.bets = [];
    game.rolledDigits = null;
    game.winningNumber = null;
    game.rollStartEpochMs = null;
    game.lastResult = null;
    this.store.clearAllLastNets(game.roomId);

    this.cb.onRoomUpdate(game.roomId);
    this.cb.onStateChange(game.roomId, this.toPayload(game));
    this.scheduleBotBets(game);
  }

  private scheduleBotBets(game: LiveRollerRoom): void {
    const bots = this.store
      .getRoomPlayers(game.roomId)
      .filter((p) => p.socketId.startsWith('bot_') && p.coins >= 25);
    bots.slice(0, 6).forEach((bot, idx) => {
      setTimeout(() => {
        if (game.phase !== 'betting') return;
        const amount = [10, 25, 50][idx % 3];
        if (!this.store.spendCoins(game.roomId, bot.id, amount)) return;
        const modeRoll = idx % 3;
        if (modeRoll === 0) {
          const picks: BasicPick[] = ['small', 'big', 'odd', 'even'];
          game.bets.push({
            playerId: bot.id,
            amount,
            basicPick: picks[Math.floor(Math.random() * picks.length)],
          });
        } else if (modeRoll === 1) {
          game.bets.push({
            playerId: bot.id,
            amount,
            division: Math.floor(Math.random() * DIVISIONS),
          });
        } else {
          game.bets.push({
            playerId: bot.id,
            amount,
            number: Math.floor(Math.random() * (MAX_NUMBER + 1)),
          });
        }
        this.cb.onStateChange(game.roomId, this.toPayload(game));
      }, 1500 + idx * 1100);
    });
  }

  private divisionForNumber(num: number): number | null {
    if (num < 1 || num > MAX_NUMBER) return null;
    return Math.floor((num - 1) / RINGS_PER_DIVISION);
  }

  private matchesBasicPick(pick: BasicPick, sum: number): boolean {
    if (pick === 'small') return sum <= 12;
    if (pick === 'big') return sum >= 13;
    if (pick === 'odd') return sum % 2 === 1;
    return sum % 2 === 0;
  }

  private toPayload(game: LiveRollerRoom): RollerStatePayload {
    return {
      roomId: game.roomId,
      phase: game.phase,
      round: game.round,
      totalTimeLeft: game.totalTimeLeft,
      coopFeverPercent: game.coopFeverPercent,
      bets: [...game.bets],
      history: [...game.history],
      rolledDigits: game.rolledDigits,
      winningNumber: game.winningNumber,
      rollStartEpochMs: game.rollStartEpochMs,
      rollElapsedMs: game.rollStartEpochMs
        ? Math.max(0, Date.now() - game.rollStartEpochMs)
        : 0,
      lastResult: game.lastResult,
    };
  }

  private clearTimers(game: LiveRollerRoom): void {
    if (game.clockTimer) clearInterval(game.clockTimer);
    if (game.finishTimer) clearTimeout(game.finishTimer);
    game.clockTimer = null;
    game.finishTimer = null;
  }
}
