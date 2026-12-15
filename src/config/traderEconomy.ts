export type TraderTierId = 'bronze' | 'silver' | 'gold';

export interface TraderTierConfig {
  id: TraderTierId;
  label: string;
  badge: string;
  coinBonusPct: number;
  beansCommissionPct: number;
  dailyTransferCap: number;
  minMonthlyCoins: number;
}

export const TRADER_TIERS: Record<TraderTierId, TraderTierConfig> = {
  bronze: {
    id: 'bronze',
    label: 'Bronze Trader',
    badge: '🥉',
    coinBonusPct: 5,
    beansCommissionPct: 3,
    dailyTransferCap: 500_000,
    minMonthlyCoins: 0,
  },
  silver: {
    id: 'silver',
    label: 'Silver Trader',
    badge: '🥈',
    coinBonusPct: 7,
    beansCommissionPct: 4,
    dailyTransferCap: 2_000_000,
    minMonthlyCoins: 2_000_000,
  },
  gold: {
    id: 'gold',
    label: 'Gold Agency',
    badge: '🥇',
    coinBonusPct: 10,
    beansCommissionPct: 5,
    dailyTransferCap: 10_000_000,
    minMonthlyCoins: 10_000_000,
  },
};

export const TRADER_ECONOMY = {
  unitSize: 1_000,
  minBulkUnits: 25,
  minBulkCoins: 25_000,
  minWholesaleCoins: 250_000,
  minBeansCashout: 100_000,
  minTraderRecycleBeans: 100_000,
  escrowTimeoutMs: 24 * 60 * 60 * 1000,
  nprPer100kBeans: 1_000,
  beansToCoinsRate: 0.6,
  usdtPer100kCoins: 11.25,
  quickBulkUnits: [25, 50, 80, 100, 250, 500] as const,
  wholesalePacks: [250_000, 500_000, 1_000_000, 2_000_000] as const,
} as const;

export interface LocalPayoutRate {
  currency: string;
  symbol: string;
  per100kBeans: number;
}

export const LOCAL_PAYOUT_RATES: Record<string, LocalPayoutRate> = {
  NP: { currency: 'NPR', symbol: 'NPR ', per100kBeans: 1_000 },
  IN: { currency: 'INR', symbol: '₹', per100kBeans: 625 },
  US: { currency: 'USD', symbol: '$', per100kBeans: 7.5 },
  GB: { currency: 'GBP', symbol: '£', per100kBeans: 5.9 },
  DE: { currency: 'EUR', symbol: '€', per100kBeans: 6.9 },
  AE: { currency: 'AED', symbol: 'AED ', per100kBeans: 27.5 },
  PH: { currency: 'PHP', symbol: '₱', per100kBeans: 425 },
  AU: { currency: 'AUD', symbol: 'A$', per100kBeans: 11.4 },
  CA: { currency: 'CAD', symbol: 'C$', per100kBeans: 10.2 },
  SG: { currency: 'SGD', symbol: 'S$', per100kBeans: 10.0 },
  MY: { currency: 'MYR', symbol: 'RM', per100kBeans: 33.5 },
  SA: { currency: 'SAR', symbol: 'SAR ', per100kBeans: 28.1 },
};

export function calculateLocalPayout(
  beans: number,
  countryCode?: string,
): { currency: string; symbol: string; amount: number } {
  const code = (countryCode ?? 'US').trim().toUpperCase();
  const rate = LOCAL_PAYOUT_RATES[code] ?? LOCAL_PAYOUT_RATES.US;
  const amount = Number(((beans / 100_000) * rate.per100kBeans).toFixed(2));
  return { currency: rate.currency, symbol: rate.symbol, amount };
}

export function getTierConfig(raw?: string): TraderTierConfig {
  if (raw === 'silver' || raw === 'gold') return TRADER_TIERS[raw];
  return TRADER_TIERS.bronze;
}

export function getOwnerBinanceSettlementDetails() {
  return {
    binancePayId: process.env.OWNER_BINANCE_PAY_ID?.trim() || '884920145',
    usdtTrc20Address:
      process.env.USDT_TREASURY_ADDRESS?.trim() ||
      'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE',
    network: 'TRC-20 (Tron) / Binance Pay',
  };
}
