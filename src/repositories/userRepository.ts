import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_STARTING_COINS } from '../types';
import {
  generateUniqueMiloId,
  RawUserRow,
  toUserRecord,
  UserRecord,
} from './schema';
import { WalletRepository } from './walletRepository';

const TOKEN_SECRET =
  process.env.ROLLER_JWT_SECRET ?? 'roller-dev-secret-change-in-prod';

const VALID_GENDERS = ['Male', 'Female', 'Other'] as const;

export class UserRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly wallet: WalletRepository,
  ) {}

  /**
   * Canonicalizes any phone input into strict E.164 format (e.g. "+9779852062099")
   * so "+9779852062099", "9779852062099", "009779852062099", and "9852062099"
   * (with dialCode "+977") all map to the exact same unique key.
   */
  private normalizePhone(raw?: string, dialCode?: string): string {
    if (!raw) return '';
    let cleaned = raw.trim().replace(/[\s\-().]/g, '');
    if (!cleaned) return '';
    if (cleaned.startsWith('00')) {
      cleaned = `+${cleaned.slice(2)}`;
    }
    const dialDigits = (dialCode ?? '').replace(/[^0-9]/g, '');
    if (cleaned.startsWith('+')) {
      const digits = cleaned.slice(1).replace(/[^0-9]/g, '');
      return digits.length > 0 ? `+${digits}` : '';
    }
    let digits = cleaned.replace(/[^0-9]/g, '');
    if (!digits) return '';
    if (dialDigits.length > 0) {
      if (digits.startsWith(dialDigits) && digits.length >= dialDigits.length + 7) {
        return `+${digits}`;
      }
      digits = digits.replace(/^0+/, '');
      return `+${dialDigits}${digits}`;
    }
    return `+${digits}`;
  }

  private isValidPhone(normalized: string): boolean {
    const digits = normalized.replace(/[^0-9]/g, '');
    return digits.length >= 7 && digits.length <= 16;
  }

  private isRealEmail(raw: string): boolean {
    const clean = raw.trim().toLowerCase();
    return (
      clean.includes('@') &&
      clean.length >= 5 &&
      !clean.endsWith('.local') &&
      !clean.endsWith('.bot')
    );
  }

  private hashPassword(password: string): string {
    const salt = randomBytes(16).toString('hex');
    const derived = scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  private verifyPassword(password: string, stored: string): boolean {
    const parts = stored.split(':');
    if (parts.length !== 2) return false;
    const [salt, expectedHex] = parts;
    const actual = scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
  }

  private signToken(userId: string): string {
    const now = Date.now();
    const exp = now + 30 * 24 * 60 * 60 * 1000; // 30-day session expiry
    const payload = Buffer.from(
      JSON.stringify({ uid: userId, iat: now, exp }),
    ).toString('base64url');
    const sig = createHmac('sha256', TOKEN_SECRET)
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  public verifyToken(token: string): UserRecord | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expectedSig = createHmac('sha256', TOKEN_SECRET)
      .update(payload)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    try {
      const parsed = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf8'),
      ) as { uid?: string; exp?: number };
      if (!parsed.uid) return null;
      if (typeof parsed.exp === 'number' && Date.now() > parsed.exp) {
        return null;
      }
      const user = this.getUserById(parsed.uid);
      if (!user || user.isBanned) return null;
      return user;
    } catch {
      return null;
    }
  }

  public getUserById(id: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(id) as RawUserRow | undefined;
    return row ? toUserRecord(row) : null;
  }

  public getUserByMiloId(miloId: string): UserRecord | null {
    const clean = miloId.trim();
    if (!clean) return null;
    const row = this.db
      .prepare('SELECT * FROM users WHERE milo_id = ?')
      .get(clean) as RawUserRow | undefined;
    return row ? toUserRecord(row) : null;
  }

  public register(params: {
    username: string;
    email?: string;
    phone?: string;
    password: string;
    gender?: string;
    countryCode?: string;
    dialCode?: string;
    countryFlag?: string;
    language?: string;
  }): { user: UserRecord; token: string } {
    const username = params.username.trim().toUpperCase().slice(0, 12);
    const rawEmail = (params.email ?? '').trim().toLowerCase();
    const dialCode = (params.dialCode ?? '+44').trim().slice(0, 8) || '+44';
    const phone = this.normalizePhone(params.phone, dialCode);
    const password = params.password;
    const rawGender = (params.gender ?? '').trim();
    const gender = (VALID_GENDERS as readonly string[]).includes(rawGender)
      ? rawGender
      : '';

    if (username.length < 2) {
      throw new Error('Username must be at least 2 characters.');
    }
    const hasEmail = rawEmail.length > 0;
    const hasPhone = phone.length > 0;
    if (!hasEmail && !hasPhone) {
      throw new Error('Please enter a valid email address or phone number.');
    }
    if (hasEmail && (!rawEmail.includes('@') || rawEmail.length < 5)) {
      throw new Error('Please enter a valid email address.');
    }
    if (hasPhone && !this.isValidPhone(phone)) {
      throw new Error('Please enter a valid phone number.');
    }
    if (password.length < 4) {
      throw new Error('Password must be at least 4 characters.');
    }

    const id = `usr_${randomBytes(6).toString('hex')}`;
    const storedEmail = hasEmail ? rawEmail : `${id}@phone.milo.local`;

    if (
      this.db
        .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
        .get(username)
    ) {
      throw new Error('Username is already registered.');
    }
    if (
      hasEmail &&
      this.db
        .prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)')
        .get(storedEmail)
    ) {
      throw new Error('Email is already registered.');
    }
    if (
      hasPhone &&
      this.db
        .prepare("SELECT id FROM users WHERE phone != '' AND phone = ?")
        .get(phone)
    ) {
      throw new Error('Phone number is already registered.');
    }

    const miloId = generateUniqueMiloId(this.db);
    const countryCode =
      (params.countryCode ?? 'GB').trim().toUpperCase().slice(0, 4) || 'GB';
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO users (
          id, milo_id, username, email, phone, gender, country_code, dial_code,
          password_hash, country_flag, language, level, frame, coins, beans,
          last_daily_claim, welcome_bonus_claimed, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, 0, ?)`,
      )
      .run(
        id,
        miloId,
        username,
        storedEmail,
        phone,
        gender,
        countryCode,
        dialCode,
        this.hashPassword(password),
        params.countryFlag ?? '🇬🇧',
        params.language ?? 'English',
        7,
        'silver',
        now,
      );

    return { user: this.getUserById(id)!, token: this.signToken(id) };
  }

  public login(params: {
    identifier: string;
    password: string;
  }): { user: UserRecord; token: string } {
    const raw = params.identifier.trim();
    const normPhone = this.normalizePhone(raw);
    const digitsOnly = raw.replace(/[^0-9]/g, '');
    const row = this.db
      .prepare(
        "SELECT * FROM users WHERE LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?) OR (phone != '' AND (phone = ? OR (? != '' AND phone LIKE ?))) OR milo_id = ?",
      )
      .get(
        raw.toLowerCase(),
        raw.toUpperCase(),
        normPhone,
        digitsOnly.length >= 7 ? digitsOnly : '',
        digitsOnly.length >= 7 ? `%${digitsOnly}` : '',
        raw,
      ) as RawUserRow | undefined;

    if (!row || !this.verifyPassword(params.password, row.password_hash)) {
      throw new Error('Invalid username/email/phone or password.');
    }

    return { user: toUserRecord(row), token: this.signToken(row.id) };
  }

  public createGuest(params?: {
    username?: string;
    countryFlag?: string;
    language?: string;
  }): { user: UserRecord; token: string } {
    const base =
      (params?.username ?? 'GUEST')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_]/g, '')
        .slice(0, 8) || 'GUEST';

    let candidate = base;
    let guard = 0;
    while (
      this.db
        .prepare('SELECT id FROM users WHERE username = ?')
        .get(candidate) !== undefined
    ) {
      guard += 1;
      candidate = `${base.slice(0, 6)}_${randomBytes(2).toString('hex').toUpperCase()}`;
      if (guard > 10) break;
    }

    const id = `gst_${randomBytes(6).toString('hex')}`;
    const miloId = generateUniqueMiloId(this.db);
    const email = `${id}@guest.roller.local`;
    const now = Date.now();

    this.db
      .prepare(
        `INSERT INTO users (
          id, milo_id, username, email, phone, gender, password_hash,
          country_flag, language, level, frame, coins, beans,
          last_daily_claim, welcome_bonus_claimed, created_at
        ) VALUES (?, ?, ?, ?, '', '', 'guest-account', ?, ?, 5, 'none', 0, 0, NULL, 0, ?)`,
      )
      .run(
        id,
        miloId,
        candidate,
        email,
        params?.countryFlag ?? '🇬🇧',
        params?.language ?? 'English',
        now,
      );

    return { user: this.getUserById(id)!, token: this.signToken(id) };
  }

  public loginOrRegisterWithGoogle(params: {
    email: string;
    displayName?: string;
    avatarUrl?: string;
    countryCode?: string;
    dialCode?: string;
    countryFlag?: string;
    language?: string;
  }): { user: UserRecord; token: string; isNewUser: boolean } {
    const email = params.email.trim().toLowerCase();
    if (!this.isRealEmail(email)) {
      throw new Error('Google account did not return a valid email address.');
    }

    const existing = this.db
      .prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)')
      .get(email) as RawUserRow | undefined;

    if (existing) {
      if (
        params.avatarUrl &&
        params.avatarUrl.startsWith('http') &&
        (!existing.avatar_url || existing.avatar_url.trim() === '')
      ) {
        this.db
          .prepare('UPDATE users SET avatar_url = ? WHERE id = ?')
          .run(params.avatarUrl.trim().slice(0, 500), existing.id);
      }
      const user = this.getUserById(existing.id)!;
      return { user, token: this.signToken(existing.id), isNewUser: false };
    }

    const rawName = (params.displayName || email.split('@')[0] || 'MILO')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '')
      .slice(0, 9);
    const base = rawName.length >= 2 ? rawName : 'MILO';

    let candidate = base;
    let guard = 0;
    while (
      this.db
        .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
        .get(candidate) !== undefined
    ) {
      guard += 1;
      candidate = `${base.slice(0, 7)}_${randomBytes(2).toString('hex').toUpperCase()}`;
      if (guard > 12) break;
    }

    const id = `ggl_${randomBytes(6).toString('hex')}`;
    const miloId = generateUniqueMiloId(this.db);
    const countryCode =
      (params.countryCode ?? 'GB').trim().toUpperCase().slice(0, 4) || 'GB';
    const dialCode = (params.dialCode ?? '+44').trim().slice(0, 8) || '+44';
    const avatarUrl =
      params.avatarUrl && params.avatarUrl.startsWith('http')
        ? params.avatarUrl.trim().slice(0, 500)
        : '';
    const now = Date.now();

    this.db
      .prepare(
        `INSERT INTO users (
          id, milo_id, username, email, phone, gender, country_code, dial_code,
          password_hash, country_flag, language, avatar_url, level, frame,
          coins, beans, last_daily_claim, welcome_bonus_claimed, created_at
        ) VALUES (?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, 7, 'silver', 0, 0, NULL, 0, ?)`,
      )
      .run(
        id,
        miloId,
        candidate,
        email,
        countryCode,
        dialCode,
        this.hashPassword(randomBytes(24).toString('hex')),
        params.countryFlag ?? '🇬🇧',
        params.language ?? 'English',
        avatarUrl,
        now,
      );

    return { user: this.getUserById(id)!, token: this.signToken(id), isNewUser: true };
  }

  public claimWelcomeBonus(
    userId: string,
    details?: { username?: string; gender?: string; email?: string; phone?: string },
  ): {
    claimed: boolean;
    alreadyClaimed?: boolean;
    bonusCoins: number;
    user: UserRecord | null;
    error?: string;
  } {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(userId) as RawUserRow | undefined;
    if (!row) {
      return { claimed: false, bonusCoins: 0, user: null, error: 'Account not found.' };
    }
    const fail = (error: string, alreadyClaimed = false) => ({
      claimed: false,
      alreadyClaimed,
      bonusCoins: 0,
      user: toUserRecord(row),
      error,
    });

    if ((row.welcome_bonus_claimed ?? 0) === 1) {
      return fail('Welcome bonus already claimed.', true);
    }

    const existingGender = (row.gender ?? '').trim();
    const requestedGender = (details?.gender ?? '').trim();
    if (
      existingGender.length > 0 &&
      requestedGender.length > 0 &&
      existingGender !== requestedGender
    ) {
      return fail('Gender cannot be changed once set.');
    }

    const nextGender = existingGender || requestedGender;
    if (!(VALID_GENDERS as readonly string[]).includes(nextGender)) {
      return fail('Please select your gender to claim your 2,000 Gold Coins.');
    }

    const rawUsername = (details?.username ?? '')
      .trim()
      .toUpperCase()
      .slice(0, 12);
    let nextUsername = row.username;
    if (rawUsername.length > 0 && rawUsername !== row.username.toUpperCase()) {
      if (rawUsername.length < 2) {
        return fail('Nickname must be at least 2 characters.');
      }
      if (
        this.db
          .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?')
          .get(rawUsername, userId)
      ) {
        return fail('That nickname is already taken. Please choose another.');
      }
      nextUsername = rawUsername;
    }

    const candidateEmail = (details?.email ?? '').trim().toLowerCase();
    const candidatePhone = this.normalizePhone(
      details?.phone,
      row.dial_code ?? undefined,
    );
    const effectiveEmail =
      candidateEmail.length > 0
        ? candidateEmail
        : this.isRealEmail(row.email)
        ? row.email
        : '';
    const effectivePhone =
      candidatePhone.length > 0 ? candidatePhone : (row.phone ?? '');

    if (!this.isRealEmail(effectiveEmail) && !this.isValidPhone(effectivePhone)) {
      return fail('Please enter a valid phone number or email address.');
    }

    if (candidateEmail.length > 0) {
      if (!this.isRealEmail(candidateEmail)) {
        return fail('Please enter a valid email address.');
      }
      if (
        this.db
          .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
          .get(candidateEmail, userId)
      ) {
        return fail('That email is already linked to another Milo ID.');
      }
    }

    if (candidatePhone.length > 0) {
      if (!this.isValidPhone(candidatePhone)) {
        return fail('Please enter a valid phone number.');
      }
      if (
        this.db
          .prepare("SELECT id FROM users WHERE phone != '' AND phone = ? AND id != ?")
          .get(candidatePhone, userId)
      ) {
        return fail('That phone number is already linked to another Milo ID.');
      }
    }

    const bonus = DEFAULT_STARTING_COINS;
    const storedEmail = effectiveEmail || row.email;
    this.db
      .prepare(
        `UPDATE users
         SET username = ?, gender = ?, email = ?, phone = ?, welcome_bonus_claimed = 1, coins = coins + ?
         WHERE id = ?`,
      )
      .run(nextUsername, nextGender, storedEmail, effectivePhone, bonus, userId);

    this.wallet.recordLedger(userId, bonus, 0, 'welcome_bonus', Date.now());
    return {
      claimed: true,
      bonusCoins: bonus,
      user: this.getUserById(userId),
    };
  }

  public updateProfile(
    userId: string,
    patch: {
      username?: string;
      gender?: string;
      bio?: string;
      birthDate?: string;
      city?: string;
      interests?: string[];
      language?: string;
      countryCode?: string;
      dialCode?: string;
      countryFlag?: string;
      avatarUrl?: string;
    },
  ): UserRecord | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(userId) as RawUserRow | undefined;
    if (!row) return null;

    let nextUsername = row.username;
    if (patch.username !== undefined) {
      const cleanName = patch.username.trim().slice(0, 16);
      if (cleanName.length < 2) {
        throw new Error('Nickname must be at least 2 characters.');
      }
      if (cleanName.toLowerCase() !== row.username.toLowerCase()) {
        const dup = this.db
          .prepare(
            'SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?',
          )
          .get(cleanName, userId) as { id: string } | undefined;
        if (dup) {
          throw new Error(
            'That nickname is already taken. Please choose a unique nickname.',
          );
        }
      }
      nextUsername = cleanName;
    }

    const existingGender = (row.gender ?? '').trim();
    const incomingGender = (patch.gender ?? '').trim();
    if (incomingGender.length > 0) {
      if (existingGender.length > 0 && existingGender !== incomingGender) {
        throw new Error('Gender cannot be changed once set.');
      }
      if (!(VALID_GENDERS as readonly string[]).includes(incomingGender)) {
        throw new Error('Invalid gender selection.');
      }
    }
    const nextGender = existingGender || incomingGender;

    const nextBirthDate =
      patch.birthDate !== undefined
        ? patch.birthDate.trim()
        : (row.birth_date ?? '');
    if (nextBirthDate.length > 0) {
      const parsed = Date.parse(nextBirthDate);
      if (Number.isNaN(parsed)) {
        throw new Error('Birth date must be YYYY-MM-DD.');
      }
      const ageYears =
        (Date.now() - parsed) / (365.2425 * 24 * 60 * 60 * 1000);
      if (ageYears < 18) {
        throw new Error('You must be at least 18 years old.');
      }
    }

    const nextAvatar =
      patch.avatarUrl !== undefined
        ? patch.avatarUrl.trim()
        : (row.avatar_url ?? '');
    if (nextAvatar.startsWith('preset:') && nextGender === 'Female') {
      throw new Error('Female profiles must upload a real photo.');
    }

    const nextBio =
      patch.bio !== undefined ? patch.bio.trim().slice(0, 80) : (row.bio ?? '');
    const nextCity =
      patch.city !== undefined
        ? patch.city.trim().slice(0, 40)
        : (row.city ?? '');
    const nextLanguage =
      patch.language !== undefined
        ? patch.language.trim().slice(0, 24) || row.language
        : row.language;
    const nextCountryCode =
      patch.countryCode !== undefined
        ? patch.countryCode.trim().toUpperCase().slice(0, 4) ||
          (row.country_code ?? 'GB')
        : (row.country_code ?? 'GB');
    const nextDialCode =
      patch.dialCode !== undefined
        ? patch.dialCode.trim().slice(0, 8) || (row.dial_code ?? '+44')
        : (row.dial_code ?? '+44');
    const nextCountryFlag =
      patch.countryFlag !== undefined
        ? patch.countryFlag.trim() || row.country_flag
        : row.country_flag;
    const nextInterests =
      patch.interests !== undefined
        ? JSON.stringify(
            patch.interests
              .map((t) => t.trim())
              .filter((t) => t.length > 0)
              .slice(0, 6),
          )
        : (row.interests ?? '[]');

    this.db
      .prepare(
        `UPDATE users SET
          username = ?, gender = ?, bio = ?, birth_date = ?, city = ?, interests = ?,
          language = ?, country_code = ?, dial_code = ?, country_flag = ?,
          avatar_url = ?
         WHERE id = ?`,
      )
      .run(
        nextUsername,
        nextGender,
        nextBio,
        nextBirthDate,
        nextCity,
        nextInterests,
        nextLanguage,
        nextCountryCode,
        nextDialCode,
        nextCountryFlag,
        nextAvatar,
        userId,
      );

    return this.getUserById(userId);
  }

  public setAvatarUrl(userId: string, avatarUrl: string): UserRecord | null {
    if (!this.getUserById(userId)) return null;
    this.db
      .prepare('UPDATE users SET avatar_url = ? WHERE id = ?')
      .run(avatarUrl, userId);
    return this.getUserById(userId);
  }

  public markFaceVerified(userId: string, selfieUrl: string): UserRecord | null {
    if (!this.getUserById(userId)) return null;
    this.db
      .prepare(
        'UPDATE users SET face_verified = 1, face_verified_at = ?, face_selfie_url = ? WHERE id = ?',
      )
      .run(Date.now(), selfieUrl, userId);
    return this.getUserById(userId);
  }
}
