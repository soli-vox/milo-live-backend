import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  calculateLocalPayout,
  getTierConfig,
  TRADER_ECONOMY,
} from '../config/traderEconomy';
import { RawUserRow, toUserRecord, UserRecord } from './schema';
import { WalletRepository } from './walletRepository';

export type BeansEscrowStatus =
  | 'escrow_locked'
  | 'trader_paid'
  | 'completed'
  | 'cancelled'
  | 'disputed';

export interface BeansEscrowOrderRecord {
  id: string;
  receiverId: string;
  receiverName: string;
  receiverMiloId: string;
  receiverCountry: string;
  traderId: string;
  traderName: string;
  mode: 'cash' | 'coins';
  beans: number;
  coinsAmount: number;
  localCurrency: string;
  localAmount: number;
  payoutDetails: string;
  paymentRef: string;
  status: BeansEscrowStatus;
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
}

interface RawEscrowRow {
  id: string;
  receiver_id: string;
  receiver_name: string;
  receiver_milo_id: string;
  receiver_country: string;
  trader_id: string;
  trader_name: string;
  mode: string;
  beans: number;
  coins_amount: number;
  local_currency: string;
  local_amount: number;
  payout_details: string;
  payment_ref: string;
  status: string;
  expires_at: number;
  created_at: number;
  updated_at: number;
}

export class BeansExchangeRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly wallet: WalletRepository,
  ) {}

  private getUserRow(id: string): RawUserRow | undefined {
    return this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(id) as RawUserRow | undefined;
  }

  /**
   * Auto-unlocks expired (24h+) unpaid escrow orders back to the Receiver's Beans wallet.
   */
  public expireStaleEscrows(): number {
    const now = Date.now();
    const stale = this.db
      .prepare(
        "SELECT * FROM beans_escrow_orders WHERE status = 'escrow_locked' AND expires_at <= ?",
      )
      .all(now) as unknown as RawEscrowRow[];

    let count = 0;
    for (const row of stale) {
      this.db.exec('BEGIN');
      try {
        const res = this.db
          .prepare(
            "UPDATE beans_escrow_orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'escrow_locked'",
          )
          .run(now, row.id);
        if (Number(res.changes ?? 0) > 0) {
          this.db
            .prepare(
              'UPDATE users SET beans = beans + ?, beans_escrow = MAX(0, beans_escrow - ?) WHERE id = ?',
            )
            .run(row.beans, row.beans, row.receiver_id);
          count += 1;
        }
        this.db.exec('COMMIT');
      } catch {
        this.db.exec('ROLLBACK');
      }
    }
    return count;
  }

  public createEscrowCashout(params: {
    receiverId: string;
    traderId: string;
    beans: number;
    payoutDetails: string;
  }): {
    ok: boolean;
    status: number;
    error?: string;
    order?: BeansEscrowOrderRecord;
    receiver?: UserRecord;
  } {
    this.expireStaleEscrows();
    const receiver = this.getUserRow(params.receiverId);
    if (!receiver) {
      return { ok: false, status: 404, error: 'Account not found.' };
    }
    if ((receiver.face_verified ?? 0) !== 1) {
      return {
        ok: false,
        status: 403,
        error: 'Face Verification (KYC) is required before cashing out Beans.',
      };
    }

    const trader = this.getUserRow(params.traderId);
    if (
      !trader ||
      (trader.is_trader ?? 0) !== 1 ||
      trader.trader_status !== 'verified'
    ) {
      return { ok: false, status: 404, error: 'Verified Trader not found.' };
    }
    if (trader.id === receiver.id) {
      return {
        ok: false,
        status: 400,
        error: 'You cannot cash out Beans to your own Trader account.',
      };
    }

    const beans = Math.floor(params.beans);
    if (!Number.isFinite(beans) || beans < TRADER_ECONOMY.minBeansCashout) {
      return {
        ok: false,
        status: 400,
        error: `Minimum Beans cash-out is ${TRADER_ECONOMY.minBeansCashout.toLocaleString()} Beans.`,
      };
    }
    if (receiver.beans < beans) {
      return { ok: false, status: 400, error: 'Insufficient Beans balance.' };
    }
    const cleanPayout = params.payoutDetails.trim();
    if (cleanPayout.length < 4) {
      return {
        ok: false,
        status: 400,
        error: 'Enter your local wallet or bank payout details.',
      };
    }

    const payout = calculateLocalPayout(beans, receiver.country_code ?? 'US');
    const id = `esc_${randomBytes(5).toString('hex')}`;
    const now = Date.now();
    const expiresAt = now + TRADER_ECONOMY.escrowTimeoutMs;

    this.db.exec('BEGIN');
    try {
      const dec = this.db
        .prepare(
          'UPDATE users SET beans = beans - ?, beans_escrow = beans_escrow + ? WHERE id = ? AND beans >= ?',
        )
        .run(beans, beans, receiver.id, beans);
      if (Number(dec.changes ?? 0) === 0) {
        this.db.exec('ROLLBACK');
        return { ok: false, status: 400, error: 'Insufficient Beans balance.' };
      }

      this.db
        .prepare(
          `INSERT INTO beans_escrow_orders (
            id, receiver_id, receiver_name, receiver_milo_id, receiver_country,
            trader_id, trader_name, mode, beans, coins_amount, local_currency,
            local_amount, payout_details, payment_ref, status, expires_at,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'cash', ?, 0, ?, ?, ?, '', 'escrow_locked', ?, ?, ?)`,
        )
        .run(
          id,
          receiver.id,
          receiver.username,
          receiver.milo_id ?? '',
          receiver.country_code ?? 'US',
          trader.id,
          trader.username,
          beans,
          payout.currency,
          payout.amount,
          cleanPayout,
          expiresAt,
          now,
          now,
        );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const updated = this.getUserRow(receiver.id);
    return {
      ok: true,
      status: 200,
      order: this.getOrder(id)!,
      receiver: updated ? toUserRecord(updated) : undefined,
    };
  }

  public traderMarkPaid(params: {
    traderId: string;
    orderId: string;
    paymentRef: string;
  }): { ok: boolean; status: number; error?: string; order?: BeansEscrowOrderRecord } {
    const order = this.getOrder(params.orderId);
    if (!order || order.traderId !== params.traderId) {
      return { ok: false, status: 404, error: 'Escrow order not found.' };
    }
    if (order.status !== 'escrow_locked') {
      return {
        ok: false,
        status: 400,
        error: `Order is already ${order.status}.`,
      };
    }
    const cleanRef = params.paymentRef.trim();
    if (cleanRef.length < 3) {
      return {
        ok: false,
        status: 400,
        error: 'Enter your local payment reference / receipt ID.',
      };
    }
    this.db
      .prepare(
        "UPDATE beans_escrow_orders SET status = 'trader_paid', payment_ref = ?, updated_at = ? WHERE id = ?",
      )
      .run(cleanRef, Date.now(), order.id);
    return { ok: true, status: 200, order: this.getOrder(order.id)! };
  }

  public receiverConfirmCashReceived(params: {
    receiverId: string;
    orderId: string;
  }): {
    ok: boolean;
    status: number;
    error?: string;
    order?: BeansEscrowOrderRecord;
    receiver?: UserRecord;
    trader?: UserRecord;
  } {
    const order = this.getOrder(params.orderId);
    if (!order || order.receiverId !== params.receiverId) {
      return { ok: false, status: 404, error: 'Escrow order not found.' };
    }
    if (order.status !== 'trader_paid' && order.status !== 'escrow_locked') {
      return {
        ok: false,
        status: 400,
        error: `Order cannot be confirmed in status: ${order.status}.`,
      };
    }

    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      const upd = this.db
        .prepare(
          "UPDATE beans_escrow_orders SET status = 'completed', updated_at = ? WHERE id = ? AND status IN ('escrow_locked', 'trader_paid')",
        )
        .run(now, order.id);
      if (Number(upd.changes ?? 0) === 0) {
        this.db.exec('ROLLBACK');
        return { ok: false, status: 409, error: 'Order already finalized.' };
      }

      this.db
        .prepare(
          'UPDATE users SET beans_escrow = MAX(0, beans_escrow - ?) WHERE id = ?',
        )
        .run(order.beans, order.receiverId);

      this.db
        .prepare('UPDATE users SET beans = beans + ? WHERE id = ?')
        .run(order.beans, order.traderId);

      this.wallet.recordLedger(
        order.receiverId,
        0,
        -order.beans,
        `beans_cashout:${order.traderName}`,
        now,
      );
      this.wallet.recordLedger(
        order.traderId,
        0,
        order.beans,
        `trader_beans_in:${order.receiverName}`,
        now,
      );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const rec = this.getUserRow(order.receiverId);
    const tr = this.getUserRow(order.traderId);
    return {
      ok: true,
      status: 200,
      order: this.getOrder(order.id)!,
      receiver: rec ? toUserRecord(rec) : undefined,
      trader: tr ? toUserRecord(tr) : undefined,
    };
  }

  public receiverCancelOrDispute(params: {
    receiverId: string;
    orderId: string;
  }): {
    ok: boolean;
    status: number;
    error?: string;
    order?: BeansEscrowOrderRecord;
    receiver?: UserRecord;
  } {
    const order = this.getOrder(params.orderId);
    if (!order || order.receiverId !== params.receiverId) {
      return { ok: false, status: 404, error: 'Escrow order not found.' };
    }
    const now = Date.now();
    if (order.status === 'escrow_locked') {
      this.db.exec('BEGIN');
      try {
        this.db
          .prepare(
            "UPDATE beans_escrow_orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'escrow_locked'",
          )
          .run(now, order.id);
        this.db
          .prepare(
            'UPDATE users SET beans = beans + ?, beans_escrow = MAX(0, beans_escrow - ?) WHERE id = ?',
          )
          .run(order.beans, order.beans, order.receiverId);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    } else if (order.status === 'trader_paid') {
      this.db
        .prepare(
          "UPDATE beans_escrow_orders SET status = 'disputed', updated_at = ? WHERE id = ?",
        )
        .run(now, order.id);
    } else {
      return {
        ok: false,
        status: 400,
        error: `Cannot cancel order in status ${order.status}.`,
      };
    }

    const rec = this.getUserRow(order.receiverId);
    return {
      ok: true,
      status: 200,
      order: this.getOrder(order.id)!,
      receiver: rec ? toUserRecord(rec) : undefined,
    };
  }

  /**
   * Atomic Beans -> Playable Coins swap with a Verified Trader (100K Beans = 60K Coins).
   */
  public swapBeansToCoinsViaTrader(params: {
    receiverId: string;
    traderId: string;
    beans: number;
  }): {
    ok: boolean;
    status: number;
    error?: string;
    order?: BeansEscrowOrderRecord;
    receiver?: UserRecord;
    trader?: UserRecord;
  } {
    const receiver = this.getUserRow(params.receiverId);
    if (!receiver) {
      return { ok: false, status: 404, error: 'Account not found.' };
    }
    if ((receiver.face_verified ?? 0) !== 1) {
      return {
        ok: false,
        status: 403,
        error: 'Face Verification (KYC) is required before swapping Beans.',
      };
    }
    const trader = this.getUserRow(params.traderId);
    if (
      !trader ||
      (trader.is_trader ?? 0) !== 1 ||
      trader.trader_status !== 'verified'
    ) {
      return { ok: false, status: 404, error: 'Verified Trader not found.' };
    }
    if (trader.id === receiver.id) {
      return {
        ok: false,
        status: 400,
        error: 'Self-swap is not allowed.',
      };
    }

    const beans = Math.floor(params.beans);
    if (!Number.isFinite(beans) || beans < TRADER_ECONOMY.minBeansCashout) {
      return {
        ok: false,
        status: 400,
        error: `Minimum swap is ${TRADER_ECONOMY.minBeansCashout.toLocaleString()} Beans.`,
      };
    }
    if (receiver.beans < beans) {
      return { ok: false, status: 400, error: 'Insufficient Beans balance.' };
    }

    const coins = Math.floor(beans * TRADER_ECONOMY.beansToCoinsRate);
    if (Number(trader.trader_stock ?? 0) < coins) {
      return {
        ok: false,
        status: 400,
        error: `Trader does not have enough stock (${coins.toLocaleString()} Coins needed).`,
      };
    }

    const id = `swp_${randomBytes(5).toString('hex')}`;
    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      const decBeans = this.db
        .prepare('UPDATE users SET beans = beans - ? WHERE id = ? AND beans >= ?')
        .run(beans, receiver.id, beans);
      const decStock = this.db
        .prepare(
          'UPDATE users SET trader_stock = trader_stock - ?, beans = beans + ? WHERE id = ? AND trader_stock >= ?',
        )
        .run(coins, beans, trader.id, coins);
      if (
        Number(decBeans.changes ?? 0) === 0 ||
        Number(decStock.changes ?? 0) === 0
      ) {
        this.db.exec('ROLLBACK');
        return { ok: false, status: 400, error: 'Swap balance check failed.' };
      }

      this.db
        .prepare('UPDATE users SET coins = coins + ? WHERE id = ?')
        .run(coins, receiver.id);

      this.db
        .prepare(
          `INSERT INTO beans_escrow_orders (
            id, receiver_id, receiver_name, receiver_milo_id, receiver_country,
            trader_id, trader_name, mode, beans, coins_amount, local_currency,
            local_amount, payout_details, payment_ref, status, expires_at,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'coins', ?, ?, 'COINS', 0, 'Atomic Swap', 'atomic', 'completed', ?, ?, ?)`,
        )
        .run(
          id,
          receiver.id,
          receiver.username,
          receiver.milo_id ?? '',
          receiver.country_code ?? 'US',
          trader.id,
          trader.username,
          beans,
          coins,
          now,
          now,
          now,
        );

      this.wallet.recordLedger(
        receiver.id,
        coins,
        -beans,
        `beans_to_coins:${trader.username}`,
        now,
      );
      this.wallet.recordLedger(
        trader.id,
        0,
        beans,
        `trader_swap_in:${receiver.username}`,
        now,
      );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const rec = this.getUserRow(receiver.id);
    const tr = this.getUserRow(trader.id);
    return {
      ok: true,
      status: 200,
      order: this.getOrder(id)!,
      receiver: rec ? toUserRecord(rec) : undefined,
      trader: tr ? toUserRecord(tr) : undefined,
    };
  }

  /**
   * Verified Trader recycles collected Beans back into wholesale trader_stock
   * with their Tier Beans Commission (+3% Bronze / +4% Silver / +5% Gold).
   */
  public traderRecycleBeansToStock(params: {
    traderId: string;
    beans: number;
  }): {
    ok: boolean;
    status: number;
    error?: string;
    baseCoins?: number;
    commissionCoins?: number;
    totalStockCoins?: number;
    trader?: UserRecord;
  } {
    const trader = this.getUserRow(params.traderId);
    if (
      !trader ||
      (trader.is_trader ?? 0) !== 1 ||
      trader.trader_status !== 'verified'
    ) {
      return {
        ok: false,
        status: 403,
        error: 'Only Verified Traders can recycle Beans into Wholesale Stock.',
      };
    }

    const beans = Math.floor(params.beans);
    if (!Number.isFinite(beans) || beans < TRADER_ECONOMY.minTraderRecycleBeans) {
      return {
        ok: false,
        status: 400,
        error: `Minimum recycle amount is ${TRADER_ECONOMY.minTraderRecycleBeans.toLocaleString()} Beans.`,
      };
    }
    if (trader.beans < beans) {
      return { ok: false, status: 400, error: 'Insufficient Trader Beans.' };
    }

    const tier = getTierConfig(trader.trader_tier ?? undefined);
    const baseCoins = Math.floor(beans * TRADER_ECONOMY.beansToCoinsRate);
    const commissionCoins = Math.floor(
      (baseCoins * tier.beansCommissionPct) / 100,
    );
    const totalStockCoins = baseCoins + commissionCoins;
    const now = Date.now();

    this.db.exec('BEGIN');
    try {
      const res = this.db
        .prepare(
          'UPDATE users SET beans = beans - ?, trader_stock = trader_stock + ? WHERE id = ? AND beans >= ?',
        )
        .run(beans, totalStockCoins, trader.id, beans);
      if (Number(res.changes ?? 0) === 0) {
        this.db.exec('ROLLBACK');
        return { ok: false, status: 400, error: 'Insufficient Trader Beans.' };
      }
      this.wallet.recordLedger(
        trader.id,
        0,
        -beans,
        `trader_recycle_stock:+${totalStockCoins}`,
        now,
      );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const updated = this.getUserRow(trader.id);
    return {
      ok: true,
      status: 200,
      baseCoins,
      commissionCoins,
      totalStockCoins,
      trader: updated ? toUserRecord(updated) : undefined,
    };
  }

  public adminResolveDispute(params: {
    orderId: string;
    releaseToTrader: boolean;
  }): { ok: boolean; order: BeansEscrowOrderRecord | null } {
    const order = this.getOrder(params.orderId);
    if (!order || (order.status !== 'disputed' && order.status !== 'trader_paid')) {
      return { ok: false, order };
    }
    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      if (params.releaseToTrader) {
        this.db
          .prepare(
            "UPDATE beans_escrow_orders SET status = 'completed', updated_at = ? WHERE id = ?",
          )
          .run(now, order.id);
        this.db
          .prepare(
            'UPDATE users SET beans_escrow = MAX(0, beans_escrow - ?) WHERE id = ?',
          )
          .run(order.beans, order.receiverId);
        this.db
          .prepare('UPDATE users SET beans = beans + ? WHERE id = ?')
          .run(order.beans, order.traderId);
      } else {
        this.db
          .prepare(
            "UPDATE beans_escrow_orders SET status = 'cancelled', updated_at = ? WHERE id = ?",
          )
          .run(now, order.id);
        this.db
          .prepare(
            'UPDATE users SET beans = beans + ?, beans_escrow = MAX(0, beans_escrow - ?) WHERE id = ?',
          )
          .run(order.beans, order.beans, order.receiverId);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return { ok: true, order: this.getOrder(order.id) };
  }

  public getOrder(id: string): BeansEscrowOrderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM beans_escrow_orders WHERE id = ?')
      .get(id) as RawEscrowRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public listOrdersForUser(userId: string, limit = 30): BeansEscrowOrderRecord[] {
    this.expireStaleEscrows();
    const rows = this.db
      .prepare(
        `SELECT * FROM beans_escrow_orders
         WHERE receiver_id = ? OR trader_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(userId, userId, limit) as unknown as RawEscrowRow[];
    return rows.map((r) => this.mapRow(r));
  }

  private mapRow(r: RawEscrowRow): BeansEscrowOrderRecord {
    const status: BeansEscrowStatus =
      r.status === 'trader_paid' ||
      r.status === 'completed' ||
      r.status === 'cancelled' ||
      r.status === 'disputed'
        ? r.status
        : 'escrow_locked';
    return {
      id: r.id,
      receiverId: r.receiver_id,
      receiverName: r.receiver_name,
      receiverMiloId: r.receiver_milo_id,
      receiverCountry: r.receiver_country,
      traderId: r.trader_id,
      traderName: r.trader_name,
      mode: r.mode === 'coins' ? 'coins' : 'cash',
      beans: r.beans,
      coinsAmount: r.coins_amount,
      localCurrency: r.local_currency,
      localAmount: r.local_amount,
      payoutDetails: r.payout_details,
      paymentRef: r.payment_ref,
      status,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }
}
