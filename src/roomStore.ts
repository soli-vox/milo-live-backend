import { randomInt } from 'node:crypto';
import { RollerDb } from './db';
import {
  BEAN_CONVERSION_RATE,
  DEFAULT_STARTING_COINS,
  ELITE_LUXURY_GIFT_IDS,
  ELITE_LUXURY_MIN_WEALTH_LEVEL,
  HOT_POOL_FEED_RATE,
  LUCKY_BEAN_CONVERSION_RATE,
  LUCKY_POOL_FEED_RATE,
  LUXURY_BEAN_CONVERSION_RATE,
  LuxuryMomentRecord,
  MAX_SEATS,
  RoomStatePayload,
  RoomSummary,
  SeatRequestItem,
  ServerChatMessage,
  ServerPlayer,
  ServerRoundResult,
} from './types';

const PALETTE = [
  '#FBBF24',
  '#F43F5E',
  '#38BDF8',
  '#10B981',
  '#8B5CF6',
  '#F59E0B',
  '#14B8A6',
  '#D946EF',
];

interface LiveRoom {
  id: string;
  title: string;
  vibeTag: string;
  countryFlag: string;
  language: string;
  hostLevel: number;
  isPersistent: boolean;
  isPlayingRoller: boolean;
  players: ServerPlayer[];
  messages: ServerChatMessage[];
  msgSeq: number;
  seatSeq: number;
  coHostIds: Set<string>;
  bannedUserIds: Set<string>;
  kickedUserIds: Set<string>;
  seatRequests: Map<string, SeatRequestItem>;
  pendingInvites: Map<string, { invitedBy: string; seatIndex?: number }>;
}

export interface GiftEventPayload {
  senderName: string;
  giftId: string;
  giftIcon: string;
  giftName: string;
  category: string;
  quantity: number;
  beansEach: number;
  targetIds: string[];
  targetLabel: string;
  roomTitle: string;
  sentAtMs: number;
}

export class RoomStore {
  private readonly rooms = new Map<string, LiveRoom>();
  private readonly socketToMember = new Map<
    string,
    { roomId: string; playerId: string }
  >();
  private readonly luckyMissStreak = new Map<string, number>();

  constructor(private readonly db: RollerDb) {
    this.seedDefaultRooms();
  }

  private seedDefaultRooms(): void {
    this.createSeedRoom(
      'r1',
      'Friday Lucky Roller Squad',
      'Roller Party',
      'ARIA',
      '🇳🇵',
      'English',
      20,
    );
    this.createSeedRoom(
      'r2',
      'New Friends Welcome!',
      'New Friends',
      'NOVA',
      '🇮🇳',
      'English',
      11,
    );
    this.createSeedRoom(
      'r3',
      'Midnight Chill & Gifts',
      'Chill Chat',
      'PUKU',
      '🇳🇵',
      'Nepali',
      16,
    );
    this.createSeedRoom(
      'r4',
      'London VIP Roller Table',
      'Roller Party',
      'MAISIE',
      '🇬🇧',
      'English',
      14,
    );
    this.createSeedRoom(
      'r5',
      'Seoul Music & Voice Hangout',
      'Chill Chat',
      'JIWOO',
      '🇰🇷',
      'Korean',
      13,
    );
    this.createSeedRoom(
      'r6',
      'Global Gamers Co-op Lounge',
      'New Friends',
      'ALEX',
      '🇺🇸',
      'English',
      18,
    );
  }

  private createSeedRoom(
    id: string,
    title: string,
    vibeTag: string,
    hostName: string,
    flag: string,
    language: string,
    level: number,
  ): void {
    const dbUser = this.db.getUserById(`host_${id}`);
    // 1 dummy seated guest (+ Host = 2 occupied seats) so progressive 2->4->6->8 expansion is easy to test!
    const seatedBotSpecs: Array<[string, string, number, string, number, boolean]> = [
      ['KAI', '#38BDF8', 85, '🇰🇷', 12, true],
      // Unseated audience players who can be pulled to seats or bet in Roller!
      ['LUNA', '#F43F5E', 60, '🇺🇸', 10, false],
      ['ZARA', '#D946EF', 0, '🇫🇷', 5, false],
      ['LEO', '#38BDF8', 0, '🇩🇪', 5, false],
      ['MILA', '#F43F5E', 0, '🇧🇷', 6, false],
    ];
    const players: ServerPlayer[] = [
      {
        id: `host_${id}`,
        socketId: `bot_${id}`,
        name: dbUser?.username ?? hostName,
        colorHex: '#FBBF24',
        coins: dbUser?.coins ?? 50000,
        beans: dbUser?.beans ?? 180,
        isHost: true,
        isSeated: true,
        camOn: true,
        micOn: true,
        isSpeaking: true,
        seatOrder: 0,
        countryFlag: dbUser?.countryFlag ?? flag,
        level: dbUser?.level ?? level,
        lastNet: null,
      },
    ];
    seatedBotSpecs.forEach(([bName, bCol, bBeans, bFlag, bLvl, isSeated], idx) => {
      if (bName === (dbUser?.username ?? hostName)) return;
      players.push({
        id: `bot_${id}_${idx + 1}`,
        socketId: `bot_${id}_${idx + 1}`,
        name: bName,
        colorHex: bCol,
        coins: 50000,
        beans: bBeans,
        isHost: false,
        isSeated,
        camOn: isSeated,
        micOn: isSeated,
        isSpeaking: isSeated && idx === 0,
        seatOrder: idx + 1,
        countryFlag: bFlag,
        level: bLvl,
        lastNet: null,
      });
    });

    const room: LiveRoom = {
      id,
      title,
      vibeTag,
      countryFlag: dbUser?.countryFlag ?? flag,
      language: dbUser?.language ?? language,
      hostLevel: dbUser?.level ?? level,
      isPersistent: true,
      isPlayingRoller: true,
      players,
      messages: [
        {
          id: 1,
          senderName: dbUser?.username ?? hostName,
          senderColorHex: '#FBBF24',
          text: `Welcome to ${title}! Real-time server room is live ✨`,
          isGift: false,
          isWin: false,
          canGiftBigWin: false,
        },
      ],
      msgSeq: 2,
      seatSeq: players.length,
      coHostIds: new Set<string>(),
      bannedUserIds: new Set<string>(),
      kickedUserIds: new Set<string>(),
      seatRequests: new Map<string, SeatRequestItem>(),
      pendingInvites: new Map<string, { invitedBy: string; seatIndex?: number }>(),
    };
    this.rooms.set(id, room);
  }

  public getOrderedSeats(room: LiveRoom): ServerPlayer[] {
    const seated = room.players.filter((p) => p.isSeated);
    const host = seated.filter((p) => p.isHost);
    const receivers = seated
      .filter((p) => !p.isHost)
      .sort((a, b) => b.beans - a.beans || a.seatOrder - b.seatOrder);
    return [...host, ...receivers].slice(0, MAX_SEATS);
  }

  public toSummary(room: LiveRoom): RoomSummary {
    const seats = this.getOrderedSeats(room);
    const host = seats[0] ?? room.players[0];
    return {
      id: room.id,
      title: room.title,
      vibeTag: room.vibeTag,
      hostName: host?.name ?? 'HOST',
      hostColorHex: host?.colorHex ?? '#FBBF24',
      countryFlag: room.countryFlag,
      language: room.language,
      hostLevel: room.hostLevel,
      onlineCount: room.players.length,
      occupiedSeats: seats.length,
      maxSeats: MAX_SEATS,
      isPlayingRoller: room.isPlayingRoller,
    };
  }

  public listRooms(): RoomSummary[] {
    return Array.from(this.rooms.values()).map((r) => this.toSummary(r));
  }

  public getOnlineRoomByUserId(userId: string): RoomSummary | null {
    for (const room of this.rooms.values()) {
      if (room.players.some((p) => p.id === userId)) {
        return this.toSummary(room);
      }
    }
    return null;
  }

  public getRoomPlayers(roomId: string): ServerPlayer[] {
    const room = this.rooms.get(roomId);
    return room ? room.players : [];
  }

  public getRoomTitle(roomId: string): string {
    const room = this.rooms.get(roomId);
    return room ? `${room.title} (${room.id})` : roomId;
  }

  public forceCloseRoom(roomId: string): { ok: boolean; title?: string; error?: string } {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, error: 'Room not found.' };
    if (room.isPersistent) {
      return { ok: false, error: 'Persistent showcase rooms cannot be deleted.' };
    }
    for (const p of room.players) {
      this.socketToMember.delete(p.socketId);
    }
    this.rooms.delete(roomId);
    return { ok: true, title: room.title };
  }

  public moderateSeat(
    hostSocketId: string,
    targetPlayerId: string,
    action: 'mute' | 'unmute' | 'kick' | 'remove_seat' | 'kick_room' | 'ban_room',
  ): {
    ok: boolean;
    roomId?: string;
    targetName?: string;
    targetSocketId?: string;
    error?: string;
  } {
    const found = this.findMember(hostSocketId);
    if (!found) return { ok: false, error: 'Not in room.' };
    const actor = found.player;
    const isCoHost = found.room.coHostIds.has(actor.id);
    if (!actor.isHost && !isCoHost) {
      return { ok: false, error: 'Only Host or Co-Host can moderate.' };
    }
    const target = found.room.players.find((p) => p.id === targetPlayerId);
    if (!target || target.isHost) {
      return { ok: false, error: 'Cannot moderate Host.' };
    }
    if (!actor.isHost && found.room.coHostIds.has(target.id)) {
      return { ok: false, error: 'Co-Host cannot moderate another Co-Host.' };
    }

    const targetSocketId = target.socketId;
    const targetName = target.name;
    if (action === 'mute') {
      target.micOn = false;
      target.isSpeaking = false;
    } else if (action === 'unmute') {
      target.micOn = true;
    } else if (action === 'kick' || action === 'remove_seat') {
      target.isSeated = false;
      target.micOn = false;
      target.isSpeaking = false;
    } else if (action === 'kick_room' || action === 'ban_room') {
      found.room.players = found.room.players.filter((p) => p.id !== target.id);
      found.room.coHostIds.delete(target.id);
      found.room.seatRequests.delete(target.id);
      found.room.pendingInvites.delete(target.id);
      this.socketToMember.delete(targetSocketId);
      if (action === 'ban_room') {
        found.room.bannedUserIds.add(target.id);
      } else {
        // Session-scoped kick: cleared automatically if Host reopens a new party!
        found.room.kickedUserIds.add(target.id);
      }
    }
    return { ok: true, roomId: found.room.id, targetName, targetSocketId };
  }

  public assignCoHost(
    hostSocketId: string,
    targetPlayerId: string,
    assign: boolean,
  ): { ok: boolean; roomId?: string; targetName?: string; error?: string } {
    const found = this.findMember(hostSocketId);
    if (!found || !found.player.isHost) {
      return { ok: false, error: 'Only the Room Host can assign Co-Hosts.' };
    }
    const target = found.room.players.find((p) => p.id === targetPlayerId);
    if (!target || target.isHost) {
      return { ok: false, error: 'Target player not found.' };
    }
    if (assign) {
      if (
        !found.room.coHostIds.has(target.id) &&
        found.room.coHostIds.size >= 3
      ) {
        return { ok: false, error: 'Maximum 3 Co-Hosts allowed per party.' };
      }
      found.room.coHostIds.add(target.id);
      target.isCoHost = true;
    } else {
      found.room.coHostIds.delete(target.id);
      target.isCoHost = false;
    }
    return { ok: true, roomId: found.room.id, targetName: target.name };
  }

  public requestEmptySeat(
    socketId: string,
    seatIndex?: number,
  ): {
    ok: boolean;
    directSeated?: boolean;
    roomId?: string;
    playerName?: string;
    error?: string;
  } {
    const found = this.findMember(socketId);
    if (!found) return { ok: false, error: 'Not in room.' };
    const { room, player } = found;
    if (player.isSeated) return { ok: true, directSeated: true, roomId: room.id };
    if (this.getOrderedSeats(room).length >= MAX_SEATS) {
      return { ok: false, error: 'All seats are currently full.' };
    }
    // Host & Co-Hosts can sit directly on any empty seat!
    if (player.isHost || room.coHostIds.has(player.id)) {
      player.isSeated = true;
      player.seatOrder = seatIndex ?? room.seatSeq++;
      room.seatRequests.delete(player.id);
      return {
        ok: true,
        directSeated: true,
        roomId: room.id,
        playerName: player.name,
      };
    }
    room.seatRequests.set(player.id, {
      playerId: player.id,
      name: player.name,
      countryFlag: player.countryFlag,
      level: player.level,
      seatIndex,
    });
    return {
      ok: true,
      directSeated: false,
      roomId: room.id,
      playerName: player.name,
    };
  }

  public inviteToSeat(
    actorSocketId: string,
    targetPlayerId: string,
    seatIndex?: number,
  ): {
    ok: boolean;
    roomId?: string;
    targetSocketId?: string;
    inviterName?: string;
    inviterRole?: string;
    error?: string;
  } {
    const found = this.findMember(actorSocketId);
    if (!found) return { ok: false, error: 'Not in room.' };
    const { room, player: actor } = found;
    const isCoHost = room.coHostIds.has(actor.id);
    if (!actor.isHost && !isCoHost) {
      return { ok: false, error: 'Only Host or Co-Host can pull players to seats.' };
    }
    if (this.getOrderedSeats(room).length >= MAX_SEATS) {
      return { ok: false, error: 'All seats are full.' };
    }
    const target = room.players.find((p) => p.id === targetPlayerId);
    if (!target) return { ok: false, error: 'Player not found in room.' };
    if (target.isSeated) return { ok: false, error: 'Player is already seated.' };

    room.pendingInvites.set(target.id, {
      invitedBy: actor.name,
      seatIndex,
    });
    return {
      ok: true,
      roomId: room.id,
      targetSocketId: target.socketId,
      inviterName: actor.name,
      inviterRole: actor.isHost ? 'Host' : 'Co-Host',
    };
  }

  public respondSeatInvite(
    socketId: string,
    accept: boolean,
  ): { ok: boolean; roomId?: string; playerName?: string; accepted?: boolean } {
    const found = this.findMember(socketId);
    if (!found) return { ok: false };
    const { room, player } = found;
    const inv = room.pendingInvites.get(player.id);
    room.pendingInvites.delete(player.id);
    room.seatRequests.delete(player.id);
    if (accept && inv && this.getOrderedSeats(room).length < MAX_SEATS) {
      player.isSeated = true;
      player.seatOrder = inv.seatIndex ?? room.seatSeq++;
      return { ok: true, roomId: room.id, playerName: player.name, accepted: true };
    }
    return { ok: true, roomId: room.id, playerName: player.name, accepted: false };
  }

  public reviewSeatRequest(
    actorSocketId: string,
    targetPlayerId: string,
    approve: boolean,
  ): { ok: boolean; roomId?: string; targetName?: string; error?: string } {
    const found = this.findMember(actorSocketId);
    if (!found) return { ok: false, error: 'Not in room.' };
    const { room, player: actor } = found;
    if (!actor.isHost && !room.coHostIds.has(actor.id)) {
      return { ok: false, error: 'Only Host or Co-Host can review seat requests.' };
    }
    const req = room.seatRequests.get(targetPlayerId);
    room.seatRequests.delete(targetPlayerId);
    if (!req) return { ok: false, error: 'Request no longer pending.' };
    const target = room.players.find((p) => p.id === targetPlayerId);
    if (!target) return { ok: false, error: 'Player left the room.' };
    if (approve && this.getOrderedSeats(room).length < MAX_SEATS) {
      target.isSeated = true;
      target.seatOrder = req.seatIndex ?? room.seatSeq++;
    }
    return { ok: true, roomId: room.id, targetName: target.name };
  }

  public getRoomState(roomId: string): RoomStatePayload | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const seats = this.getOrderedSeats(room);
    const roomTotalBeans = Number(
      seats.reduce((sum, p) => sum + p.beans, 0).toFixed(2),
    );
    return {
      room: this.toSummary(room),
      seats,
      allPlayers: room.players.map((p) => ({
        ...p,
        isCoHost: room.coHostIds.has(p.id),
      })),
      messages: room.messages,
      roomTotalBeans,
      seatRequests: Array.from(room.seatRequests.values()),
    };
  }

  public getMembership(socketId: string) {
    return this.socketToMember.get(socketId) ?? null;
  }

  public getMember(
    socketId: string,
  ): { roomId: string; player: ServerPlayer } | null {
    const found = this.findMember(socketId);
    if (!found) return null;
    return { roomId: found.room.id, player: found.player };
  }

  public createRoom(params: {
    socketId: string;
    userId?: string;
    title: string;
    vibeTag: string;
    hostName: string;
    startingCoins?: number;
    countryFlag?: string;
    language?: string;
  }): { roomId: string; playerId: string; state: RoomStatePayload } {
    this.leaveRoom(params.socketId);

    const dbUser = params.userId ? this.db.getUserById(params.userId) : null;
    const id = `room_${Date.now().toString(36)}`;
    const cleanHost =
      dbUser?.username ??
      (params.hostName.trim().toUpperCase().slice(0, 10) || 'HOST');
    const cleanTitle = params.title.trim().slice(0, 28) || `${cleanHost} Party`;
    const coins = dbUser?.coins ?? this.clampCoins(params.startingCoins);
    const playerId = dbUser?.id ?? `u_${params.socketId.slice(0, 8)}`;

    const host: ServerPlayer = {
      id: playerId,
      socketId: params.socketId,
      name: cleanHost,
      colorHex: '#FBBF24',
      coins,
      beans: dbUser?.beans ?? 0,
      isHost: true,
      isSeated: true,
      camOn: true,
      micOn: true,
      isSpeaking: true,
      seatOrder: 0,
      countryFlag: dbUser?.countryFlag ?? params.countryFlag ?? '🇬🇧',
      avatarUrl: dbUser?.avatarUrl ?? '',
      level: dbUser?.level ?? 10,
      lastNet: null,
    };

    const room: LiveRoom = {
      id,
      title: cleanTitle,
      vibeTag: params.vibeTag || 'Roller Party',
      countryFlag: host.countryFlag,
      language: dbUser?.language ?? params.language ?? 'English',
      hostLevel: host.level,
      isPersistent: false,
      isPlayingRoller: true,
      players: [host],
      messages: [
        {
          id: 1,
          senderName: cleanHost,
          senderColorHex: host.colorHex,
          text: `Welcome to ${cleanTitle}! Host is live at Seat 0 👑`,
          isGift: false,
          isWin: false,
          canGiftBigWin: false,
        },
      ],
      msgSeq: 2,
      seatSeq: 1,
      coHostIds: new Set<string>(),
      bannedUserIds: new Set<string>(),
      kickedUserIds: new Set<string>(),
      seatRequests: new Map<string, SeatRequestItem>(),
      pendingInvites: new Map<string, { invitedBy: string; seatIndex?: number }>(),
    };

    this.rooms.set(id, room);
    this.socketToMember.set(params.socketId, { roomId: id, playerId });
    return { roomId: id, playerId, state: this.getRoomState(id)! };
  }

  public joinRoom(params: {
    socketId: string;
    userId?: string;
    roomId: string;
    userName: string;
    startingCoins?: number;
    countryFlag?: string;
  }): {
    roomId: string;
    playerId: string;
    player: ServerPlayer;
    state: RoomStatePayload;
  } | null {
    const room = this.rooms.get(params.roomId);
    if (!room) return null;

    this.leaveRoom(params.socketId);

    const dbUser = params.userId ? this.db.getUserById(params.userId) : null;
    const cleanName =
      dbUser?.username ??
      (params.userName.trim().toUpperCase().slice(0, 10) || 'GUEST');
    const playerId = dbUser?.id ?? `u_${params.socketId.slice(0, 8)}`;

    if (room.bannedUserIds.has(playerId) || room.kickedUserIds.has(playerId)) {
      return null;
    }

    // Deduplicate if user reconnects on another socket
    room.players = room.players.filter((p) => p.id !== playerId);

    const seatOrder = room.seatSeq++;

    const player: ServerPlayer = {
      id: playerId,
      socketId: params.socketId,
      name: cleanName,
      colorHex: PALETTE[seatOrder % PALETTE.length],
      coins: dbUser?.coins ?? this.clampCoins(params.startingCoins),
      beans: dbUser?.beans ?? 0,
      isHost: false,
      isCoHost: room.coHostIds.has(playerId),
      // Players always join as Audience first — Host/Co-Host pulls them or they request an empty seat!
      isSeated: false,
      camOn: false,
      micOn: true,
      isSpeaking: false,
      seatOrder,
      countryFlag: dbUser?.countryFlag ?? params.countryFlag ?? '🇬🇧',
      avatarUrl: dbUser?.avatarUrl ?? '',
      level: dbUser?.level ?? 1,
      lastNet: null,
    };

    room.players.push(player);
    this.socketToMember.set(params.socketId, { roomId: room.id, playerId });

    this.pushMessage(room, {
      senderName: player.name,
      senderLevel: player.level,
      senderColorHex: player.colorHex,
      text: 'joined the room',
      isJoin: true,
    });

    return {
      roomId: room.id,
      playerId,
      player,
      state: this.getRoomState(room.id)!,
    };
  }

  public leaveRoom(
    socketId: string,
  ): { roomId: string; deleted: boolean } | null {
    const member = this.socketToMember.get(socketId);
    if (!member) return null;
    this.socketToMember.delete(socketId);

    const room = this.rooms.get(member.roomId);
    if (!room) return null;

    const leaving = room.players.find((p) => p.id === member.playerId);
    room.players = room.players.filter((p) => p.id !== member.playerId);

    if (!room.isPersistent && room.players.length === 0) {
      this.rooms.delete(room.id);
      return { roomId: room.id, deleted: true };
    }

    if (leaving) {
      this.pushMessage(room, {
        senderName: '✨ ROOM',
        senderColorHex: '#94A3B8',
        text: `${leaving.name} left the party.`,
      });
    }
    return { roomId: room.id, deleted: false };
  }

  public updateMedia(
    socketId: string,
    patch: { camOn?: boolean; micOn?: boolean; isSpeaking?: boolean },
  ): string | null {
    const found = this.findMember(socketId);
    if (!found) return null;
    if (typeof patch.camOn === 'boolean') found.player.camOn = patch.camOn;
    if (typeof patch.micOn === 'boolean') {
      found.player.micOn = patch.micOn;
      if (!patch.micOn) found.player.isSpeaking = false;
    }
    if (typeof patch.isSpeaking === 'boolean' && found.player.micOn) {
      found.player.isSpeaking = patch.isSpeaking;
    }
    return found.room.id;
  }

  public setSeated(socketId: string, seated: boolean): string | null {
    const found = this.findMember(socketId);
    if (!found || found.player.isHost) return null;
    if (seated && this.getOrderedSeats(found.room).length >= MAX_SEATS) {
      return null;
    }
    found.player.isSeated = seated;
    return found.room.id;
  }

  public sendChat(socketId: string, text: string): string | null {
    const found = this.findMember(socketId);
    const clean = text.trim().slice(0, 120);
    if (!found || !clean) return null;

    this.pushMessage(found.room, {
      senderName: found.player.name,
      senderLevel: found.player.level,
      senderColorHex: found.player.colorHex,
      text: clean,
    });
    return found.room.id;
  }

  public spendCoins(roomId: string, playerId: string, amount: number): boolean {
    if (amount <= 0) return false;
    const room = this.rooms.get(roomId);
    const player = room?.players.find((p) => p.id === playerId);
    if (!player || player.coins < amount) return false;
    player.coins -= amount;
    this.db.updateWallet(playerId, -amount, 0, 'roller_bet');
    return true;
  }

  public creditCoins(roomId: string, playerId: string, amount: number): void {
    if (amount <= 0) return;
    const room = this.rooms.get(roomId);
    const player = room?.players.find((p) => p.id === playerId);
    if (!player) return;
    player.coins += amount;
    this.db.updateWallet(playerId, amount, 0, 'roller_win');
  }

  public setPlayerLastNet(
    roomId: string,
    playerId: string,
    net: number | null,
  ): void {
    const room = this.rooms.get(roomId);
    const player = room?.players.find((p) => p.id === playerId);
    if (player) player.lastNet = net;
  }

  public clearAllLastNets(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    for (const p of room.players) {
      p.lastNet = null;
    }
  }

  public awardCoopFeverBeans(roomId: string, beansEach: number): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    for (const p of room.players) {
      if (!p.isSeated) continue;
      p.beans = Number((p.beans + beansEach).toFixed(2));
      this.db.updateWallet(p.id, 0, beansEach, 'coop_fever');
    }
    this.pushMessage(room, {
      senderName: '🔥 CO-OP FEVER',
      senderColorHex: '#F43F5E',
      text: `Room Fever 100%! Every seated friend earned +${beansEach} Beans!`,
      isGift: true,
    });
  }

  public addWinAnnouncement(roomId: string, result: ServerRoundResult): void {
    const room = this.rooms.get(roomId);
    if (!room || result.winners.length === 0) return;

    if (result.winners.length > 1) {
      const totalWon = result.winners.reduce((sum, w) => sum + w.won, 0);
      this.pushMessage(room, {
        senderName: `🎉 Roller #${result.winningNumber}`,
        senderLevel: 0,
        senderColorHex: '#FBBF24',
        text: `Congrats! ${result.winners.length} winners won ${totalWon.toLocaleString()} [COIN]`,
        coinAmount: totalWon,
        isWin: true,
        canGiftBigWin: false,
      });
    }

    const top = result.winners[0];
    const matched = room.players.find((p) => p.id === top.playerId);
    this.pushMessage(room, {
      senderName: top.name,
      senderLevel: matched?.level ?? 5,
      senderColorHex: matched?.colorHex ?? '#FBBF24',
      text: `Won ${top.won.toLocaleString()} [COIN]`,
      coinAmount: top.won,
      isWin: true,
      canGiftBigWin: false,
    });
  }

  public recordRoundHistory(entry: {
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
    this.db.recordGameHistory(entry);
  }

  public sendGift(
    socketId: string,
    params: {
      giftId?: string;
      giftIcon: string;
      giftName: string;
      category?: string;
      unitCost: number;
      quantity: number;
      targetIds: string[];
    },
  ): {
    roomId: string;
    flight: GiftEventPayload;
    cashbackCoins: number;
    cashbackMultiplier: number;
    capturedMoment?: LuxuryMomentRecord;
  } | null {
    const found = this.findMember(socketId);
    if (!found) return null;

    const category = params.category ?? 'Hot';
    const isCoinGift = params.giftId === 'coin_gift' || category === 'Coin';
    const isLucky = category === 'Lucky';
    const isLuxury = category === 'Luxury';

    // Enforce Wealth Lv >= 6 for elite Luxury gifts on the server
    if (params.giftId && ELITE_LUXURY_GIFT_IDS.has(params.giftId)) {
      const dbUser = this.db.getUserById(found.player.id);
      const wealthLevel = dbUser
        ? Math.max(1, Math.floor(Math.sqrt((dbUser.wealthXp ?? 0) / 500)) + 1)
        : 1;
      if (wealthLevel < ELITE_LUXURY_MIN_WEALTH_LEVEL) {
        return null;
      }
    }

    const qty =
      isLuxury || isCoinGift
        ? 1
        : Math.max(1, Math.min(99, Math.floor(params.quantity || 1)));
    const cost = Math.max(1, Math.floor(params.unitCost || 0));
    const recipients = found.room.players.filter(
      (p) =>
        p.isSeated &&
        params.targetIds.includes(p.id) &&
        p.id !== found.player.id,
    );

    const totalCost = cost * qty * recipients.length;
    if (recipients.length === 0 || found.player.coins < totalCost) {
      return null;
    }

    found.player.coins -= totalCost;
    this.db.updateWallet(found.player.id, -totalCost, 0, 'gift_sent');

    const beanRate = isLuxury
      ? LUXURY_BEAN_CONVERSION_RATE
      : isLucky
      ? LUCKY_BEAN_CONVERSION_RATE
      : BEAN_CONVERSION_RATE;
    const beansEach = Number((cost * beanRate * qty).toFixed(2));
    for (const r of recipients) {
      r.beans = Number((r.beans + beansEach).toFixed(2));
      this.db.updateWallet(r.id, 0, beansEach, 'gift_received');
    }

    // Splits: Coin Gift (40%B / 0%Pool / 60%Owner), Hot (40%B / 40%Pool / 20%Owner),
    // Lucky (15%B / 75%Pool / 10%Owner), Luxury (70%B / 0%Pool / 30%Owner).
    // "Miss-Miss-BOOM!" curve: most sends return 0, and every return is ALWAYS >= 1x!
    // Starter cushion (5,000c) prevents cold-pool clipping for <=5x while 10x/50x require real pool.
    let cashbackCoins = 0;
    let maxMult = 0;
    const STARTER_POOL_CUSHION = 5000;
    if (!isLuxury && !isCoinGift) {
      const perSpend = cost * qty;
      const poolRate = isLucky ? LUCKY_POOL_FEED_RATE : HOT_POOL_FEED_RATE;

      for (let i = 0; i < recipients.length; i++) {
        const poolAfterFeed = this.db.adjustLuckyPool(perSpend * poolRate);
        const rolled = this.rollCashbackMultiplier(isLucky);
        let mult = rolled;
        if (mult > 0) {
          // Enforce strict pool safety: 10x/50x require real accumulated pool;
          // <=5x may use the bounded starter cushion; never pay a clipped sub-1x dribble.
          const tiers = [50, 10, 5, 3, 2, 1].filter((t) => t <= mult);
          mult = 0;
          for (const tier of tiers) {
            const needed = Math.floor(perSpend * tier);
            const available =
              tier >= 10 ? poolAfterFeed : poolAfterFeed + STARTER_POOL_CUSHION;
            if (needed > 0 && available >= needed) {
              mult = tier;
              break;
            }
          }
        }
        const hit = mult > 0 ? Math.floor(perSpend * mult) : 0;
        if (hit > 0) {
          this.db.adjustLuckyPool(-hit);
          cashbackCoins += hit;
          if (mult > maxMult) maxMult = mult;
          this.luckyMissStreak.set(found.player.id, 0);
        } else if (isLucky) {
          const streak = this.luckyMissStreak.get(found.player.id) ?? 0;
          this.luckyMissStreak.set(found.player.id, streak + 1);
        }
      }

      if (cashbackCoins > 0) {
        found.player.coins += cashbackCoins;
        this.db.updateWallet(found.player.id, cashbackCoins, 0, 'gift_cashback');
      }
    }

    const sentAtMs = Date.now();
    let capturedMoment: LuxuryMomentRecord | undefined;
    if (isLuxury) {
      for (const r of recipients) {
        const rec = this.db.recordLuxuryMoment({
          userId: r.id,
          senderName: found.player.name,
          receiverName: r.name,
          giftId: params.giftId ?? 'gift',
          giftName: params.giftName,
          giftIcon: params.giftIcon,
          beansEarned: beansEach,
          roomTitle: found.room.title,
          sentAtMs,
        });
        if (!capturedMoment) capturedMoment = rec;
      }
    }

    const targetLabel =
      recipients.length > 1 ? `ALL (${recipients.length})` : recipients[0].name;

    // Keep gift return amounts strictly private (never announce return coins in public room chat!)
    this.pushMessage(found.room, {
      senderName: found.player.name,
      senderLevel: found.player.level,
      senderColorHex: found.player.colorHex,
      text: isCoinGift
        ? `sent ${cost.toLocaleString()} [COIN] gift to ${targetLabel}`
        : isLuxury
        ? `sent ${params.giftName} to ${targetLabel} ${params.giftIcon}`
        : `sent ${qty}× ${params.giftName} to ${targetLabel} ${params.giftIcon}`,
      coinAmount: isCoinGift ? cost : undefined,
      isGift: true,
    });

    return {
      roomId: found.room.id,
      flight: {
        senderName: found.player.name,
        giftId: params.giftId ?? 'gift',
        giftIcon: params.giftIcon,
        giftName: params.giftName,
        category,
        quantity: qty,
        beansEach,
        targetIds: recipients.map((r) => r.id),
        targetLabel,
        roomTitle: found.room.title,
        sentAtMs,
      },
      cashbackCoins,
      cashbackMultiplier: cashbackCoins > 0 ? maxMult : 0,
      capturedMoment,
    };
  }

  /**
   * "Miss-Miss-BOOM!" >= 1x only return curve (zero sub-1x dribbles).
   * Hot EV = 38.50% (< 40% pool feed) | Lucky EV = 74.25% (< 75% pool feed).
   */
  public rollCashbackMultiplier(isLucky: boolean): number {
    const r = randomInt(0, 1_000_000) / 1_000_000;
    if (!isLucky) {
      // Hot: 76.9% miss, 13% 1x, 6.5% 2x, 3.0% 3x, 0.5% 5x, 0.1% 10x -> EV 38.50%
      if (r < 0.769) return 0;
      if (r < 0.899) return 1.0;
      if (r < 0.964) return 2.0;
      if (r < 0.994) return 3.0;
      if (r < 0.999) return 5.0;
      return 10.0;
    }
    // Lucky: 65.8% miss, 16% 1x, 9.5% 2x, 5.0% 3x, 2.95% 5x, 0.7% 10x, 0.05% 50x -> EV 74.25%
    if (r < 0.658) return 0;
    if (r < 0.818) return 1.0;
    if (r < 0.913) return 2.0;
    if (r < 0.963) return 3.0;
    if (r < 0.9925) return 5.0;
    if (r < 0.9995) return 10.0;
    return 50.0;
  }

  public refillCoins(
    socketId: string,
    amount = DEFAULT_STARTING_COINS,
  ): string | null {
    if (process.env.DISABLE_TEST_REFILL === 'true') return null;
    const found = this.findMember(socketId);
    if (!found) return null;
    // Test refill strictly restricted to authorized tester Milo ID 50422455
    const dbUser = this.db.getUserById(found.player.id);
    if (!dbUser || dbUser.miloId !== '50422455') {
      return null;
    }
    const safeAmt = Math.max(100, Math.min(10_000_000, Math.floor(amount)));
    found.player.coins += safeAmt;
    this.db.updateWallet(found.player.id, safeAmt, 0, 'wallet_refill');
    return found.room.id;
  }

  private findMember(socketId: string) {
    const ref = this.socketToMember.get(socketId);
    if (!ref) return null;
    const room = this.rooms.get(ref.roomId);
    const player = room?.players.find((p) => p.id === ref.playerId);
    if (!room || !player) return null;
    return { room, player };
  }

  private pushMessage(
    room: LiveRoom,
    msg: {
      senderName: string;
      senderLevel?: number;
      senderColorHex: string;
      text: string;
      coinAmount?: number;
      isGift?: boolean;
      isWin?: boolean;
      isJoin?: boolean;
      canGiftBigWin?: boolean;
    },
  ): void {
    room.messages.push({
      id: room.msgSeq++,
      senderName: msg.senderName,
      senderLevel: msg.senderLevel,
      senderColorHex: msg.senderColorHex,
      text: msg.text,
      coinAmount: msg.coinAmount,
      isGift: msg.isGift ?? false,
      isWin: msg.isWin ?? false,
      isJoin: msg.isJoin ?? false,
      canGiftBigWin: msg.canGiftBigWin ?? false,
    });
    if (room.messages.length > 50) room.messages.shift();
  }

  private clampCoins(coins?: number): number {
    if (typeof coins !== 'number' || !Number.isFinite(coins)) {
      return DEFAULT_STARTING_COINS;
    }
    // Never trust client-supplied startingCoins above DEFAULT_STARTING_COINS for guests
    return Math.max(0, Math.min(DEFAULT_STARTING_COINS, Math.floor(coins)));
  }
}
