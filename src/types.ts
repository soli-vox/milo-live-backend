export const MAX_SEATS = 8; // Seat 0 = Host, Seats 1..7 = receivers
export const BEAN_CONVERSION_RATE = 0.4; // 1 coin -> 0.40 beans (Hot)
export const LUCKY_BEAN_CONVERSION_RATE = 0.15; // 1 coin -> 0.15 beans (Lucky = 10% real cash cost)
export const LUXURY_BEAN_CONVERSION_RATE = 0.7; // 1 coin -> 0.70 beans (Luxury)
export const HOT_POOL_FEED_RATE = 0.4; // 40% -> pool (20% Fixed Owner profit)
export const LUCKY_POOL_FEED_RATE = 0.75; // 75% -> pool (10% Fixed Owner profit)
export const COINS_PER_100K_NPR = 1500;
export const BEANS_PER_100K_NPR = 1000;
export const BIG_WIN_GIFT_THRESHOLD = 1500;
export const DEFAULT_STARTING_COINS = 1000;
export const ELITE_LUXURY_MIN_WEALTH_LEVEL = 6;
export const ELITE_LUXURY_GIFT_IDS = new Set([
  'castle',
  'dragon',
  'jet',
  'yacht',
  'phoenix',
  'galaxy_throne',
]);

export const MIN_NUMBER = 0;
export const MAX_NUMBER = 24;
export const DIE_MAX = 8; // 3 digits (0..8) => sum 0..24
export const DIVISIONS = 8;
export const RINGS_PER_DIVISION = 3;

export const PREP_DURATION_SECONDS = 3;
export const BETTING_DURATION_SECONDS = 20;
export const REVEAL_DURATION_SECONDS = 7; // 2s + 2s + 2s + 1s total
export const ROUND_TOTAL_SECONDS =
  PREP_DURATION_SECONDS + BETTING_DURATION_SECONDS + REVEAL_DURATION_SECONDS; // 30s

export type BasicPick = 'small' | 'big' | 'odd' | 'even';
export type RollerPhase = 'preparing' | 'betting' | 'rolling';

export const BASIC_MULTIPLIERS: Record<BasicPick, number> = {
  small: 1.19,
  big: 1.4,
  odd: 1.3,
  even: 1.28,
};

// Probability-weighted multipliers guaranteeing >= 35% Owner Profit (<= 65% RTP)
export const DIVISION_MULTIPLIERS: readonly number[] = [
  24.0, // Div 0: 1,2,3 (2.61%)
  7.4,  // Div 1: 4,5,6 (8.78%)
  3.5,  // Div 2: 7,8,9 (18.24%)
  2.6,  // Div 3: 10,11,12 (24.42%)
  2.8,  // Div 4: 13,14,15 (23.18%)
  4.3,  // Div 5: 16,17,18 (14.95%)
  10.0, // Div 6: 19,20,21 (6.31%)
  45.0, // Div 7: 22,23,24 (1.37%)
];

export const EXACT_MULTIPLIERS: readonly number[] = [
  300.0, // 0
  150.0, // 1
  75.0,  // 2
  45.0,  // 3
  31.0,  // 4
  22.0,  // 5
  16.5,  // 6
  13.0,  // 7
  10.5,  // 8
  9.0,   // 9
  8.3,   // 10
  7.8,   // 11
  7.7,   // 12
  7.8,   // 13
  8.3,   // 14
  9.0,   // 15
  10.5,  // 16
  13.0,  // 17
  16.5,  // 18
  22.0,  // 19
  31.0,  // 20
  45.0,  // 21
  75.0,  // 22
  150.0, // 23
  300.0, // 24
];

export function getBasicMultiplier(pick: BasicPick): number {
  return BASIC_MULTIPLIERS[pick];
}

export function getDivisionMultiplier(division: number): number {
  return DIVISION_MULTIPLIERS[division] ?? 0;
}

export function getExactMultiplier(num: number): number {
  return EXACT_MULTIPLIERS[num] ?? 0;
}

export function getMaxBetForNumber(num: number): number {
  if (num === 0 || num === 24) return 2000;
  if (num === 1 || num === 23) return 5000;
  if (num === 2 || num === 22) return 10000;
  return 25000;
}

export interface LuxuryMomentRecord {
  id: number;
  userId: string;
  senderName: string;
  receiverName: string;
  giftId: string;
  giftName: string;
  giftIcon: string;
  beansEarned: number;
  roomTitle: string;
  sentAtMs: number;
  isPosted: boolean;
}

export interface GameHistoryEntry {
  id: number;
  userId: string;
  playerName: string;
  roomId: string;
  round: number;
  picks: string;
  digits: [number, number, number];
  winningNumber: number;
  spent: number;
  returned: number;
  net: number;
  createdAt: number;
}

export interface ServerPlayer {
  id: string;
  socketId: string;
  name: string;
  colorHex: string;
  coins: number;
  beans: number;
  isHost: boolean;
  isCoHost?: boolean;
  isSeated: boolean;
  camOn: boolean;
  micOn: boolean;
  isSpeaking: boolean;
  seatOrder: number;
  countryFlag: string;
  avatarUrl?: string;
  level: number;
  lastNet: number | null;
}

export interface ServerChatMessage {
  id: number;
  senderName: string;
  senderLevel?: number;
  senderColorHex: string;
  text: string;
  coinAmount?: number;
  isGift: boolean;
  isWin: boolean;
  isJoin?: boolean;
  canGiftBigWin: boolean;
}

export interface RoomSummary {
  id: string;
  title: string;
  vibeTag: string;
  hostName: string;
  hostColorHex: string;
  hostGender: string;
  countryFlag: string;
  language: string;
  hostLevel: number;
  onlineCount: number;
  occupiedSeats: number;
  maxSeats: number;
  isPlayingRoller: boolean;
}

export interface SeatRequestItem {
  playerId: string;
  name: string;
  countryFlag: string;
  level: number;
  seatIndex?: number;
}

export interface RoomStatePayload {
  room: RoomSummary;
  seats: ServerPlayer[];
  allPlayers: ServerPlayer[];
  messages: ServerChatMessage[];
  roomTotalBeans: number;
  seatRequests?: SeatRequestItem[];
}

export interface ServerBet {
  playerId: string;
  amount: number;
  basicPick?: BasicPick;
  division?: number;
  number?: number;
}

export interface ServerRoundWinner {
  playerId: string;
  name: string;
  colorHex: string;
  won: number;
  net: number;
}

export interface ServerRoundResult {
  round: number;
  digits: [number, number, number];
  winningNumber: number;
  winners: ServerRoundWinner[];
  wageredByPlayer: Record<string, number>;
  wonByPlayer: Record<string, number>;
  triggeredCoopBonus: boolean;
  hasBigWinner: boolean;
}

export interface RollerStatePayload {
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
  rollElapsedMs?: number;
  lastResult: ServerRoundResult | null;
}

export interface RollerRollEvent {
  roomId: string;
  round: number;
  digits: [number, number, number];
  winningNumber: number;
  rollStartEpochMs: number;
  rollElapsedMs?: number;
}
