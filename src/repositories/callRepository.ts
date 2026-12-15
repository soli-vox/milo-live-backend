import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { currentMonthKey, DmPeerSummary, DmRepository } from './dmRepository';
import { RawUserRow, toUserRecord } from './schema';
import { WalletRepository } from './walletRepository';

export const ALLOWED_VOICE_RATES = [600, 1000, 1500] as const;
export const ALLOWED_VIDEO_RATES = [1200, 2000, 3000] as const;
export const CALL_RECEIVER_BEAN_RATE = 0.85; // 85% Beans to receiver
export const CALL_HOF_POOL_RATE = 0.15; // 15% to Gyanii InfoTech / Monthly Hall of Fame Pool

export interface CallSessionRecord {
  id: string;
  callerId: string;
  receiverId: string;
  callType: 'voice' | 'video';
  ratePerMin: number;
  status: 'ringing' | 'active' | 'ended' | 'declined' | 'missed';
  minutesBilled: number;
  totalCoins: number;
  totalBeans: number;
  hallOfFameCoins: number;
  startedAt: number | null;
  endedAt: number | null;
  createdAt: number;
}

export interface HallOfFameEntry {
  rank: number;
  userId: string;
  miloId: string;
  username: string;
  avatarUrl: string;
  countryFlag: string;
  gender: string;
  level: number;
  faceVerified: boolean;
  score: number;
  beans: number;
}

export interface HallOfFamePayload {
  monthKey: string;
  poolCoins: number;
  totalCallCoins: number;
  totalDmCoins: number;
  charmQueens: HallOfFameEntry[];
  wealthKings: HallOfFameEntry[];
}

interface RawCallRow {
  id: string;
  caller_id: string;
  receiver_id: string;
  call_type: string;
  rate_per_min: number;
  status: string;
  minutes_billed: number;
  total_coins: number;
  total_beans: number;
  hall_of_fame_coins: number;
  started_at: number | null;
  ended_at: number | null;
  created_at: number;
}

function toCallRecord(row: RawCallRow): CallSessionRecord {
  return {
    id: row.id,
    callerId: row.caller_id,
    receiverId: row.receiver_id,
    callType: row.call_type === 'voice' ? 'voice' : 'video',
    ratePerMin: Number(row.rate_per_min),
    status:
      row.status === 'active' ||
      row.status === 'ended' ||
      row.status === 'declined' ||
      row.status === 'missed'
        ? row.status
        : 'ringing',
    minutesBilled: Number(row.minutes_billed ?? 0),
    totalCoins: Number(row.total_coins ?? 0),
    totalBeans: Number(row.total_beans ?? 0),
    hallOfFameCoins: Number(row.hall_of_fame_coins ?? 0),
    startedAt: row.started_at ?? null,
    endedAt: row.ended_at ?? null,
    createdAt: row.created_at,
  };
}

export class CallRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly wallet: WalletRepository,
    private readonly dm: DmRepository,
  ) {}

  public updateCallSettings(
    userId: string,
    patch: { callEnabled?: boolean; voiceRate?: number; videoRate?: number },
  ):
    | { ok: true; callEnabled: boolean; voiceRate: number; videoRate: number }
    | { ok: false; error: string } {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(userId) as RawUserRow | undefined;
    if (!row) return { ok: false, error: 'User not found.' };

    const u = toUserRecord(row);
    const nextEnabled =
      typeof patch.callEnabled === 'boolean' ? patch.callEnabled : u.callEnabled;
    if (nextEnabled && !u.faceVerified) {
      return {
        ok: false,
        error: 'Face Verification is required to receive paid Voice & Video calls.',
      };
    }

    const nextVoice =
      patch.voiceRate !== undefined &&
      (ALLOWED_VOICE_RATES as readonly number[]).includes(patch.voiceRate)
        ? patch.voiceRate
        : u.voiceRate;
    const nextVideo =
      patch.videoRate !== undefined &&
      (ALLOWED_VIDEO_RATES as readonly number[]).includes(patch.videoRate)
        ? patch.videoRate
        : u.videoRate;

    this.db
      .prepare(
        'UPDATE users SET call_enabled = ?, voice_rate = ?, video_rate = ? WHERE id = ?',
      )
      .run(nextEnabled ? 1 : 0, nextVoice, nextVideo, userId);

    return {
      ok: true,
      callEnabled: nextEnabled,
      voiceRate: nextVoice,
      videoRate: nextVideo,
    };
  }

  public listAvailableCreators(
    excludeUserId: string,
    onlineIds?: Set<string>,
  ): DmPeerSummary[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM users
         WHERE id != ? AND face_verified = 1 AND call_enabled = 1
         ORDER BY charm_xp DESC, level DESC
         LIMIT 30`,
      )
      .all(excludeUserId) as unknown as RawUserRow[];

    return rows.map((row) => {
      const u = toUserRecord(row);
      const isSeedBot = u.id.startsWith('host_r');
      return {
        id: u.id,
        miloId: u.miloId,
        username: u.username,
        avatarUrl: u.avatarUrl,
        countryFlag: u.countryFlag,
        gender: u.gender,
        level: u.level,
        faceVerified: u.faceVerified,
        callEnabled: u.callEnabled,
        voiceRate: u.voiceRate,
        videoRate: u.videoRate,
        isOnline: isSeedBot || (onlineIds?.has(u.id) ?? false),
      };
    });
  }

  public createCallSession(
    callerId: string,
    receiverId: string,
    callType: 'voice' | 'video',
  ): { ok: true; session: CallSessionRecord } | { ok: false; error: string } {
    if (callerId === receiverId) {
      return { ok: false, error: 'Cannot call yourself.' };
    }
    const callerRow = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(callerId) as RawUserRow | undefined;
    const receiverRow = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(receiverId) as RawUserRow | undefined;
    if (!callerRow || !receiverRow) {
      return { ok: false, error: 'User not found.' };
    }

    const receiver = toUserRecord(receiverRow);
    if (!receiver.faceVerified) {
      return {
        ok: false,
        error: 'This user must complete Face Verification to receive calls.',
      };
    }
    if (!receiver.callEnabled) {
      return {
        ok: false,
        error: `${receiver.username} is not accepting paid calls right now.`,
      };
    }

    const rate = callType === 'voice' ? receiver.voiceRate : receiver.videoRate;
    if (callerRow.coins < rate) {
      return {
        ok: false,
        error: `You need at least ${rate.toLocaleString()} Coins to start this ${callType} call.`,
      };
    }

    const id = `call_${randomUUID().slice(0, 12)}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO call_sessions (
          id, caller_id, receiver_id, call_type, rate_per_min, status, created_at
        ) VALUES (?, ?, ?, ?, ?, 'ringing', ?)`,
      )
      .run(id, callerId, receiverId, callType, rate, now);

    const inserted = this.db
      .prepare('SELECT * FROM call_sessions WHERE id = ?')
      .get(id) as unknown as RawCallRow;
    return { ok: true, session: toCallRecord(inserted) };
  }

  public getCallSession(callId: string): CallSessionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM call_sessions WHERE id = ?')
      .get(callId) as unknown as RawCallRow | undefined;
    return row ? toCallRecord(row) : null;
  }

  public billMinute(
    callId: string,
    isFirstMinute = false,
  ):
    | {
        ok: true;
        session: CallSessionRecord;
        callerCoins: number;
        receiverBeans: number;
        lowBalance: boolean;
      }
    | { ok: false; error: string } {
    const session = this.getCallSession(callId);
    if (!session) return { ok: false, error: 'Call session not found.' };
    if (!isFirstMinute && session.status !== 'active') {
      return { ok: false, error: 'Call is no longer active.' };
    }

    const callerRow = this.db
      .prepare('SELECT coins FROM users WHERE id = ?')
      .get(session.callerId) as { coins: number } | undefined;
    if (!callerRow || callerRow.coins < session.ratePerMin) {
      return { ok: false, error: 'Insufficient coins to continue call.' };
    }

    const coins = session.ratePerMin;
    const beans = Number((coins * CALL_RECEIVER_BEAN_RATE).toFixed(2));
    const hofCoins = Number((coins * CALL_HOF_POOL_RATE).toFixed(2));

    this.wallet.updateWallet(session.callerId, -coins, 0, `${session.callType}_call_paid`);
    this.wallet.updateWallet(session.receiverId, 0, beans, `${session.callType}_call_earned`);
    this.dm.creditHallOfFamePool(hofCoins, coins, 0);

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE call_sessions
         SET status = 'active',
             started_at = COALESCE(started_at, ?),
             minutes_billed = minutes_billed + 1,
             total_coins = total_coins + ?,
             total_beans = total_beans + ?,
             hall_of_fame_coins = hall_of_fame_coins + ?
         WHERE id = ?`,
      )
      .run(now, coins, beans, hofCoins, callId);

    const updatedCaller = this.db
      .prepare('SELECT coins FROM users WHERE id = ?')
      .get(session.callerId) as { coins: number };
    const updatedReceiver = this.db
      .prepare('SELECT beans FROM users WHERE id = ?')
      .get(session.receiverId) as { beans: number };
    const updatedSession = this.getCallSession(callId)!;

    return {
      ok: true,
      session: updatedSession,
      callerCoins: Number(updatedCaller?.coins ?? 0),
      receiverBeans: Number(updatedReceiver?.beans ?? 0),
      lowBalance: Number(updatedCaller?.coins ?? 0) < updatedSession.ratePerMin,
    };
  }

  public endCallSession(
    callId: string,
    status: 'ended' | 'declined' | 'missed' = 'ended',
  ): CallSessionRecord | null {
    const existing = this.getCallSession(callId);
    if (!existing) return null;
    if (
      existing.status === 'ended' ||
      existing.status === 'declined' ||
      existing.status === 'missed'
    ) {
      return existing;
    }

    const now = Date.now();
    this.db
      .prepare('UPDATE call_sessions SET status = ?, ended_at = ? WHERE id = ?')
      .run(status, now, callId);

    const finalSession = this.getCallSession(callId)!;
    const durationSec =
      finalSession.startedAt && finalSession.endedAt
        ? Math.max(1, Math.round((finalSession.endedAt - finalSession.startedAt) / 1000))
        : 0;

    this.dm.insertCallSummaryMessage({
      callerId: finalSession.callerId,
      receiverId: finalSession.receiverId,
      callId: finalSession.id,
      callType: finalSession.callType,
      status,
      durationSec,
      totalCoins: finalSession.totalCoins,
      totalBeans: finalSession.totalBeans,
    });

    return finalSession;
  }

  public getMonthlyHallOfFame(monthKey = currentMonthKey()): HallOfFamePayload {
    const poolRow = this.db
      .prepare('SELECT * FROM hall_of_fame_pool WHERE month_key = ?')
      .get(monthKey) as
      | {
          pool_coins: number;
          total_call_coins: number;
          total_dm_coins: number;
        }
      | undefined;

    // Only Face-Verified accounts qualify for Hall of Fame (both Female & Male)
    const queenRows = this.db
      .prepare(
        `SELECT * FROM users
         WHERE face_verified = 1 AND lower(gender) = 'female'
         ORDER BY (charm_xp + beans) DESC, level DESC
         LIMIT 10`,
      )
      .all() as unknown as RawUserRow[];

    const kingRows = this.db
      .prepare(
        `SELECT * FROM users
         WHERE face_verified = 1 AND lower(gender) != 'female'
         ORDER BY wealth_xp DESC, level DESC
         LIMIT 10`,
      )
      .all() as unknown as RawUserRow[];

    const mapEntry = (row: RawUserRow, idx: number, isCharm: boolean): HallOfFameEntry => {
      const u = toUserRecord(row);
      return {
        rank: idx + 1,
        userId: u.id,
        miloId: u.miloId,
        username: u.username,
        avatarUrl: u.avatarUrl,
        countryFlag: u.countryFlag,
        gender: u.gender,
        level: u.level,
        faceVerified: u.faceVerified,
        score: isCharm ? Math.round(u.charmXp + u.beans) : Math.round(u.wealthXp),
        beans: u.beans,
      };
    };

    return {
      monthKey,
      poolCoins: Number((poolRow?.pool_coins ?? 0).toFixed(2)),
      totalCallCoins: Number(poolRow?.total_call_coins ?? 0),
      totalDmCoins: Number(poolRow?.total_dm_coins ?? 0),
      charmQueens: queenRows.map((r, i) => mapEntry(r, i, true)),
      wealthKings: kingRows.map((r, i) => mapEntry(r, i, false)),
    };
  }
}
