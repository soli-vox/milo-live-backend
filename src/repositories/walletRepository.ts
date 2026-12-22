import { DatabaseSync } from 'node:sqlite';
import {
  LedgerEntry,
  RawUserRow,
  todayUtc,
  toUserRecord,
  UserRecord,
} from './schema';

interface RawLedgerRow {
  id: number;
  user_id: string;
  delta_coins: number;
  delta_beans: number;
  reason: string;
  created_at: number;
}

export class WalletRepository {
  constructor(private readonly db: DatabaseSync) {}

  private getUserById(id: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(id) as RawUserRow | undefined;
    return row ? toUserRecord(row) : null;
  }

  public recordLedger(
    userId: string,
    deltaCoins: number,
    deltaBeans: number,
    reason: string,
    createdAt: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO wallet_ledger (user_id, delta_coins, delta_beans, reason, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(userId, deltaCoins, deltaBeans, reason, createdAt);
  }

  public getLedger(userId: string, limit = 20): LedgerEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM wallet_ledger
         WHERE user_id = ?
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(userId, limit) as unknown as RawLedgerRow[];

    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      deltaCoins: r.delta_coins,
      deltaBeans: r.delta_beans,
      reason: r.reason,
      createdAt: r.created_at,
    }));
  }

  public updateWallet(
    userId: string,
    deltaCoins: number,
    deltaBeans: number,
    reason: string,
  ): UserRecord | null {
    const current = this.getUserById(userId);
    if (!current) return null;

    const nextCoins = Math.max(0, current.coins + Math.trunc(deltaCoins));
    const nextBeans = Number(Math.max(0, current.beans + deltaBeans).toFixed(2));
    const addWealth =
      reason === 'gift_send' && deltaCoins < 0
        ? Math.abs(Math.trunc(deltaCoins))
        : 0;
    const addCharm = deltaBeans > 0 ? deltaBeans : 0;

    this.db
      .prepare(
        'UPDATE users SET coins = ?, beans = ?, wealth_xp = wealth_xp + ?, charm_xp = charm_xp + ? WHERE id = ?',
      )
      .run(nextCoins, nextBeans, addWealth, addCharm, userId);

    this.recordLedger(
      userId,
      Math.trunc(deltaCoins),
      deltaBeans,
      reason,
      Date.now(),
    );
    return this.getUserById(userId);
  }

  /**
   * Atomic conditional coin debit preventing concurrent double-spend races.
   * Returns true only if SQLite updated exactly 1 row where coins >= amount.
   */
  public debitCoinsAtomic(
    userId: string,
    amount: number,
    reason: string,
  ): boolean {
    const safeAmt = Math.trunc(amount);
    if (!Number.isFinite(safeAmt) || safeAmt <= 0) return false;
    const res = this.db
      .prepare(
        'UPDATE users SET coins = coins - ? WHERE id = ? AND coins >= ?',
      )
      .run(safeAmt, userId, safeAmt);
    if (Number(res.changes) !== 1) return false;
    this.recordLedger(userId, -safeAmt, 0, reason, Date.now());
    return true;
  }

  public rechargeByMiloId(
    miloId: string,
    coins: number,
    note = 'seller_recharge',
  ): UserRecord | null {
    const clean = miloId.trim();
    const amount = Math.trunc(coins);
    if (!clean || amount <= 0) return null;
    const row = this.db
      .prepare('SELECT id FROM users WHERE milo_id = ?')
      .get(clean) as { id: string } | undefined;
    if (!row) return null;
    return this.updateWallet(row.id, amount, 0, note);
  }

  public claimDailyReward(userId: string): {
    claimed: boolean;
    user: UserRecord | null;
  } {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(userId) as RawUserRow | undefined;
    if (!row) return { claimed: false, user: null };

    const today = todayUtc();
    if (row.last_daily_claim === today) {
      return { claimed: false, user: toUserRecord(row) };
    }

    const bonus = 500;
    const nextCoins = row.coins + bonus;
    this.db
      .prepare(
        'UPDATE users SET coins = ?, last_daily_claim = ? WHERE id = ?',
      )
      .run(nextCoins, today, userId);
    this.recordLedger(userId, bonus, 0, 'daily_reward', Date.now());

    return { claimed: true, user: this.getUserById(userId) };
  }

  public requestWithdrawal(
    userId: string,
    beans: number,
    payoutMethod: string,
    payoutAccount: string,
  ): { ok: boolean; status: number; error?: string; user?: UserRecord } {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(userId) as RawUserRow | undefined;
    if (!row) {
      return { ok: false, status: 404, error: 'Account not found.' };
    }
    if ((row.face_verified ?? 0) !== 1) {
      return {
        ok: false,
        status: 403,
        error: 'Face verification is required before withdrawing Beans.',
      };
    }
    const cleanBeans = Math.floor(beans);
    if (!Number.isFinite(cleanBeans) || cleanBeans < 1000) {
      return {
        ok: false,
        status: 400,
        error: 'Minimum withdrawal is 1,000 Beans.',
      };
    }
    if (row.beans < cleanBeans) {
      return { ok: false, status: 400, error: 'Insufficient Beans balance.' };
    }
    if (!payoutMethod.trim() || !payoutAccount.trim()) {
      return {
        ok: false,
        status: 400,
        error: 'Payout method and destination account are required.',
      };
    }

    const nextBeans = Number((row.beans - cleanBeans).toFixed(2));
    this.db
      .prepare('UPDATE users SET beans = ? WHERE id = ?')
      .run(nextBeans, userId);
    this.recordLedger(
      userId,
      0,
      -cleanBeans,
      `withdraw:${payoutMethod.trim()}`,
      Date.now(),
    );
    return {
      ok: true,
      status: 200,
      user: this.getUserById(userId) ?? undefined,
    };
  }

  public getLuckyPool(): number {
    const row = this.db
      .prepare("SELECT value FROM app_economy WHERE key = 'lucky_pool'")
      .get() as { value: number } | undefined;
    return Number(row?.value ?? 0);
  }

  public adjustLuckyPool(delta: number): number {
    const next = Math.max(0, Number((this.getLuckyPool() + delta).toFixed(2)));
    this.db
      .prepare("UPDATE app_economy SET value = ? WHERE key = 'lucky_pool'")
      .run(next);
    return next;
  }
}
