import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AdminRepository } from './repositories/adminRepository';
import { BeansExchangeRepository } from './repositories/beansExchangeRepository';
import { CallRepository } from './repositories/callRepository';
import { DmRepository } from './repositories/dmRepository';
import { PaymentRepository } from './repositories/paymentRepository';
import { ShopRepository } from './repositories/shopRepository';
import { TraderRepository } from './repositories/traderRepository';
import {
  backfillMissingMiloIds,
  initSchema,
  LedgerEntry,
  UserRecord,
} from './repositories/schema';
import { SocialRepository } from './repositories/socialRepository';
import { UserRepository } from './repositories/userRepository';
import { WalletRepository } from './repositories/walletRepository';

export type { LedgerEntry, UserRecord };

/**
 * Thin façade over SQLite domain repositories (UserRepository, WalletRepository, SocialRepository).
 * Keeps existing callers (RoomStore, RollerEngineManager) decoupled from SQL internals.
 */
export class RollerDb {
  private readonly db: DatabaseSync;
  public readonly wallet: WalletRepository;
  public readonly users: UserRepository;
  public readonly social: SocialRepository;
  public readonly payments: PaymentRepository;
  public readonly traders: TraderRepository;
  public readonly beansExchange: BeansExchangeRepository;
  public readonly dm: DmRepository;
  public readonly calls: CallRepository;
  public readonly shop: ShopRepository;
  public readonly admin: AdminRepository;

  constructor(dbFilePath?: string) {
    const resolved =
      dbFilePath ??
      process.env.DB_PATH ??
      path.resolve(process.cwd(), 'data', 'roller.db');
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    this.db = new DatabaseSync(resolved);
    initSchema(this.db);
    // Clean any legacy seeded bot accounts so production only has real users
    this.db
      .prepare("DELETE FROM users WHERE id LIKE 'host_r%' OR email LIKE '%.bot'")
      .run();
    backfillMissingMiloIds(this.db);

    this.wallet = new WalletRepository(this.db);
    this.users = new UserRepository(this.db, this.wallet);
    this.social = new SocialRepository(this.db);
    this.payments = new PaymentRepository(this.db, this.wallet);
    this.traders = new TraderRepository(this.db, this.wallet);
    this.beansExchange = new BeansExchangeRepository(this.db, this.wallet);
    this.dm = new DmRepository(this.db, this.wallet);
    this.calls = new CallRepository(this.db, this.wallet, this.dm);
    this.shop = new ShopRepository(this.db, this.wallet);
    this.admin = new AdminRepository(this.db, this.wallet);
  }

  // ---- Auth & User Profile ----
  public verifyToken = (token: string) => this.users.verifyToken(token);
  public register = (params: Parameters<UserRepository['register']>[0]) =>
    this.users.register(params);
  public login = (params: Parameters<UserRepository['login']>[0]) =>
    this.users.login(params);
  public createGuest = (params?: Parameters<UserRepository['createGuest']>[0]) =>
    this.users.createGuest(params);
  public loginOrRegisterWithGoogle = (
    params: Parameters<UserRepository['loginOrRegisterWithGoogle']>[0],
  ) => this.users.loginOrRegisterWithGoogle(params);
  public claimWelcomeBonus = (
    userId: string,
    details?: Parameters<UserRepository['claimWelcomeBonus']>[1],
  ) => this.users.claimWelcomeBonus(userId, details);
  public updateProfile = (
    userId: string,
    patch: Parameters<UserRepository['updateProfile']>[1],
  ) => this.users.updateProfile(userId, patch);
  public setAvatarUrl = (userId: string, avatarUrl: string) =>
    this.users.setAvatarUrl(userId, avatarUrl);
  public markFaceVerified = (userId: string, selfieUrl: string) =>
    this.users.markFaceVerified(userId, selfieUrl);
  public getUserByMiloId = (miloId: string) =>
    this.users.getUserByMiloId(miloId);
  public getUserById = (id: string) => this.users.getUserById(id);

  // ---- Wallet, Economy & Withdrawals ----
  public updateWallet = (
    userId: string,
    deltaCoins: number,
    deltaBeans: number,
    reason: string,
  ) => this.wallet.updateWallet(userId, deltaCoins, deltaBeans, reason);
  public rechargeByMiloId = (miloId: string, coins: number, note?: string) =>
    this.wallet.rechargeByMiloId(miloId, coins, note);
  public claimDailyReward = (userId: string) =>
    this.wallet.claimDailyReward(userId);
  public requestWithdrawal = (
    userId: string,
    beans: number,
    payoutMethod: string,
    payoutAccount: string,
  ) =>
    this.wallet.requestWithdrawal(userId, beans, payoutMethod, payoutAccount);
  public getLuckyPool = () => this.wallet.getLuckyPool();
  public adjustLuckyPool = (delta: number) => this.wallet.adjustLuckyPool(delta);
  public getLedger = (userId: string, limit?: number) =>
    this.wallet.getLedger(userId, limit);

  // ---- Social, Game History & Luxury Moments ----
  public toggleFriend = (userId: string, targetUserId: string) =>
    this.social.toggleFriend(userId, targetUserId);
  public getFriendSummary = (userId: string) =>
    this.social.getFriendSummary(userId);
  public recordGameHistory = (
    entry: Parameters<SocialRepository['recordGameHistory']>[0],
  ) => this.social.recordGameHistory(entry);
  public getGameHistory = (userId: string, limit?: number) =>
    this.social.getGameHistory(userId, limit);
  public getAllGameHistory = (limit?: number) =>
    this.social.getAllGameHistory(limit);
  public recordLuxuryMoment = (
    entry: Parameters<SocialRepository['recordLuxuryMoment']>[0],
  ) => this.social.recordLuxuryMoment(entry);
  public getUserMoments = (userId: string, limit?: number) =>
    this.social.getUserMoments(userId, limit);
  public toggleMomentPosted = (userId: string, momentId: number) =>
    this.social.toggleMomentPosted(userId, momentId);

  public close(): void {
    this.db.close();
  }
}
