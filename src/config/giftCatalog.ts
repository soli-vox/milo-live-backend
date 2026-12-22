export type ServerGiftCategory = 'Hot' | 'Lucky' | 'Luxury';

export interface ServerGiftDef {
  id: string;
  icon: string;
  name: string;
  cost: number;
  category: ServerGiftCategory;
  minWealthLevel: number;
}

export const SERVER_GIFT_CATALOG: readonly ServerGiftDef[] = [
  // Hot
  { id: 'rose', icon: '🌹', name: 'Rose', cost: 10, category: 'Hot', minWealthLevel: 1 },
  { id: 'coffee', icon: '☕', name: 'Coffee', cost: 20, category: 'Hot', minWealthLevel: 1 },
  { id: 'toast', icon: '🥂', name: 'Toast', cost: 25, category: 'Hot', minWealthLevel: 1 },
  { id: 'lollipop', icon: '🍭', name: 'Lollipop', cost: 35, category: 'Hot', minWealthLevel: 1 },
  { id: 'heart', icon: '🫰', name: 'Finger Heart', cost: 40, category: 'Hot', minWealthLevel: 1 },
  { id: 'crown', icon: '👑', name: 'Crown', cost: 50, category: 'Hot', minWealthLevel: 1 },
  { id: 'gem', icon: '💎', name: 'Gem', cost: 100, category: 'Hot', minWealthLevel: 1 },
  { id: 'fireworks', icon: '🎆', name: 'Fireworks', cost: 150, category: 'Hot', minWealthLevel: 1 },
  { id: 'love_letter', icon: '💌', name: 'Love Letter', cost: 250, category: 'Hot', minWealthLevel: 1 },
  { id: 'ring', icon: '💍', name: 'Diamond Ring', cost: 500, category: 'Hot', minWealthLevel: 1 },
  { id: 'champagne', icon: '🍾', name: 'Champagne', cost: 800, category: 'Hot', minWealthLevel: 1 },

  // Lucky
  { id: 'donut', icon: '🍩', name: 'Lucky Donut', cost: 15, category: 'Lucky', minWealthLevel: 1 },
  { id: 'kiss', icon: '😘', name: 'Lucky Kiss', cost: 30, category: 'Lucky', minWealthLevel: 1 },
  { id: 'duck', icon: '🦆', name: 'Lucky Duck', cost: 60, category: 'Lucky', minWealthLevel: 1 },
  { id: 'cat', icon: '🐱', name: 'Lucky Cat', cost: 80, category: 'Lucky', minWealthLevel: 1 },
  { id: 'clover', icon: '🍀', name: 'Lucky Clover', cost: 100, category: 'Lucky', minWealthLevel: 1 },
  { id: 'star', icon: '🌟', name: 'Lucky Star', cost: 120, category: 'Lucky', minWealthLevel: 1 },
  { id: 'dice', icon: '🎲', name: 'Lucky Dice', cost: 200, category: 'Lucky', minWealthLevel: 1 },
  { id: 'horseshoe', icon: '🧲', name: 'Lucky Charm', cost: 500, category: 'Lucky', minWealthLevel: 1 },
  { id: 'chest', icon: '💰', name: 'Treasure Chest', cost: 1000, category: 'Lucky', minWealthLevel: 1 },

  // Luxury
  { id: 'cake', icon: '🎂', name: 'Royal Cake', cost: 2000, category: 'Luxury', minWealthLevel: 1 },
  { id: 'watch', icon: '⌚', name: 'Golden Watch', cost: 3500, category: 'Luxury', minWealthLevel: 1 },
  { id: 'bike', icon: '🏍️', name: 'Bullet Bike', cost: 5000, category: 'Luxury', minWealthLevel: 1 },
  { id: 'bear', icon: '🧸', name: 'Golden Bear', cost: 7500, category: 'Luxury', minWealthLevel: 1 },
  { id: 'car', icon: '🏎️', name: 'Sports Car', cost: 10000, category: 'Luxury', minWealthLevel: 1 },
  { id: 'tiger', icon: '🐅', name: 'Golden Tiger', cost: 15000, category: 'Luxury', minWealthLevel: 1 },
  { id: 'tigress', icon: '🐯', name: 'Golden Tigress', cost: 18000, category: 'Luxury', minWealthLevel: 1 },
  { id: 'lion', icon: '🦁', name: 'Golden Lion', cost: 20000, category: 'Luxury', minWealthLevel: 1 },
  { id: 'rocket', icon: '🚀', name: 'Gold Rocket', cost: 25000, category: 'Luxury', minWealthLevel: 1 },
  { id: 'jet', icon: '🛩️', name: 'Private Jet', cost: 25000, category: 'Luxury', minWealthLevel: 6 },
  { id: 'castle', icon: '🏰', name: 'Royal Castle', cost: 35000, category: 'Luxury', minWealthLevel: 6 },
  { id: 'yacht', icon: '🛥️', name: 'Super Yacht', cost: 35000, category: 'Luxury', minWealthLevel: 6 },
  { id: 'dragon', icon: '🐉', name: 'Golden Dragon', cost: 50000, category: 'Luxury', minWealthLevel: 6 },
  { id: 'phoenix', icon: '🦅', name: 'Royal Phoenix', cost: 50000, category: 'Luxury', minWealthLevel: 6 },
  { id: 'galaxy_throne', icon: '🌌', name: 'Galaxy Throne', cost: 75000, category: 'Luxury', minWealthLevel: 6 },
];

const CATALOG_MAP = new Map<string, ServerGiftDef>(
  SERVER_GIFT_CATALOG.map((g) => [g.id, g]),
);

/**
 * Resolves authoritative server-side gift definition by giftId.
 * Client-supplied unitCost/category are NEVER trusted for catalog gifts,
 * preventing MITM / modified-client price tampering.
 */
export function resolveServerGift(
  giftId: string,
  requestedCoinGiftAmount?: number,
): ServerGiftDef | null {
  const cleanId = giftId.trim().toLowerCase();
  if (cleanId === 'coin_gift') {
    const amt = Math.floor(Number(requestedCoinGiftAmount ?? 0));
    if (!Number.isFinite(amt) || amt < 10 || amt > 500_000) {
      return null;
    }
    return {
      id: 'coin_gift',
      icon: '🪙',
      name: 'Coin Gift',
      cost: amt,
      category: 'Hot',
      minWealthLevel: 1,
    };
  }
  return CATALOG_MAP.get(cleanId) ?? null;
}

export function computeWealthLevel(wealthXp: number): number {
  return Math.max(1, Math.floor(Math.sqrt(Math.max(0, wealthXp) / 500)) + 1);
}
