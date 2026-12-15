import { DatabaseSync } from 'node:sqlite';
import {
  BEAN_CONVERSION_RATE,
  LUCKY_BEAN_CONVERSION_RATE,
  LUXURY_BEAN_CONVERSION_RATE,
} from '../types';
import { RawUserRow, toUserRecord } from './schema';
import { WalletRepository } from './walletRepository';

export const MALE_FREE_DM_LIMIT = 4;
export const PAID_DM_COIN_COST = 5;
export const DM_RECEIVER_BEAN_RATE = 0.85; // 85% Beans to receiver
export const DM_HOF_POOL_RATE = 0.15; // 15% to Gyanii InfoTech / Monthly Hall of Fame Pool

export interface DirectMessageRecord {
  id: number;
  senderId: string;
  receiverId: string;
  kind: 'text' | 'gift' | 'call';
  body: string;
  giftId?: string;
  giftName?: string;
  giftIcon?: string;
  coinsSpent: number;
  beansEarned: number;
  callId?: string;
  callType?: string;
  callDurationSec: number;
  isRead: boolean;
  createdAt: number;
}

export interface DmPeerSummary {
  id: string;
  miloId: string;
  username: string;
  avatarUrl: string;
  countryFlag: string;
  gender: string;
  level: number;
  faceVerified: boolean;
  callEnabled: boolean;
  voiceRate: number;
  videoRate: number;
  isOnline: boolean;
}

export interface DmConversationSummary {
  peer: DmPeerSummary;
  lastMessage: string;
  lastMessageKind: 'text' | 'gift' | 'call';
  lastMessageAt: number;
  unreadCount: number;
}

interface RawDmRow {
  id: number;
  sender_id: string;
  receiver_id: string;
  kind: string;
  body: string;
  gift_id: string | null;
  gift_name: string | null;
  gift_icon: string | null;
  coins_spent: number;
  beans_earned: number;
  call_id: string | null;
  call_type: string | null;
  call_duration_sec: number;
  is_read: number;
  created_at: number;
}

function toDmRecord(row: RawDmRow): DirectMessageRecord {
  const kind =
    row.kind === 'gift' || row.kind === 'call' ? row.kind : 'text';
  return {
    id: row.id,
    senderId: row.sender_id,
    receiverId: row.receiver_id,
    kind,
    body: row.body,
    giftId: row.gift_id ?? undefined,
    giftName: row.gift_name ?? undefined,
    giftIcon: row.gift_icon ?? undefined,
    coinsSpent: Number(row.coins_spent ?? 0),
    beansEarned: Number(row.beans_earned ?? 0),
    callId: row.call_id ?? undefined,
    callType: row.call_type ?? undefined,
    callDurationSec: Number(row.call_duration_sec ?? 0),
    isRead: row.is_read === 1,
    createdAt: row.created_at,
  };
}

export function currentMonthKey(): string {
  return new Date().toISOString().slice(0, 7); // YYYY-MM
}

export class DmRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly wallet: WalletRepository,
  ) {}

  public getPeerSummary(
    userId: string,
    onlineIds?: Set<string>,
  ): DmPeerSummary | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(userId) as RawUserRow | undefined;
    if (!row) return null;
    const u = toUserRecord(row);
    const isSeedBot = u.id.startsWith('host_r');
    return {
      id: u.id,
      miloId: u.miloId,
      username: u.username,
      avatarUrl: u.avatarUrl,
      countryFlag: u.countryFlag,
      gender: u.gender,
      level: u.level,
      faceVerified: u.faceVerified,
      callEnabled: u.callEnabled,
      voiceRate: u.voiceRate,
      videoRate: u.videoRate,
      isOnline: isSeedBot || (onlineIds?.has(u.id) ?? false),
    };
  }

  public getTotalUnreadCount(userId: string): number {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) as cnt FROM direct_messages WHERE receiver_id = ? AND is_read = 0',
      )
      .get(userId) as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  public getInbox(
    userId: string,
    onlineIds?: Set<string>,
  ): DmConversationSummary[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM direct_messages
         WHERE sender_id = ? OR receiver_id = ?
         ORDER BY created_at DESC, id DESC`,
      )
      .all(userId, userId) as unknown as RawDmRow[];

    const byPeer = new Map<
      string,
      { last: RawDmRow; unread: number }
    >();

    for (const r of rows) {
      const peerId = r.sender_id === userId ? r.receiver_id : r.sender_id;
      const existing = byPeer.get(peerId);
      const isUnread = r.receiver_id === userId && r.is_read === 0 ? 1 : 0;
      if (!existing) {
        byPeer.set(peerId, { last: r, unread: isUnread });
      } else if (isUnread) {
        existing.unread += 1;
      }
    }

    const conversations: DmConversationSummary[] = [];
    for (const [peerId, entry] of byPeer.entries()) {
      const peer = this.getPeerSummary(peerId, onlineIds);
      if (!peer) continue;
      const lastRec = toDmRecord(entry.last);
      conversations.push({
        peer,
        lastMessage: lastRec.body,
        lastMessageKind: lastRec.kind,
        lastMessageAt: lastRec.createdAt,
        unreadCount: entry.unread,
      });
    }

    return conversations;
  }

  public getFreeMessagesRemaining(senderId: string, receiverId: string): number {
    const senderRow = this.db
      .prepare('SELECT gender FROM users WHERE id = ?')
      .get(senderId) as { gender: string | null } | undefined;
    if ((senderRow?.gender ?? '').toLowerCase() === 'female') {
      return -1; // Unlimited free for female accounts
    }
    const row = this.db
      .prepare(
        `SELECT COUNT(*) as cnt FROM direct_messages
         WHERE sender_id = ? AND receiver_id = ? AND kind = 'text'`,
      )
      .get(senderId, receiverId) as { cnt: number };
    return Math.max(0, MALE_FREE_DM_LIMIT - Number(row?.cnt ?? 0));
  }

  public getThread(
    userId: string,
    peerId: string,
    limit = 60,
    onlineIds?: Set<string>,
  ): {
    peer: DmPeerSummary | null;
    messages: DirectMessageRecord[];
    freeMessagesRemaining: number;
    paidMessageCost: number;
  } {
    // Mark incoming messages from peer as read
    this.db
      .prepare(
        `UPDATE direct_messages SET is_read = 1
         WHERE sender_id = ? AND receiver_id = ? AND is_read = 0`,
      )
      .run(peerId, userId);

    const rows = this.db
      .prepare(
        `SELECT * FROM direct_messages
         WHERE (sender_id = ? AND receiver_id = ?)
            OR (sender_id = ? AND receiver_id = ?)
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(userId, peerId, peerId, userId, limit) as unknown as RawDmRow[];

    return {
      peer: this.getPeerSummary(peerId, onlineIds),
      messages: rows.reverse().map(toDmRecord),
      freeMessagesRemaining: this.getFreeMessagesRemaining(userId, peerId),
      paidMessageCost: PAID_DM_COIN_COST,
    };
  }

  public sendTextMessage(
    senderId: string,
    receiverId: string,
    rawBody: string,
  ):
    | {
        ok: true;
        message: DirectMessageRecord;
        freeMessagesRemaining: number;
        senderCoins: number;
      }
    | { ok: false; error: string } {
    const body = rawBody.trim().slice(0, 500);
    if (!body) return { ok: false, error: 'Message cannot be empty.' };
    if (senderId === receiverId) {
      return { ok: false, error: 'Cannot message yourself.' };
    }

    const senderRow = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(senderId) as RawUserRow | undefined;
    const receiverRow = this.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(receiverId) as RawUserRow | undefined;
    if (!senderRow || !receiverRow) {
      return { ok: false, error: 'User not found.' };
    }

    const freeRemaining = this.getFreeMessagesRemaining(senderId, receiverId);
    const coinsSpent = freeRemaining === 0 ? PAID_DM_COIN_COST : 0;

    if (coinsSpent > 0 && senderRow.coins < coinsSpent) {
      return {
        ok: false,
        error: `Not enough coins. Each message costs ${PAID_DM_COIN_COST} Coins after ${MALE_FREE_DM_LIMIT} free messages.`,
      };
    }

    let beansEarned = 0;
    if (coinsSpent > 0) {
      this.wallet.updateWallet(senderId, -coinsSpent, 0, 'dm_message_sent');
      beansEarned = Number((coinsSpent * DM_RECEIVER_BEAN_RATE).toFixed(2));
      this.wallet.updateWallet(receiverId, 0, beansEarned, 'dm_message_received');
      this.creditHallOfFamePool(coinsSpent * DM_HOF_POOL_RATE, 0, coinsSpent);
    }

    const now = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO direct_messages (
          sender_id, receiver_id, kind, body, coins_spent, beans_earned, is_read, created_at
        ) VALUES (?, ?, 'text', ?, ?, ?, 0, ?)`,
      )
      .run(senderId, receiverId, body, coinsSpent, beansEarned, now);

    const inserted = this.db
      .prepare('SELECT * FROM direct_messages WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as unknown as RawDmRow;

    const updatedSender = this.db
      .prepare('SELECT coins FROM users WHERE id = ?')
      .get(senderId) as { coins: number };

    return {
      ok: true,
      message: toDmRecord(inserted),
      freeMessagesRemaining: this.getFreeMessagesRemaining(senderId, receiverId),
      senderCoins: Number(updatedSender?.coins ?? senderRow.coins),
    };
  }

  public sendDmGift(
    senderId: string,
    receiverId: string,
    params: {
      giftId: string;
      giftName: string;
      giftIcon: string;
      category: string;
      unitCost: number;
      quantity: number;
    },
  ):
    | {
        ok: true;
        message: DirectMessageRecord;
        senderCoins: number;
        beansEarned: number;
      }
    | { ok: false; error: string } {
    const qty =
      params.category === 'Luxury'
        ? 1
        : Math.max(1, Math.min(99, Math.floor(params.quantity || 1)));
    const totalCost = Math.max(1, Math.floor(params.unitCost)) * qty;

    const senderRow = this.db
      .prepare('SELECT coins FROM users WHERE id = ?')
      .get(senderId) as { coins: number } | undefined;
    if (!senderRow || senderRow.coins < totalCost) {
      return { ok: false, error: 'Not enough coins to send this gift.' };
    }

    const rate =
      params.category === 'Luxury'
        ? LUXURY_BEAN_CONVERSION_RATE
        : params.category === 'Lucky'
        ? LUCKY_BEAN_CONVERSION_RATE
        : BEAN_CONVERSION_RATE;
    const beansEarned = Number((totalCost * rate).toFixed(2));

    this.wallet.updateWallet(senderId, -totalCost, 0, 'dm_gift_sent');
    this.wallet.updateWallet(receiverId, 0, beansEarned, 'dm_gift_received');

    const body = `Sent ${qty}× ${params.giftName} ${params.giftIcon}`;
    const now = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO direct_messages (
          sender_id, receiver_id, kind, body, gift_id, gift_name, gift_icon,
          coins_spent, beans_earned, is_read, created_at
        ) VALUES (?, ?, 'gift', ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        senderId,
        receiverId,
        body,
        params.giftId,
        params.giftName,
        params.giftIcon,
        totalCost,
        beansEarned,
        now,
      );

    const inserted = this.db
      .prepare('SELECT * FROM direct_messages WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as unknown as RawDmRow;
    const updatedSender = this.db
      .prepare('SELECT coins FROM users WHERE id = ?')
      .get(senderId) as { coins: number };

    return {
      ok: true,
      message: toDmRecord(inserted),
      senderCoins: Number(updatedSender?.coins ?? 0),
      beansEarned,
    };
  }

  public insertCallSummaryMessage(params: {
    callerId: string;
    receiverId: string;
    callId: string;
    callType: 'voice' | 'video';
    status: string;
    durationSec: number;
    totalCoins: number;
    totalBeans: number;
  }): DirectMessageRecord {
    const label = params.callType === 'video' ? '📹 Video Call' : '📞 Voice Call';
    const mins = Math.floor(params.durationSec / 60);
    const secs = params.durationSec % 60;
    const durStr = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
    const body =
      params.status === 'ended' && params.durationSec > 0
        ? `${label} • ${durStr}`
        : params.status === 'declined'
        ? `${label} declined`
        : `Missed ${label}`;

    const now = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO direct_messages (
          sender_id, receiver_id, kind, body, coins_spent, beans_earned,
          call_id, call_type, call_duration_sec, is_read, created_at
        ) VALUES (?, ?, 'call', ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        params.callerId,
        params.receiverId,
        body,
        params.totalCoins,
        params.totalBeans,
        params.callId,
        params.callType,
        params.durationSec,
        now,
      );

    const inserted = this.db
      .prepare('SELECT * FROM direct_messages WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as unknown as RawDmRow;
    return toDmRecord(inserted);
  }

  public creditHallOfFamePool(
    poolCoinsDelta: number,
    callCoinsDelta: number,
    dmCoinsDelta: number,
  ): void {
    const month = currentMonthKey();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO hall_of_fame_pool (month_key, pool_coins, total_call_coins, total_dm_coins, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(month_key) DO UPDATE SET
           pool_coins = pool_coins + excluded.pool_coins,
           total_call_coins = total_call_coins + excluded.total_call_coins,
           total_dm_coins = total_dm_coins + excluded.total_dm_coins,
           updated_at = excluded.updated_at`,
      )
      .run(month, poolCoinsDelta, callCoinsDelta, dmCoinsDelta, now);
  }
}
