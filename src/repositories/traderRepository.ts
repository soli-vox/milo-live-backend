import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  getTierConfig,
  TRADER_ECONOMY,
  TraderTierId,
} from '../config/traderEconomy';
import { RawUserRow, toUserRecord, UserRecord } from './schema';
import { WalletRepository } from './walletRepository';

export interface TraderStockOrderRecord {
  id: string;
  traderId: string;
  traderName: string;
  miloId: string;
  tier: TraderTierId;
  requestedCoins: number;
  bonusCoins: number;
  totalCoins: number;
  usdtAmount: number;
  txId: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  reviewedAt: number | null;
}

export interface TraderTransferRecord {
  id: string;
  traderId: string;
  traderName: string;
  buyerId: string;
  buyerMiloId: string;
  buyerName: string;
  units: number;
  coins: number;
  createdAt: number;
}

export interface VerifiedTraderPublic {
  id: string;
  miloId: string;
  username: string;
  countryCode: string;
  countryFlag: string;
  avatarUrl: string;
  traderTier: TraderTierId;
  completedTrades: number;
}

interface RawStockOrderRow {
  id: string;
  trader_id: string;
  trader_name: string;
  milo_id: string;
  tier: string;
  requested_coins: number;
  bonus_coins: number;
  total_coins: number;
  usdt_amount: number;
  tx_id: string;
  status: string;
  created_at: number;
  reviewed_at: number | null;
}

interface RawTransferRow {
  id: string;
  trader_id: string;
  trader_name: string;
  buyer_id: string;
  buyer_milo_id: string;
  buyer_name: string;
  units: number;
  coins: number;
  created_at: number;
}

export class TraderRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly wallet: WalletRepository,
  ) {}

  private getUserRow(id: string): RawUserRow | undefined {
    return this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(id) as RawUserRow | undefined;
  }

  public applyForTrader(userId: string): {
    ok: boolean;
    status: number;
    error?: string;
    user?: UserRecord;
  } {
    const row = this.getUserRow(userId);
    if (!row) return { ok: false, status: 404, error: 'Account not found.' };
    if ((row.face_verified ?? 0) !== 1) {
      return {
        ok: false,
        status: 403,
        error: 'Face Verification (KYC) is required before applying as a Trader.',
      };
    }
    if ((row.is_trader ?? 0) === 1 && row.trader_status === 'verified') {
      return { ok: true, status: 200, user: toUserRecord(row) };
    }
    this.db
      .prepare("UPDATE users SET trader_status = 'pending' WHERE id = ?")
      .run(userId);
    const updated = this.getUserRow(userId);
    return {
      ok: true,
      status: 200,
      user: updated ? toUserRecord(updated) : undefined,
    };
  }

  public adminSetTraderStatus(params: {
    userId: string;
    status: 'verified' | 'rejected' | 'suspended' | 'none';
    tier?: TraderTierId;
  }): UserRecord | null {
    const row = this.getUserRow(params.userId);
    if (!row) return null;
    const isTrader = params.status === 'verified' ? 1 : 0;
    const nextTier = params.tier ?? (row.trader_tier || 'bronze');
    this.db
      .prepare(
        'UPDATE users SET is_trader = ?, trader_status = ?, trader_tier = ? WHERE id = ?',
      )
      .run(isTrader, params.status, nextTier, params.userId);
    const updated = this.getUserRow(params.userId);
    return updated ? toUserRecord(updated) : null;
  }

  public listVerifiedTraders(countryCode?: string): VerifiedTraderPublic[] {
    const rows = this.db
      .prepare(
        `SELECT u.*, (SELECT COUNT(*) FROM trader_transfers t WHERE t.trader_id = u.id) AS trade_count
         FROM users u
         WHERE u.is_trader = 1 AND u.trader_status = 'verified'
         ORDER BY trade_count DESC, u.created_at ASC`,
      )
      .all() as unknown as Array<RawUserRow & { trade_count: number }>;

    const targetCountry = (countryCode ?? '').trim().toUpperCase();
    const mapped = rows.map((r) => ({
      id: r.id,
      miloId: r.milo_id ?? '',
      username: r.username,
      countryCode: r.country_code ?? 'GB',
      countryFlag: r.country_flag,
      avatarUrl: r.avatar_url ?? '',
      traderTier: getTierConfig(r.trader_tier ?? undefined).id,
      completedTrades: Number(r.trade_count ?? 0),
    }));

    if (targetCountry) {
      mapped.sort((a, b) => {
        const aMatch = a.countryCode === targetCountry ? 0 : 1;
        const bMatch = b.countryCode === targetCountry ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
        return b.completedTrades - a.completedTrades;
      });
    }
    return mapped;
  }

  public listPendingTraders(): UserRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM users WHERE trader_status = 'pending' ORDER BY created_at DESC",
      )
      .all() as unknown as RawUserRow[];
    return rows.map((r) => toUserRecord(r));
  }

  public createStockOrder(params: {
    traderId: string;
    requestedCoins: number;
    txId: string;
  }): {
    ok: boolean;
    status: number;
    error?: string;
    order?: TraderStockOrderRecord;
  } {
    const row = this.getUserRow(params.traderId);
    if (!row) return { ok: false, status: 404, error: 'Account not found.' };
    if ((row.is_trader ?? 0) !== 1 || row.trader_status !== 'verified') {
      return {
        ok: false,
        status: 403,
        error: 'Only Verified Traders can purchase wholesale stock.',
      };
    }

    const requested = Math.floor(params.requestedCoins);
    if (
      !Number.isFinite(requested) ||
      requested < TRADER_ECONOMY.minWholesaleCoins ||
      requested % TRADER_ECONOMY.unitSize !== 0
    ) {
      return {
        ok: false,
        status: 400,
        error: `Minimum wholesale order is ${TRADER_ECONOMY.minWholesaleCoins.toLocaleString()} Coins (in 1,000 multiples).`,
      };
    }

    const cleanTx = params.txId.trim();
    if (cleanTx.length < 4) {
      return {
        ok: false,
        status: 400,
        error: 'Please enter your Binance Order ID or TRC-20 TxID.',
      };
    }

    const tier = getTierConfig(row.trader_tier ?? undefined);
    const bonusCoins = Math.round((requested * tier.coinBonusPct) / 100);
    const totalCoins = requested + bonusCoins;
    const usdtAmount = Number(
      ((requested / 100_000) * TRADER_ECONOMY.usdtPer100kCoins).toFixed(2),
    );
    const id = `stk_${randomBytes(5).toString('hex')}`;
    const now = Date.now();

    this.db
      .prepare(
        `INSERT INTO trader_stock_orders (
          id, trader_id, trader_name, milo_id, tier, requested_coins,
          bonus_coins, total_coins, usdt_amount, tx_id, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        id,
        row.id,
        row.username,
        row.milo_id ?? '',
        tier.id,
        requested,
        bonusCoins,
        totalCoins,
        usdtAmount,
        cleanTx,
        now,
      );

    return { ok: true, status: 200, order: this.getStockOrder(id)! };
  }

  public getStockOrder(orderId: string): TraderStockOrderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM trader_stock_orders WHERE id = ?')
      .get(orderId) as RawStockOrderRow | undefined;
    return row ? this.mapStockOrder(row) : null;
  }

  public listStockOrders(traderId?: string, limit = 30): TraderStockOrderRecord[] {
    const rows = traderId
      ? (this.db
          .prepare(
            'SELECT * FROM trader_stock_orders WHERE trader_id = ? ORDER BY created_at DESC LIMIT ?',
          )
          .all(traderId, limit) as unknown as RawStockOrderRow[])
      : (this.db
          .prepare(
            'SELECT * FROM trader_stock_orders ORDER BY created_at DESC LIMIT ?',
          )
          .all(limit) as unknown as RawStockOrderRow[]);
    return rows.map((r) => this.mapStockOrder(r));
  }

  public adminReviewStockOrder(
    orderId: string,
    approve: boolean,
  ): {
    ok: boolean;
    alreadyReviewed?: boolean;
    order: TraderStockOrderRecord | null;
    trader: UserRecord | null;
  } {
    const existing = this.getStockOrder(orderId);
    if (!existing) {
      return { ok: false, order: null, trader: null };
    }
    if (existing.status !== 'pending') {
      const tr = this.getUserRow(existing.traderId);
      return {
        ok: true,
        alreadyReviewed: true,
        order: existing,
        trader: tr ? toUserRecord(tr) : null,
      };
    }

    const nextStatus = approve ? 'approved' : 'rejected';
    const res = this.db
      .prepare(
        "UPDATE trader_stock_orders SET status = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'",
      )
      .run(nextStatus, Date.now(), orderId);

    if (Number(res.changes ?? 0) === 0) {
      return {
        ok: true,
        alreadyReviewed: true,
        order: this.getStockOrder(orderId),
        trader: null,
      };
    }

    if (approve) {
      this.db
        .prepare('UPDATE users SET trader_stock = trader_stock + ? WHERE id = ?')
        .run(existing.totalCoins, existing.traderId);
      this.wallet.recordLedger(
        existing.traderId,
        0,
        0,
        `trader_stock_approved:+${existing.totalCoins}`,
        Date.now(),
      );
    }

    const tr = this.getUserRow(existing.traderId);
    return {
      ok: true,
      order: this.getStockOrder(orderId),
      trader: tr ? toUserRecord(tr) : null,
    };
  }

  public getTodayTransferredCoins(traderId: string): number {
    const startOfUtcDay = new Date();
    startOfUtcDay.setUTCHours(0, 0, 0, 0);
    const row = this.db
      .prepare(
        'SELECT COALESCE(SUM(coins), 0) AS total FROM trader_transfers WHERE trader_id = ? AND created_at >= ?',
      )
      .get(traderId, startOfUtcDay.getTime()) as { total: number } | undefined;
    return Number(row?.total ?? 0);
  }

  public transferBulkToPlayer(params: {
    traderId: string;
    buyerMiloId: string;
    units: number;
  }): {
    ok: boolean;
    status: number;
    error?: string;
    transfer?: TraderTransferRecord;
    trader?: UserRecord;
    buyer?: UserRecord;
  } {
    const traderRow = this.getUserRow(params.traderId);
    if (!traderRow) {
      return { ok: false, status: 404, error: 'Trader account not found.' };
    }
    if (
      (traderRow.is_trader ?? 0) !== 1 ||
      traderRow.trader_status !== 'verified'
    ) {
      return {
        ok: false,
        status: 403,
        error: 'Only Verified Traders can send bulk Coins.',
      };
    }

    const units = Math.trunc(params.units);
    if (
      !Number.isFinite(params.units) ||
      units !== params.units ||
      units < TRADER_ECONOMY.minBulkUnits
    ) {
      return {
        ok: false,
        status: 400,
        error: `Minimum bulk transfer is ${TRADER_ECONOMY.minBulkUnits} × 1,000 (${TRADER_ECONOMY.minBulkCoins.toLocaleString()} Coins).`,
      };
    }

    const cleanMiloId = params.buyerMiloId.trim();
    const buyerRow = this.db
      .prepare('SELECT * FROM users WHERE milo_id = ?')
      .get(cleanMiloId) as RawUserRow | undefined;
    if (!buyerRow) {
      return { ok: false, status: 404, error: 'Buyer Milo ID not found.' };
    }
    if (buyerRow.id === traderRow.id) {
      return {
        ok: false,
        status: 400,
        error: 'Self-transfer is not allowed for Verified Traders.',
      };
    }

    const coins = units * TRADER_ECONOMY.unitSize;
    const currentStock = Number(traderRow.trader_stock ?? 0);
    if (currentStock < coins) {
      return {
        ok: false,
        status: 400,
        error: `Insufficient Trader Stock (${currentStock.toLocaleString()} available).`,
      };
    }

    const tier = getTierConfig(traderRow.trader_tier ?? undefined);
    const usedToday = this.getTodayTransferredCoins(traderRow.id);
    if (usedToday + coins > tier.dailyTransferCap) {
      return {
        ok: false,
        status: 400,
        error: `Exceeds your ${tier.label} daily cap (${tier.dailyTransferCap.toLocaleString()} Coins/day).`,
      };
    }

    const id = `trf_${randomBytes(5).toString('hex')}`;
    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      const dec = this.db
        .prepare(
          'UPDATE users SET trader_stock = trader_stock - ? WHERE id = ? AND trader_stock >= ?',
        )
        .run(coins, traderRow.id, coins);
      if (Number(dec.changes ?? 0) === 0) {
        this.db.exec('ROLLBACK');
        return {
          ok: false,
          status: 400,
          error: 'Insufficient Trader Stock.',
        };
      }

      this.wallet.updateWallet(
        buyerRow.id,
        coins,
        0,
        `trader_buy:${traderRow.username}`,
      );

      this.db
        .prepare(
          `INSERT INTO trader_transfers (
            id, trader_id, trader_name, buyer_id, buyer_milo_id, buyer_name,
            units, coins, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          traderRow.id,
          traderRow.username,
          buyerRow.id,
          buyerRow.milo_id ?? '',
          buyerRow.username,
          units,
          coins,
          now,
        );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const updatedTrader = this.getUserRow(traderRow.id);
    const updatedBuyer = this.getUserRow(buyerRow.id);
    return {
      ok: true,
      status: 200,
      transfer: {
        id,
        traderId: traderRow.id,
        traderName: traderRow.username,
        buyerId: buyerRow.id,
        buyerMiloId: buyerRow.milo_id ?? '',
        buyerName: buyerRow.username,
        units,
        coins,
        createdAt: now,
      },
      trader: updatedTrader ? toUserRecord(updatedTrader) : undefined,
      buyer: updatedBuyer ? toUserRecord(updatedBuyer) : undefined,
    };
  }

  public listTransfersForUser(userId: string, limit = 30): TraderTransferRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM trader_transfers
         WHERE trader_id = ? OR buyer_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(userId, userId, limit) as unknown as RawTransferRow[];
    return rows.map((r) => ({
      id: r.id,
      traderId: r.trader_id,
      traderName: r.trader_name,
      buyerId: r.buyer_id,
      buyerMiloId: r.buyer_milo_id,
      buyerName: r.buyer_name,
      units: r.units,
      coins: r.coins,
      createdAt: r.created_at,
    }));
  }

  private mapStockOrder(r: RawStockOrderRow): TraderStockOrderRecord {
    return {
      id: r.id,
      traderId: r.trader_id,
      traderName: r.trader_name,
      miloId: r.milo_id,
      tier: getTierConfig(r.tier).id,
      requestedCoins: r.requested_coins,
      bonusCoins: r.bonus_coins,
      totalCoins: r.total_coins,
      usdtAmount: r.usdt_amount,
      txId: r.tx_id,
      status:
        r.status === 'approved' || r.status === 'rejected'
          ? r.status
          : 'pending',
      createdAt: r.created_at,
      reviewedAt: r.reviewed_at ?? null,
    };
  }
}
