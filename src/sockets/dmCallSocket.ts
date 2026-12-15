import { Server, Socket } from 'socket.io';
import { RollerDb } from '../db';
import { CallSessionRecord } from '../repositories/callRepository';

export class DmCallRealtimeHub {
  private readonly userSockets = new Map<string, Set<string>>();
  private readonly activeBillingTimers = new Map<
    string,
    { interval: NodeJS.Timeout; warnTimer?: NodeJS.Timeout }
  >();

  constructor(
    private readonly io: Server,
    private readonly db: RollerDb,
  ) {
    this.io.on('connection', (socket: Socket) => {
      const token =
        typeof socket.handshake.auth?.token === 'string'
          ? socket.handshake.auth.token
          : '';
      const authed = token ? this.db.verifyToken(token) : null;
      if (authed) {
        this.bindUserSocket(authed.id, socket.id);
      }

      socket.on('dm:auth', (payload: { token?: string }) => {
        const user = payload?.token ? this.db.verifyToken(payload.token) : null;
        if (user) this.bindUserSocket(user.id, socket.id);
      });

      socket.on('disconnect', () => {
        this.unbindSocket(socket.id);
      });
    });
  }

  private bindUserSocket(userId: string, socketId: string): void {
    const existing = this.userSockets.get(userId) ?? new Set<string>();
    existing.add(socketId);
    this.userSockets.set(userId, existing);
  }

  private unbindSocket(socketId: string): void {
    for (const [uid, set] of this.userSockets.entries()) {
      set.delete(socketId);
      if (set.size === 0) this.userSockets.delete(uid);
    }
  }

  public getOnlineUserIds(): Set<string> {
    return new Set(this.userSockets.keys());
  }

  public emitToUser(userId: string, event: string, payload: unknown): void {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    for (const sid of sockets) {
      this.io.to(sid).emit(event, payload);
    }
  }

  public startCallBilling(session: CallSessionRecord): void {
    this.clearCallTimers(session.id);

    const scheduleLowBalanceWarn = (callerCoins: number, rate: number) => {
      const entry = this.activeBillingTimers.get(session.id);
      if (!entry) return;
      if (entry.warnTimer) clearTimeout(entry.warnTimer);
      if (callerCoins < rate) {
        entry.warnTimer = setTimeout(() => {
          this.emitToUser(session.callerId, 'call:low_balance', {
            callId: session.id,
            secondsLeft: 15,
            ratePerMin: rate,
            callerCoins,
          });
        }, 45_000);
      }
    };

    const interval = setInterval(() => {
      const billed = this.db.calls.billMinute(session.id, false);
      if (!billed.ok) {
        const ended = this.db.calls.endCallSession(session.id, 'ended');
        this.clearCallTimers(session.id);
        const endPayload = {
          callId: session.id,
          reason: 'insufficient_coins',
          session: ended,
        };
        this.emitToUser(session.callerId, 'call:ended', endPayload);
        this.emitToUser(session.receiverId, 'call:ended', endPayload);
        return;
      }

      const tickPayload = {
        callId: session.id,
        session: billed.session,
        callerCoins: billed.callerCoins,
        receiverBeans: billed.receiverBeans,
        lowBalance: billed.lowBalance,
      };
      this.emitToUser(session.callerId, 'call:billed', tickPayload);
      this.emitToUser(session.receiverId, 'call:billed', tickPayload);
      scheduleLowBalanceWarn(billed.callerCoins, billed.session.ratePerMin);
    }, 60_000);

    this.activeBillingTimers.set(session.id, { interval });

    // Check if caller already cannot afford minute #2 after minute #1 was billed
    const caller = this.db.getUserById(session.callerId);
    if (caller) {
      scheduleLowBalanceWarn(caller.coins, session.ratePerMin);
    }
  }

  public clearCallTimers(callId: string): void {
    const entry = this.activeBillingTimers.get(callId);
    if (!entry) return;
    clearInterval(entry.interval);
    if (entry.warnTimer) clearTimeout(entry.warnTimer);
    this.activeBillingTimers.delete(callId);
  }
}
