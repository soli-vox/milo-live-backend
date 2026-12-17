import { DatabaseSync } from 'node:sqlite';
import { RawUserRow, toUserRecord, UserRecord } from './schema';
import { WalletRepository } from './walletRepository';

export interface PlatformEconomyStats {
  totalUsers: number;
  verifiedUsers: number;
  totalCoinsInCirculation: number;
  totalBeansLiability: number;
  totalTraderStock: number;
}

export interface AdminLedgerRow {
  id: number;
  userId: string;
  username: string;
  miloId: string;
  deltaCoins: number;
  deltaBeans: number;
  reason: string;
  createdAt: number;
}

export class AdminRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly wallet: WalletRepository,
  ) {}

  public getEconomyStats(): PlatformEconomyStats {
    const row = this.db
      .prepare(
        `SELECT
          COUNT(*) as total_users,
          SUM(CASE WHEN face_verified = 1 THEN 1 ELSE 0 END) as verified_users,
          COALESCE(SUM(coins), 0) as total_coins,
          COALESCE(SUM(beans), 0) as total_beans,
          COALESCE(SUM(trader_stock), 0) as total_stock
        FROM users`,
      )
      .get() as {
      total_users: number;
      verified_users: number;
      total_coins: number;
      total_beans: number;
      total_stock: number;
    };

    return {
      totalUsers: Number(row?.total_users ?? 0),
      verifiedUsers: Number(row?.verified_users ?? 0),
      totalCoinsInCirculation: Number(row?.total_coins ?? 0),
      totalBeansLiability: Number(Number(row?.total_beans ?? 0).toFixed(2)),
      totalTraderStock: Number(row?.total_stock ?? 0),
    };
  }

  public listUsers(query = '', limit = 60): UserRecord[] {
    const q = query.trim();
    if (!q) {
      const rows = this.db
        .prepare(
          `SELECT * FROM users
           ORDER BY is_trader DESC, coins DESC, created_at DESC
           LIMIT ?`,
        )
        .all(limit) as unknown as RawUserRow[];
      return rows.map(toUserRecord);
    }

    const like = `%${q}%`;
    const rows = this.db
      .prepare(
        `SELECT * FROM users
         WHERE milo_id LIKE ? OR username LIKE ? OR email LIKE ? OR phone LIKE ?
         ORDER BY is_trader DESC, coins DESC
         LIMIT ?`,
      )
      .all(like, like, like, like, limit) as unknown as RawUserRow[];
    return rows.map(toUserRecord);
  }

  public findUser(identifier: string): UserRecord | null {
    const clean = identifier.trim();
    if (!clean) return null;
    const row = this.db
      .prepare(
        `SELECT * FROM users
         WHERE milo_id = ? OR id = ? OR lower(username) = lower(?) OR lower(email) = lower(?) OR phone = ?
         LIMIT 1`,
      )
      .get(clean, clean, clean, clean, clean) as RawUserRow | undefined;
    return row ? toUserRecord(row) : null;
  }

  public creditByIdentifier(params: {
    identifier: string;
    amount: number;
    target: 'coins' | 'trader_stock';
    note?: string;
  }):
    | { ok: true; user: UserRecord; target: 'coins' | 'trader_stock'; amount: number }
    | { ok: false; error: string } {
    const user = this.findUser(params.identifier);
    if (!user) {
      return { ok: false, error: `No user found matching "${params.identifier}".` };
    }
    const amt = Math.floor(Number(params.amount));
    if (!Number.isFinite(amt) || amt <= 0 || amt > 500_000_000) {
      return {
        ok: false,
        error: 'Amount must be between 1 and 500,000,000 Coins.',
      };
    }
    const cleanNote = (params.note ?? '').trim().slice(0, 80);

    if (params.target === 'trader_stock') {
      this.db
        .prepare('UPDATE users SET trader_stock = trader_stock + ? WHERE id = ?')
        .run(amt, user.id);
      const reason = cleanNote
        ? `admin_trader_stock:${cleanNote}`
        : 'admin_trader_stock';
      this.db
        .prepare(
          'INSERT INTO wallet_ledger (user_id, delta_coins, delta_beans, reason, created_at) VALUES (?, ?, 0, ?, ?)',
        )
        .run(user.id, amt, reason, Date.now());
    } else {
      const reason = cleanNote
        ? `admin_credit_coins:${cleanNote}`
        : 'admin_credit_coins';
      this.wallet.updateWallet(user.id, amt, 0, reason);
    }

    const updated = this.findUser(user.id)!;
    return { ok: true, user: updated, target: params.target, amount: amt };
  }

  public deductByIdentifier(params: {
    identifier: string;
    amount: number;
    note?: string;
  }): { ok: true; user: UserRecord; amount: number } | { ok: false; error: string } {
    const user = this.findUser(params.identifier);
    if (!user) {
      return { ok: false, error: `No user found matching "${params.identifier}".` };
    }
    const amt = Math.floor(Number(params.amount));
    if (!Number.isFinite(amt) || amt <= 0) {
      return { ok: false, error: 'Deduction amount must be positive.' };
    }
    const effective = Math.min(amt, user.coins);
    const cleanNote = (params.note ?? '').trim().slice(0, 80);
    const reason = cleanNote
      ? `admin_deduct_coins:${cleanNote}`
      : 'admin_deduct_coins';
    this.wallet.updateWallet(user.id, -effective, 0, reason);
    const updated = this.findUser(user.id)!;
    return { ok: true, user: updated, amount: effective };
  }

  public listBeansEscrowOrders(limit = 40): Array<{
    id: string;
    receiverName: string;
    receiverMiloId: string;
    traderName: string;
    mode: string;
    beans: number;
    coinsAmount: number;
    localCurrency: string;
    localAmount: number;
    status: string;
    createdAt: number;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, receiver_name, receiver_milo_id, trader_name, mode,
                beans, coins_amount, local_currency, local_amount, status, created_at
         FROM beans_escrow_orders
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(limit) as unknown as Array<{
      id: string;
      receiver_name: string;
      receiver_milo_id: string;
      trader_name: string;
      mode: string;
      beans: number;
      coins_amount: number;
      local_currency: string;
      local_amount: number;
      status: string;
      created_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      receiverName: r.receiver_name,
      receiverMiloId: r.receiver_milo_id,
      traderName: r.trader_name,
      mode: r.mode,
      beans: Number(r.beans ?? 0),
      coinsAmount: Number(r.coins_amount ?? 0),
      localCurrency: r.local_currency,
      localAmount: Number(r.local_amount ?? 0),
      status: r.status,
      createdAt: Number(r.created_at ?? 0),
    }));
  }

  public setFaceVerified(userId: string, verified: boolean): UserRecord | null {
    const now = verified ? Date.now() : null;
    this.db
      .prepare('UPDATE users SET face_verified = ?, face_verified_at = ? WHERE id = ?')
      .run(verified ? 1 : 0, now, userId);
    return this.findUser(userId);
  }

  public setBanned(userId: string, banned: boolean): UserRecord | null {
    this.db
      .prepare('UPDATE users SET is_banned = ? WHERE id = ?')
      .run(banned ? 1 : 0, userId);
    return this.findUser(userId);
  }

  public listRecentAdminLedger(limit = 30): AdminLedgerRow[] {
    const rows = this.db
      .prepare(
        `SELECT l.id, l.user_id, u.username, COALESCE(u.milo_id, '') as milo_id,
                l.delta_coins, l.delta_beans, l.reason, l.created_at
         FROM wallet_ledger l
         LEFT JOIN users u ON u.id = l.user_id
         WHERE l.reason LIKE 'admin_%' OR l.reason LIKE 'trader_%'
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT ?`,
      )
      .all(limit) as unknown as Array<{
      id: number;
      user_id: string;
      username: string | null;
      milo_id: string;
      delta_coins: number;
      delta_beans: number;
      reason: string;
      created_at: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username ?? 'USER',
      miloId: r.milo_id ?? '',
      deltaCoins: Number(r.delta_coins ?? 0),
      deltaBeans: Number(r.delta_beans ?? 0),
      reason: r.reason,
      createdAt: r.created_at,
    }));
  }
}
