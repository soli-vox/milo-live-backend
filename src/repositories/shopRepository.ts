import { DatabaseSync } from 'node:sqlite';
import { RawUserRow, toUserRecord, UserRecord } from './schema';
import { WalletRepository } from './walletRepository';

export type ShopCategory = 'frame' | 'ride' | 'vanity_id';

export interface ShopCatalogItem {
  id: string;
  category: ShopCategory;
  name: string;
  subtitle: string;
  emoji: string;
  value: string;
  priceCoins: number;
  accentHex: string;
  badge?: string;
}

export interface ShopItemView extends ShopCatalogItem {
  owned: boolean;
  equipped: boolean;
  taken: boolean;
}

export const MILO_SHOP_CATALOG: ShopCatalogItem[] = [
  // ---- Avatar Frames (100% owner margin) ----
  {
    id: 'frame_silver',
    category: 'frame',
    name: 'Silver Halo',
    subtitle: 'Polished chrome avatar ring in all rooms',
    emoji: '🥈',
    value: 'silver',
    priceCoins: 1500,
    accentHex: '#CBD5E1',
  },
  {
    id: 'frame_violet',
    category: 'frame',
    name: 'Royal Violet Aura',
    subtitle: 'Glowing amethyst halo around your seat',
    emoji: '💜',
    value: 'violet',
    priceCoins: 4000,
    accentHex: '#A855F7',
  },
  {
    id: 'frame_gold',
    category: 'frame',
    name: 'Imperial Gold Crown',
    subtitle: 'Signature golden VIP seat ring',
    emoji: '👑',
    value: 'gold',
    priceCoins: 8000,
    accentHex: '#FACC15',
    badge: 'POPULAR',
  },
  {
    id: 'frame_neon_dragon',
    category: 'frame',
    name: 'Neon Dragon Flame',
    subtitle: 'Ultra-rare emerald & gold mythic halo',
    emoji: '🐉',
    value: 'neon_dragon',
    priceCoins: 25000,
    accentHex: '#10B981',
    badge: 'MYTHIC',
  },

  // ---- Entrance Rides (Broadcasted on room join!) ----
  {
    id: 'ride_royal_cruiser',
    category: 'ride',
    name: 'Royal Cruiser',
    subtitle: 'Arrive in style with a sapphire VIP banner',
    emoji: '🚘',
    value: 'royal_cruiser',
    priceCoins: 5000,
    accentHex: '#38BDF8',
  },
  {
    id: 'ride_golden_hypercar',
    category: 'ride',
    name: 'Golden Hypercar',
    subtitle: 'Full-width golden supercar entrance banner',
    emoji: '🏎️',
    value: 'golden_hypercar',
    priceCoins: 15000,
    accentHex: '#FACC15',
    badge: 'HOT',
  },
  {
    id: 'ride_imperial_dragon',
    category: 'ride',
    name: 'Imperial Dragon',
    subtitle: 'Legendary dragon glides across the party',
    emoji: '🐉',
    value: 'imperial_dragon',
    priceCoins: 35000,
    accentHex: '#F97316',
    badge: 'VIP',
  },
  {
    id: 'ride_private_jet',
    category: 'ride',
    name: 'Private Jet VIP',
    subtitle: 'Ultimate billionaire jet entrance announcement',
    emoji: '🛩️',
    value: 'private_jet',
    priceCoins: 60000,
    accentHex: '#EC4899',
    badge: 'ELITE',
  },

  // ---- Vanity VIP Milo IDs (Exclusive 1-of-1 IDs) ----
  {
    id: 'vid_20262026',
    category: 'vanity_id',
    name: 'VIP ID 20262026',
    subtitle: 'Limited 2026 signature Milo ID',
    emoji: '🏆',
    value: '20262026',
    priceCoins: 20000,
    accentHex: '#38BDF8',
  },
  {
    id: 'vid_11112222',
    category: 'vanity_id',
    name: 'VIP ID 11112222',
    subtitle: 'Double-quad clean sequence ID',
    emoji: '✨',
    value: '11112222',
    priceCoins: 25000,
    accentHex: '#A855F7',
  },
  {
    id: 'vid_55551111',
    category: 'vanity_id',
    name: 'VIP ID 55551111',
    subtitle: 'High-roller symmetry Milo ID',
    emoji: '⚡',
    value: '55551111',
    priceCoins: 30000,
    accentHex: '#10B981',
  },
  {
    id: 'vid_77770000',
    category: 'vanity_id',
    name: 'VIP ID 77770000',
    subtitle: 'Lucky 7s billionaire Milo ID',
    emoji: '💎',
    value: '77770000',
    priceCoins: 50000,
    accentHex: '#FACC15',
    badge: 'RARE',
  },
  {
    id: 'vid_99990000',
    category: 'vanity_id',
    name: 'VIP ID 99990000',
    subtitle: 'Royal 9s prestige Milo ID',
    emoji: '🔥',
    value: '99990000',
    priceCoins: 50000,
    accentHex: '#F97316',
    badge: 'RARE',
  },
  {
    id: 'vid_88888888',
    category: 'vanity_id',
    name: 'VIP ID 88888888',
    subtitle: 'Supreme all-8s Emperor Milo ID',
    emoji: '👑',
    value: '88888888',
    priceCoins: 100000,
    accentHex: '#FACC15',
    badge: '1 OF 1',
  },
];

export class ShopRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly wallet: WalletRepository,
  ) {}

  private getUserById(id: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(id) as RawUserRow | undefined;
    return row ? toUserRecord(row) : null;
  }

  public getItem(itemId: string): ShopCatalogItem | undefined {
    return MILO_SHOP_CATALOG.find((item) => item.id === itemId);
  }

  public listCatalog(user: UserRecord): ShopItemView[] {
    const ownedSet = new Set(user.ownedItems);
    const vanityValues = MILO_SHOP_CATALOG.filter(
      (i) => i.category === 'vanity_id',
    ).map((i) => i.value);

    const takenByOther = new Set<string>();
    for (const val of vanityValues) {
      const holder = this.db
        .prepare('SELECT id FROM users WHERE milo_id = ?')
        .get(val) as { id: string } | undefined;
      if (holder && holder.id !== user.id) {
        takenByOther.add(val);
      }
    }

    return MILO_SHOP_CATALOG.map((item) => {
      const isVanityOwned =
        item.category === 'vanity_id' && user.miloId === item.value;
      const owned = ownedSet.has(item.id) || isVanityOwned;
      const equipped =
        (item.category === 'frame' && user.frame === item.value) ||
        (item.category === 'ride' && user.activeRide === item.value) ||
        isVanityOwned;
      const taken =
        item.category === 'vanity_id' && takenByOther.has(item.value);
      return { ...item, owned, equipped, taken };
    });
  }

  public buyItem(
    userId: string,
    itemId: string,
  ): {
    ok: boolean;
    error?: string;
    item?: ShopCatalogItem;
    user?: UserRecord;
  } {
    const item = this.getItem(itemId);
    if (!item) return { ok: false, error: 'Shop item not found.' };

    const user = this.getUserById(userId);
    if (!user) return { ok: false, error: 'Account not found.' };

    const ownedSet = new Set(user.ownedItems);
    if (
      ownedSet.has(item.id) ||
      (item.category === 'vanity_id' && user.miloId === item.value)
    ) {
      return { ok: false, error: 'You already own this item.' };
    }

    if (item.category === 'vanity_id') {
      const holder = this.db
        .prepare('SELECT id FROM users WHERE milo_id = ?')
        .get(item.value) as { id: string } | undefined;
      if (holder && holder.id !== user.id) {
        return {
          ok: false,
          error: `VIP ID ${item.value} is already claimed by another player.`,
        };
      }
    }

    if (user.coins < item.priceCoins) {
      return {
        ok: false,
        error: `Need ${item.priceCoins.toLocaleString()} Coins (you have ${user.coins.toLocaleString()}).`,
      };
    }

    // 100% owner margin: atomic coin debit (prevents double-spend), 0 Beans payout
    if (!this.wallet.debitCoinsAtomic(userId, item.priceCoins, `shop_buy:${item.id}`)) {
      return {
        ok: false,
        error: `Need ${item.priceCoins.toLocaleString()} Coins (you have ${user.coins.toLocaleString()}).`,
      };
    }

    ownedSet.add(item.id);
    const nextOwnedJson = JSON.stringify(Array.from(ownedSet));

    if (item.category === 'frame') {
      this.db
        .prepare('UPDATE users SET frame = ?, owned_items = ? WHERE id = ?')
        .run(item.value, nextOwnedJson, userId);
    } else if (item.category === 'ride') {
      this.db
        .prepare(
          'UPDATE users SET active_ride = ?, owned_items = ? WHERE id = ?',
        )
        .run(item.value, nextOwnedJson, userId);
    } else if (item.category === 'vanity_id') {
      this.db
        .prepare('UPDATE users SET milo_id = ?, owned_items = ? WHERE id = ?')
        .run(item.value, nextOwnedJson, userId);
    }

    const updated = this.getUserById(userId)!;
    return { ok: true, item, user: updated };
  }

  public equipItem(
    userId: string,
    itemId: string,
    category?: ShopCategory,
  ): { ok: boolean; error?: string; user?: UserRecord } {
    const user = this.getUserById(userId);
    if (!user) return { ok: false, error: 'Account not found.' };

    if (itemId === 'none') {
      if (category === 'ride') {
        this.db
          .prepare("UPDATE users SET active_ride = '' WHERE id = ?")
          .run(userId);
      } else {
        this.db
          .prepare("UPDATE users SET frame = 'none' WHERE id = ?")
          .run(userId);
      }
      return { ok: true, user: this.getUserById(userId)! };
    }

    const item = this.getItem(itemId);
    if (!item) return { ok: false, error: 'Shop item not found.' };

    if (!user.ownedItems.includes(item.id)) {
      return { ok: false, error: 'Purchase this item before equipping it.' };
    }

    if (item.category === 'frame') {
      this.db
        .prepare('UPDATE users SET frame = ? WHERE id = ?')
        .run(item.value, userId);
    } else if (item.category === 'ride') {
      this.db
        .prepare('UPDATE users SET active_ride = ? WHERE id = ?')
        .run(item.value, userId);
    } else {
      return { ok: false, error: 'Vanity IDs are applied immediately on purchase.' };
    }

    return { ok: true, user: this.getUserById(userId)! };
  }
}
