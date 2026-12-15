import { DatabaseSync } from 'node:sqlite';
import { GameHistoryEntry, LuxuryMomentRecord } from '../types';
import { RawUserRow, toUserRecord, UserRecord } from './schema';

interface RawGameHistoryRow {
  id: number;
  user_id: string;
  player_name: string;
  room_id: string;
  round: number;
  picks: string;
  digits: string;
  winning_number: number;
  spent: number;
  returned: number;
  net: number;
  created_at: number;
}

interface RawMomentRow {
  id: number;
  user_id: string;
  sender_name: string;
  receiver_name: string;
  gift_id: string;
  gift_name: string;
  gift_icon: string;
  beans_earned: number;
  room_title: string;
  sent_at_ms: number;
  is_posted: number;
}

export class SocialRepository {
  constructor(private readonly db: DatabaseSync) {}

  public toggleFriend(
    userId: string,
    targetUserId: string,
  ): { isFriend: boolean; friendIds: string[] } {
    if (!targetUserId || userId === targetUserId) {
      return {
        isFriend: false,
        friendIds: this.getFriendSummary(userId).friendIds,
      };
    }

    const target = this.db
      .prepare('SELECT id FROM users WHERE id = ?')
      .get(targetUserId);
    if (!target) {
      return {
        isFriend: false,
        friendIds: this.getFriendSummary(userId).friendIds,
      };
    }

    const existing = this.db
      .prepare(
        'SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?',
      )
      .get(userId, targetUserId);

    let isFriend = false;
    if (existing) {
      this.db
        .prepare('DELETE FROM friendships WHERE user_id = ? AND friend_id = ?')
        .run(userId, targetUserId);
    } else {
      this.db
        .prepare(
          'INSERT INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)',
        )
        .run(userId, targetUserId, Date.now());
      isFriend = true;
    }

    return {
      isFriend,
      friendIds: this.getFriendSummary(userId).friendIds,
    };
  }

  public getFriendSummary(userId: string): {
    friends: UserRecord[];
    followers: UserRecord[];
    friendIds: string[];
    friendCount: number;
    followingCount: number;
    followersCount: number;
  } {
    const rows = this.db
      .prepare(
        `SELECT u.* FROM friendships f
         JOIN users u ON u.id = f.friend_id
         WHERE f.user_id = ?
         ORDER BY f.created_at DESC`,
      )
      .all(userId) as unknown as RawUserRow[];

    const followerRows = this.db
      .prepare(
        `SELECT u.* FROM friendships f
         JOIN users u ON u.id = f.user_id
         WHERE f.friend_id = ?
         ORDER BY f.created_at DESC`,
      )
      .all(userId) as unknown as RawUserRow[];

    const friends = rows.map((r) => toUserRecord(r));
    const followers = followerRows.map((r) => toUserRecord(r));
    return {
      friends,
      followers,
      friendIds: friends.map((f) => f.id),
      friendCount: friends.length,
      followingCount: friends.length,
      followersCount: followers.length,
    };
  }

  public recordGameHistory(entry: {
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
  }): void {
    this.db
      .prepare(
        `INSERT INTO game_history (
          user_id, player_name, room_id, round, picks, digits, winning_number,
          spent, returned, net, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.userId,
        entry.playerName,
        entry.roomId,
        entry.round,
        entry.picks,
        JSON.stringify(entry.digits),
        entry.winningNumber,
        entry.spent,
        entry.returned,
        entry.net,
        Date.now(),
      );
  }

  public getGameHistory(userId: string, limit = 30): GameHistoryEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM game_history
         WHERE user_id = ?
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(userId, limit) as unknown as RawGameHistoryRow[];

    return rows.map((r) => this.mapGameHistoryRow(r));
  }

  public getAllGameHistory(limit = 50): GameHistoryEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM game_history
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(limit) as unknown as RawGameHistoryRow[];

    return rows.map((r) => this.mapGameHistoryRow(r));
  }

  public recordLuxuryMoment(entry: {
    userId: string;
    senderName: string;
    receiverName: string;
    giftId: string;
    giftName: string;
    giftIcon: string;
    beansEarned: number;
    roomTitle: string;
    sentAtMs: number;
  }): LuxuryMomentRecord {
    const res = this.db
      .prepare(
        `INSERT INTO luxury_moments (
          user_id, sender_name, receiver_name, gift_id, gift_name, gift_icon,
          beans_earned, room_title, sent_at_ms, is_posted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      )
      .run(
        entry.userId,
        entry.senderName,
        entry.receiverName,
        entry.giftId,
        entry.giftName,
        entry.giftIcon,
        entry.beansEarned,
        entry.roomTitle,
        entry.sentAtMs,
      );
    return {
      id: Number(res.lastInsertRowid),
      ...entry,
      isPosted: false,
    };
  }

  public getUserMoments(userId: string, limit = 20): LuxuryMomentRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM luxury_moments
         WHERE user_id = ?
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(userId, limit) as unknown as RawMomentRow[];

    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      senderName: r.sender_name,
      receiverName: r.receiver_name,
      giftId: r.gift_id,
      giftName: r.gift_name,
      giftIcon: r.gift_icon,
      beansEarned: r.beans_earned,
      roomTitle: r.room_title,
      sentAtMs: r.sent_at_ms,
      isPosted: r.is_posted === 1,
    }));
  }

  public toggleMomentPosted(userId: string, momentId: number): boolean | null {
    const row = this.db
      .prepare('SELECT is_posted FROM luxury_moments WHERE id = ? AND user_id = ?')
      .get(momentId, userId) as { is_posted: number } | undefined;
    if (!row) return null;
    const next = row.is_posted === 1 ? 0 : 1;
    this.db
      .prepare('UPDATE luxury_moments SET is_posted = ? WHERE id = ? AND user_id = ?')
      .run(next, momentId, userId);
    return next === 1;
  }

  private mapGameHistoryRow(r: RawGameHistoryRow): GameHistoryEntry {
    let parsed: [number, number, number] = [0, 0, 0];
    try {
      const arr = JSON.parse(r.digits);
      if (Array.isArray(arr) && arr.length >= 3) {
        parsed = [
          Number(arr[0]) || 0,
          Number(arr[1]) || 0,
          Number(arr[2]) || 0,
        ];
      }
    } catch {
      // fallback [0, 0, 0]
    }
    return {
      id: r.id,
      userId: r.user_id,
      playerName: r.player_name ?? 'PLAYER',
      roomId: r.room_id,
      round: r.round,
      picks: r.picks,
      digits: parsed,
      winningNumber: r.winning_number,
      spent: r.spent,
      returned: r.returned,
      net: r.net,
      createdAt: r.created_at,
    };
  }
}
