import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { CoinPack } from './paymentGateway';
import { UserRecord } from './schema';
import { WalletRepository } from './walletRepository';

export const INTERNATIONAL_COIN_PACKS: readonly CoinPack[] = [
  {
    id: 'pack_starter',
    coins: 5000,
    bonusCoins: 500,
    priceUsdCents: 99,
    label: 'Starter Pack',
  },
  {
    id: 'pack_party',
    coins: 25000,
    bonusCoins: 3000,
    priceUsdCents: 499,
    label: 'Party Pack',
    tag: 'POPULAR',
  },
  {
    id: 'pack_vip',
    coins: 65000,
    bonusCoins: 10000,
    priceUsdCents: 1199,
    label: 'VIP Pack',
  },
  {
    id: 'pack_royal',
    coins: 150000,
    bonusCoins: 30000,
    priceUsdCents: 2499,
    label: 'Royal Pack',
    tag: 'BEST VALUE',
  },
  {
    id: 'pack_luxury',
    coins: 400000,
    bonusCoins: 100000,
    priceUsdCents: 5999,
    label: 'Luxury Pack',
  },
  {
    id: 'pack_whale',
    coins: 1000000,
    bonusCoins: 300000,
    priceUsdCents: 13999,
    label: 'Emperor Pack',
    tag: '+30% BONUS',
  },
];

export interface PaymentOrderRecord {
  id: string;
  userId: string;
  miloId: string;
  providerId: string;
  packId: string;
  coins: number;
  bonusCoins: number;
  amountUsdCents: number;
  currency: string;
  status: 'pending' | 'completed' | 'failed';
  providerRef: string;
  createdAt: number;
  completedAt: number | null;
}

interface RawOrderRow {
  id: string;
  user_id: string;
  milo_id: string;
  provider_id: string;
  pack_id: string;
  coins: number;
  bonus_coins: number;
  amount_usd_cents: number;
  currency: string;
  status: string;
  provider_ref: string;
  created_at: number;
  completed_at: number | null;
}

export class PaymentRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly wallet: WalletRepository,
  ) {}

  public getPack(packId: string): CoinPack | undefined {
    return INTERNATIONAL_COIN_PACKS.find((p) => p.id === packId);
  }

  public createOrder(params: {
    userId: string;
    miloId: string;
    providerId: string;
    pack: CoinPack;
    currency: string;
  }): PaymentOrderRecord {
    const id = `ord_${randomBytes(6).toString('hex')}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO payment_orders (
          id, user_id, milo_id, provider_id, pack_id, coins, bonus_coins,
          amount_usd_cents, currency, status, provider_ref, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?)`,
      )
      .run(
        id,
        params.userId,
        params.miloId,
        params.providerId,
        params.pack.id,
        params.pack.coins,
        params.pack.bonusCoins,
        params.pack.priceUsdCents,
        params.currency,
        now,
      );
    return this.getOrder(id)!;
  }

  public getOrder(orderId: string): PaymentOrderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM payment_orders WHERE id = ?')
      .get(orderId) as RawOrderRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public listUserOrders(userId: string, limit = 20): PaymentOrderRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM payment_orders
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(userId, limit) as unknown as RawOrderRow[];
    return rows.map((r) => this.mapRow(r));
  }

  /**
   * Idempotently marks a pending order as completed and credits coins + bonusCoins once.
   */
  public completeOrder(
    orderId: string,
    providerRef: string,
  ): {
    completed: boolean;
    alreadyCompleted: boolean;
    order: PaymentOrderRecord | null;
    user: UserRecord | null;
  } {
    const existing = this.getOrder(orderId);
    if (!existing) {
      return { completed: false, alreadyCompleted: false, order: null, user: null };
    }
    if (existing.status === 'completed') {
      return {
        completed: false,
        alreadyCompleted: true,
        order: existing,
        user: null,
      };
    }

    const now = Date.now();
    const res = this.db
      .prepare(
        `UPDATE payment_orders
         SET status = 'completed', provider_ref = ?, completed_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(providerRef, now, orderId);

    if (Number(res.changes ?? 0) === 0) {
      return {
        completed: false,
        alreadyCompleted: true,
        order: this.getOrder(orderId),
        user: null,
      };
    }

    const totalCoins = existing.coins + existing.bonusCoins;
    const updatedUser = this.wallet.updateWallet(
      existing.userId,
      totalCoins,
      0,
      `recharge:${existing.providerId}`,
    );

    return {
      completed: true,
      alreadyCompleted: false,
      order: this.getOrder(orderId),
      user: updatedUser,
    };
  }

  private mapRow(r: RawOrderRow): PaymentOrderRecord {
    return {
      id: r.id,
      userId: r.user_id,
      miloId: r.milo_id,
      providerId: r.provider_id,
      packId: r.pack_id,
      coins: r.coins,
      bonusCoins: r.bonus_coins,
      amountUsdCents: r.amount_usd_cents,
      currency: r.currency,
      status:
        r.status === 'completed' || r.status === 'failed'
          ? r.status
          : 'pending',
      providerRef: r.provider_ref,
      createdAt: r.created_at,
      completedAt: r.completed_at ?? null,
    };
  }
}
