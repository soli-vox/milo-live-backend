import { randomInt } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export interface UserRecord {
  id: string;
  miloId: string;
  username: string;
  email: string;
  phone: string;
  gender: string;
  countryCode: string;
  dialCode: string;
  countryFlag: string;
  language: string;
  avatarUrl: string;
  bio: string;
  birthDate: string;
  city: string;
  interests: string[];
  wealthXp: number;
  charmXp: number;
  faceVerified: boolean;
  faceVerifiedAt: number | null;
  level: number;
  frame: string;
  activeRide: string;
  ownedItems: string[];
  coins: number;
  beans: number;
  isTrader: boolean;
  traderStatus: 'none' | 'pending' | 'verified' | 'rejected' | 'suspended';
  traderTier: 'bronze' | 'silver' | 'gold';
  traderStock: number;
  beansEscrow: number;
  callEnabled: boolean;
  voiceRate: number;
  videoRate: number;
  dailyClaimedToday: boolean;
  welcomeBonusClaimed: boolean;
  isBanned: boolean;
}

export interface LedgerEntry {
  id: number;
  userId: string;
  deltaCoins: number;
  deltaBeans: number;
  reason: string;
  createdAt: number;
}

export interface RawUserRow {
  id: string;
  milo_id: string | null;
  username: string;
  email: string;
  phone: string | null;
  gender: string | null;
  country_code: string | null;
  dial_code: string | null;
  password_hash: string;
  country_flag: string;
  language: string;
  avatar_url: string | null;
  bio: string | null;
  birth_date: string | null;
  city: string | null;
  interests: string | null;
  wealth_xp: number | null;
  charm_xp: number | null;
  face_verified: number | null;
  face_verified_at: number | null;
  face_selfie_url: string | null;
  level: number;
  frame: string;
  active_ride?: string | null;
  owned_items?: string | null;
  coins: number;
  beans: number;
  is_trader: number | null;
  trader_status: string | null;
  trader_tier: string | null;
  trader_stock: number | null;
  beans_escrow: number | null;
  call_enabled: number | null;
  voice_rate: number | null;
  video_rate: number | null;
  last_daily_claim: string | null;
  welcome_bonus_claimed: number | null;
  is_banned?: number | null;
}

export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function toUserRecord(row: RawUserRow): UserRecord {
  let parsedInterests: string[] = [];
  try {
    const arr = JSON.parse(row.interests ?? '[]');
    if (Array.isArray(arr)) {
      parsedInterests = arr.map((e) => String(e)).filter((s) => s.length > 0);
    }
  } catch {
    // ignore malformed interests
  }
  return {
    id: row.id,
    miloId: row.milo_id ?? '',
    username: row.username,
    email: row.email,
    phone: row.phone ?? '',
    gender: row.gender ?? '',
    countryCode: row.country_code ?? 'GB',
    dialCode: row.dial_code ?? '+44',
    countryFlag: row.country_flag,
    language: row.language,
    avatarUrl: row.avatar_url ?? '',
    bio: row.bio ?? '',
    birthDate: row.birth_date ?? '',
    city: row.city ?? '',
    interests: parsedInterests,
    wealthXp: Number(row.wealth_xp ?? 0),
    charmXp: Number(row.charm_xp ?? 0),
    faceVerified: (row.face_verified ?? 0) === 1,
    faceVerifiedAt: row.face_verified_at ?? null,
    level: row.level,
    frame: row.frame,
    activeRide: row.active_ride ?? '',
    ownedItems: (() => {
      try {
        const arr = JSON.parse(row.owned_items ?? '[]');
        return Array.isArray(arr)
          ? arr.map((e) => String(e)).filter((s) => s.length > 0)
          : [];
      } catch {
        return [];
      }
    })(),
    coins: row.coins,
    beans: row.beans,
    isTrader: (row.is_trader ?? 0) === 1,
    traderStatus:
      row.trader_status === 'pending' ||
      row.trader_status === 'verified' ||
      row.trader_status === 'rejected' ||
      row.trader_status === 'suspended'
        ? row.trader_status
        : 'none',
    traderTier:
      row.trader_tier === 'silver' || row.trader_tier === 'gold'
        ? row.trader_tier
        : 'bronze',
    traderStock: Number(row.trader_stock ?? 0),
    beansEscrow: Number(row.beans_escrow ?? 0),
    callEnabled: (row.call_enabled ?? 0) === 1,
    voiceRate: Number(row.voice_rate ?? 600),
    videoRate: Number(row.video_rate ?? 1200),
    dailyClaimedToday: row.last_daily_claim === todayUtc(),
    welcomeBonusClaimed: (row.welcome_bonus_claimed ?? 0) === 1,
    isBanned: (row.is_banned ?? 0) === 1,
  };
}

export function generateUniqueMiloId(db: DatabaseSync): string {
  for (let i = 0; i < 30; i += 1) {
    const candidate = String(randomInt(10000000, 100000000));
    const hit = db
      .prepare('SELECT id FROM users WHERE milo_id = ?')
      .get(candidate) as { id: string } | undefined;
    if (!hit) return candidate;
  }
  return String(10000000 + (Date.now() % 89999999));
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      milo_id TEXT UNIQUE,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      gender TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      country_flag TEXT NOT NULL,
      language TEXT NOT NULL,
      level INTEGER NOT NULL,
      frame TEXT NOT NULL,
      coins INTEGER NOT NULL,
      beans REAL NOT NULL,
      last_daily_claim TEXT,
      welcome_bonus_claimed INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS friendships (
      user_id TEXT NOT NULL,
      friend_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, friend_id)
    );

    CREATE TABLE IF NOT EXISTS wallet_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      delta_coins INTEGER NOT NULL,
      delta_beans REAL NOT NULL,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_economy (
      key TEXT PRIMARY KEY,
      value REAL NOT NULL
    );

    INSERT OR IGNORE INTO app_economy (key, value) VALUES ('lucky_pool', 0);

    CREATE TABLE IF NOT EXISTS game_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      player_name TEXT NOT NULL DEFAULT 'PLAYER',
      room_id TEXT NOT NULL,
      round INTEGER NOT NULL,
      picks TEXT NOT NULL,
      digits TEXT NOT NULL,
      winning_number INTEGER NOT NULL,
      spent INTEGER NOT NULL,
      returned INTEGER NOT NULL,
      net INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS luxury_moments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      receiver_name TEXT NOT NULL,
      gift_id TEXT NOT NULL,
      gift_name TEXT NOT NULL,
      gift_icon TEXT NOT NULL,
      beans_earned REAL NOT NULL,
      room_title TEXT NOT NULL,
      sent_at_ms INTEGER NOT NULL,
      is_posted INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS payment_orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      milo_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      pack_id TEXT NOT NULL,
      coins INTEGER NOT NULL,
      bonus_coins INTEGER NOT NULL DEFAULT 0,
      amount_usd_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      status TEXT NOT NULL DEFAULT 'pending',
      provider_ref TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      completed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS trader_stock_orders (
      id TEXT PRIMARY KEY,
      trader_id TEXT NOT NULL,
      trader_name TEXT NOT NULL,
      milo_id TEXT NOT NULL,
      tier TEXT NOT NULL DEFAULT 'bronze',
      requested_coins INTEGER NOT NULL,
      bonus_coins INTEGER NOT NULL DEFAULT 0,
      total_coins INTEGER NOT NULL,
      usdt_amount REAL NOT NULL,
      tx_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      reviewed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS trader_transfers (
      id TEXT PRIMARY KEY,
      trader_id TEXT NOT NULL,
      trader_name TEXT NOT NULL,
      buyer_id TEXT NOT NULL,
      buyer_milo_id TEXT NOT NULL,
      buyer_name TEXT NOT NULL,
      units INTEGER NOT NULL,
      coins INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS beans_escrow_orders (
      id TEXT PRIMARY KEY,
      receiver_id TEXT NOT NULL,
      receiver_name TEXT NOT NULL,
      receiver_milo_id TEXT NOT NULL,
      receiver_country TEXT NOT NULL DEFAULT 'US',
      trader_id TEXT NOT NULL,
      trader_name TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'cash',
      beans REAL NOT NULL,
      coins_amount INTEGER NOT NULL DEFAULT 0,
      local_currency TEXT NOT NULL DEFAULT 'USD',
      local_amount REAL NOT NULL DEFAULT 0,
      payout_details TEXT NOT NULL DEFAULT '',
      payment_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'escrow_locked',
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS direct_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'text',
      body TEXT NOT NULL DEFAULT '',
      gift_id TEXT,
      gift_name TEXT,
      gift_icon TEXT,
      coins_spent INTEGER NOT NULL DEFAULT 0,
      beans_earned REAL NOT NULL DEFAULT 0,
      call_id TEXT,
      call_type TEXT,
      call_duration_sec INTEGER NOT NULL DEFAULT 0,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_dm_pair ON direct_messages(sender_id, receiver_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_dm_receiver_unread ON direct_messages(receiver_id, is_read);

    CREATE TABLE IF NOT EXISTS call_sessions (
      id TEXT PRIMARY KEY,
      caller_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      call_type TEXT NOT NULL DEFAULT 'video',
      rate_per_min INTEGER NOT NULL DEFAULT 1200,
      status TEXT NOT NULL DEFAULT 'ringing',
      minutes_billed INTEGER NOT NULL DEFAULT 0,
      total_coins INTEGER NOT NULL DEFAULT 0,
      total_beans REAL NOT NULL DEFAULT 0,
      hall_of_fame_coins REAL NOT NULL DEFAULT 0,
      started_at INTEGER,
      ended_at INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hall_of_fame_pool (
      month_key TEXT PRIMARY KEY,
      pool_coins REAL NOT NULL DEFAULT 0,
      total_call_coins INTEGER NOT NULL DEFAULT 0,
      total_dm_coins INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
  `);

  for (const stmt of [
    "ALTER TABLE game_history ADD COLUMN player_name TEXT NOT NULL DEFAULT 'PLAYER'",
    'ALTER TABLE users ADD COLUMN milo_id TEXT',
    "ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN gender TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN country_code TEXT NOT NULL DEFAULT 'GB'",
    "ALTER TABLE users ADD COLUMN dial_code TEXT NOT NULL DEFAULT '+44'",
    "ALTER TABLE users ADD COLUMN avatar_url TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN birth_date TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN city TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN interests TEXT NOT NULL DEFAULT '[]'",
    'ALTER TABLE users ADD COLUMN wealth_xp INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE users ADD COLUMN charm_xp REAL NOT NULL DEFAULT 0',
    'ALTER TABLE users ADD COLUMN face_verified INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE users ADD COLUMN face_verified_at INTEGER',
    "ALTER TABLE users ADD COLUMN face_selfie_url TEXT NOT NULL DEFAULT ''",
    'ALTER TABLE users ADD COLUMN welcome_bonus_claimed INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE users ADD COLUMN is_trader INTEGER NOT NULL DEFAULT 0',
    "ALTER TABLE users ADD COLUMN trader_status TEXT NOT NULL DEFAULT 'none'",
    "ALTER TABLE users ADD COLUMN trader_tier TEXT NOT NULL DEFAULT 'bronze'",
    'ALTER TABLE users ADD COLUMN trader_stock INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE users ADD COLUMN beans_escrow REAL NOT NULL DEFAULT 0',
    'ALTER TABLE users ADD COLUMN call_enabled INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE users ADD COLUMN voice_rate INTEGER NOT NULL DEFAULT 600',
    'ALTER TABLE users ADD COLUMN video_rate INTEGER NOT NULL DEFAULT 1200',
    'ALTER TABLE users ADD COLUMN is_banned INTEGER NOT NULL DEFAULT 0',
    "ALTER TABLE users ADD COLUMN active_ride TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN owned_items TEXT NOT NULL DEFAULT '[]'",
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_milo_id ON users(milo_id)',
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_unique ON users(phone) WHERE phone != ''",
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username))',
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users(LOWER(email))',
  ]) {
    try {
      db.exec(stmt);
    } catch {
      // column or index already exists
    }
  }
}

export function seedBotAccounts(db: DatabaseSync): void {
  const now = Date.now();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO users (
      id, username, email, password_hash, gender, country_flag, language,
      level, frame, coins, beans, wealth_xp, charm_xp, face_verified,
      call_enabled, voice_rate, video_rate, last_daily_claim, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, NULL, ?)
  `);

  const bots: Array<
    [string, string, string, string, string, string, number, number, number, number, number]
  > = [
    ['host_r1', 'ARIA', 'aria@roller.bot', 'female', '🇳🇵', 'English', 20, 12500, 48200, 1000, 2000],
    ['host_r2', 'NOVA', 'nova@roller.bot', 'female', '🇮🇳', 'English', 11, 8200, 31500, 600, 1200],
    ['host_r3', 'PUKU', 'puku@roller.bot', 'female', '🇳🇵', 'Nepali', 16, 9400, 41800, 1000, 2000],
    ['host_r4', 'MAISIE', 'maisie@roller.bot', 'female', '🇬🇧', 'English', 14, 7100, 29400, 1500, 3000],
    ['host_r5', 'JIWOO', 'jiwoo@roller.bot', 'female', '🇰🇷', 'Korean', 13, 6400, 26900, 1000, 2000],
    ['host_r6', 'ALEX', 'alex@roller.bot', 'male', '🇺🇸', 'English', 18, 42000, 9200, 600, 1200],
  ];

  for (const [id, name, email, gender, flag, lang, level, wXp, cXp, vRate, vidRate] of bots) {
    stmt.run(
      id,
      name,
      email,
      'bot-account',
      gender,
      flag,
      lang,
      level,
      'gold',
      50000,
      Math.round(cXp / 10),
      wXp,
      cXp,
      vRate,
      vidRate,
      now,
    );
  }

  // Ensure existing seeded bots also have face_verified + call_enabled + gender populated
  const patchStmt = db.prepare(`
    UPDATE users
    SET gender = CASE WHEN gender = '' THEN ? ELSE gender END,
        face_verified = 1,
        call_enabled = 1,
        voice_rate = CASE WHEN voice_rate = 0 THEN ? ELSE voice_rate END,
        video_rate = CASE WHEN video_rate = 0 THEN ? ELSE video_rate END,
        wealth_xp = CASE WHEN wealth_xp = 0 THEN ? ELSE wealth_xp END,
        charm_xp = CASE WHEN charm_xp = 0 THEN ? ELSE charm_xp END
    WHERE id = ?
  `);
  for (const [id, , , gender, , , , wXp, cXp, vRate, vidRate] of bots) {
    patchStmt.run(gender, vRate, vidRate, wXp, cXp, id);
  }
}

export function backfillMissingMiloIds(db: DatabaseSync): void {
  const missing = db
    .prepare("SELECT id FROM users WHERE milo_id IS NULL OR milo_id = ''")
    .all() as Array<{ id: string }>;
  const updateStmt = db.prepare('UPDATE users SET milo_id = ? WHERE id = ?');
  for (const row of missing) {
    updateStmt.run(generateUniqueMiloId(db), row.id);
  }
}
