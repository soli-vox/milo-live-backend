import { randomInt } from 'node:crypto';
import { Server } from 'socket.io';
import { computeWealthLevel, resolveServerGift } from '../config/giftCatalog';
import { RollerDb } from '../db';
import { RollerEngineManager } from '../rollerEngine';
import { RoomStore } from '../roomStore';
import { ActivityMonitorHub } from '../services/activityMonitor';
import { NonceGuard, RateLimiter } from '../services/securityGuard';

const ADMIN_SECRET = process.env.ADMIN_SECRET || 'gyanii-admin-2026';

export function registerRoomSockets(
  io: Server,
  db: RollerDb,
  store: RoomStore,
  monitor: ActivityMonitorHub,
): void {
  const socketToUserId = new Map<string, string>();
  const userIdToSocketId = new Map<string, string>();
  const rtcChannels = new Map<string, Set<string>>();
  const betLimiter = new RateLimiter(15, 5_000);
  const giftLimiter = new RateLimiter(12, 5_000);
  const chatLimiter = new RateLimiter(8, 5_000);
  const grabLimiter = new RateLimiter(5, 5_000);
  const reactLimiter = new RateLimiter(10, 5_000);
  const nonceGuard = new NonceGuard(60_000);
  const activeLuckyBags = new Map<
    string,
    {
      bagId: string;
      roomId: string;
      senderName: string;
      totalCoins: number;
      remainingCoins: number;
      totalSlots: number;
      remainingSlots: number;
      grabbers: Set<string>;
      expiresAt: number;
    }
  >();

  const resolveMiloId = (userId?: string, fallback?: string): string => {
    if (userId) {
      const u = db.getUserById(userId);
      if (u?.miloId) return u.miloId;
    }
    return fallback ?? 'GUEST';
  };

  const leaveRtcChannel = (socketId: string, channelId: string): void => {
    const set = rtcChannels.get(channelId);
    if (!set || !set.delete(socketId)) return;
    if (set.size === 0) {
      rtcChannels.delete(channelId);
    } else {
      for (const peerId of set) {
        io.to(peerId).emit('rtc:peer-left', { channelId, peerId: socketId });
      }
    }
  };

  const leaveAllRtcChannels = (socketId: string): void => {
    for (const channelId of Array.from(rtcChannels.keys())) {
      leaveRtcChannel(socketId, channelId);
    }
  };

  const broadcastRoomState = (roomId: string): void => {
    const state = store.getRoomState(roomId);
    if (state) {
      io.to(roomId).emit('room:state', state);
    }
    io.emit('rooms:list', store.listRooms());
  };

  const roller = new RollerEngineManager(store, {
    onStateChange: (roomId, state) => {
      io.to(roomId).emit('roller:state', state);
    },
    onRollStart: (roomId, event) => {
      io.to(roomId).emit('roller:roll', event);
    },
    onRoomUpdate: (roomId) => {
      broadcastRoomState(roomId);
    },
    onBanner: (roomId, text, colorHex) => {
      io.to(roomId).emit('room:banner', { text, colorHex });
    },
    onRoundSettled: (roomId, result, wageredByPlayer, wonByPlayer) => {
      const players = store.getRoomPlayers(roomId);
      const broad = store.getRoomTitle(roomId);
      for (const [playerId, spent] of Object.entries(wageredByPlayer)) {
        if (spent <= 0 || playerId.startsWith('bot_')) continue;
        const won = wonByPlayer[playerId] ?? 0;
        const p = players.find((x) => x.id === playerId);
        monitor.record({
          category: won > 0 ? 'WIN' : 'BET',
          miloId: resolveMiloId(playerId, playerId.slice(0, 8)),
          playerName: p?.name ?? 'PLAYER',
          broad,
          action: `🎲 Roller #${result.winningNumber} (R${result.round})`,
          spentCoins: spent,
          hasReturn: won > 0,
          returnCoins: won,
          returnLabel: won > 0 ? `+${won.toLocaleString()}c` : '0c',
          beansDelta: 0,
        });
      }
    },
  });

  io.on('connection', (socket) => {
    const token = socket.handshake.auth?.token;
    const authUser = typeof token === 'string' ? db.verifyToken(token) : null;
    if (authUser) {
      if (authUser.isBanned) {
        socket.emit('auth:banned', {
          reason: 'This account has been suspended by Milo Live Admin.',
        });
        socket.disconnect(true);
        return;
      }
      // Single active game socket per userId to prevent parallel double-spend races
      const prevSocketId = userIdToSocketId.get(authUser.id);
      if (prevSocketId && prevSocketId !== socket.id) {
        const prevSock = io.sockets.sockets.get(prevSocketId);
        if (prevSock) {
          prevSock.emit('session:replaced', {
            reason: 'Signed in from another device or session.',
          });
          prevSock.disconnect(true);
        }
      }
      userIdToSocketId.set(authUser.id, socket.id);
      socketToUserId.set(socket.id, authUser.id);
    }

    console.log(
      `[connect] ${socket.id}${authUser ? ` (${authUser.username})` : ''}`,
    );
    socket.emit('rooms:list', store.listRooms());

    socket.on('rooms:list', () => {
      socket.emit('rooms:list', store.listRooms());
    });

    socket.on('admin:monitor:join', (payload, ack) => {
      const key = String(payload?.key ?? '').trim();
      if (key !== ADMIN_SECRET) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Unauthorized' });
        return;
      }
      socket.join('admin:monitor');
      if (typeof ack === 'function') {
        ack({ ok: true, recent: monitor.getRecent(150) });
      }
    });

    socket.on('room:create', (payload, ack) => {
      const prev = store.getMembership(socket.id);
      if (prev) socket.leave(prev.roomId);

      const created = store.createRoom({
        socketId: socket.id,
        userId: socketToUserId.get(socket.id),
        title: String(payload?.title ?? 'Roller Party'),
        vibeTag: String(payload?.vibeTag ?? 'Roller Party'),
        hostName: String(payload?.hostName ?? 'HOST'),
        startingCoins: Number(payload?.startingCoins),
        countryFlag: payload?.countryFlag
          ? String(payload.countryFlag)
          : undefined,
        language: payload?.language ? String(payload.language) : undefined,
      });

      socket.join(created.roomId);
      const rollerState = roller.ensureRoom(created.roomId);
      broadcastRoomState(created.roomId);
      socket.emit('roller:state', rollerState);
      monitor.record({
        category: 'ROOM',
        miloId: resolveMiloId(socketToUserId.get(socket.id), created.playerId.slice(0, 8)),
        playerName: created.state.room.hostName,
        broad: `${created.state.room.title} (${created.roomId})`,
        action: `🎙️ Started ${created.state.room.vibeTag}`,
        spentCoins: 0,
        hasReturn: false,
        returnCoins: 0,
        returnLabel: '-',
        beansDelta: 0,
      });
      if (typeof ack === 'function') {
        ack({ ok: true, ...created, rollerState });
      }
    });

    socket.on('room:join', (payload, ack) => {
      const prev = store.getMembership(socket.id);
      if (prev) socket.leave(prev.roomId);

      const joined = store.joinRoom({
        socketId: socket.id,
        userId: socketToUserId.get(socket.id),
        roomId: String(payload?.roomId ?? ''),
        userName: String(payload?.userName ?? 'GUEST'),
        startingCoins: Number(payload?.startingCoins),
        countryFlag: payload?.countryFlag
          ? String(payload.countryFlag)
          : undefined,
      });

      if (!joined) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Room not found' });
        }
        return;
      }

      socket.join(joined.roomId);
      const rollerState = roller.ensureRoom(joined.roomId);
      broadcastRoomState(joined.roomId);
      socket.emit('roller:state', rollerState);
      io.to(joined.roomId).emit('room:banner', {
        text: `⭐ Lv${joined.player.level} ${joined.player.name} joined the room`,
        colorHex: '#8B5CF6',
      });
      const dbJoined = socketToUserId.get(socket.id)
        ? db.getUserById(socketToUserId.get(socket.id)!)
        : null;
      io.to(joined.roomId).emit('room:entrance', {
        playerId: joined.playerId,
        name: joined.player.name,
        level: joined.player.level,
        countryFlag: joined.player.countryFlag,
        isTrader: dbJoined?.traderStatus === 'verified',
        activeRide: dbJoined?.activeRide ?? '',
      });
      monitor.record({
        category: 'ROOM',
        miloId: resolveMiloId(socketToUserId.get(socket.id), joined.playerId.slice(0, 8)),
        playerName: joined.player.name,
        broad: store.getRoomTitle(joined.roomId),
        action: '🚪 Joined Broad',
        spentCoins: 0,
        hasReturn: false,
        returnCoins: 0,
        returnLabel: '-',
        beansDelta: 0,
      });
      if (typeof ack === 'function') {
        ack({ ok: true, ...joined, rollerState });
      }
    });

    socket.on('room:leave', () => {
      const left = store.leaveRoom(socket.id);
      if (!left) return;
      socket.leave(left.roomId);
      if (left.deleted) {
        roller.destroyRoom(left.roomId);
      } else {
        broadcastRoomState(left.roomId);
      }
    });

    socket.on('seat:request', (payload, ack) => {
      const seatIndex =
        typeof payload?.seatIndex === 'number' ? payload.seatIndex : undefined;
      const res = store.requestEmptySeat(socket.id, seatIndex);
      if (res.ok && res.roomId) {
        broadcastRoomState(res.roomId);
        if (!res.directSeated) {
          io.to(res.roomId).emit('room:banner', {
            text: `✋ ${res.playerName} requested an empty seat`,
            colorHex: '#38BDF8',
          });
        }
      }
      if (typeof ack === 'function') ack(res);
    });

    socket.on('seat:invite', (payload, ack) => {
      const targetId = String(payload?.targetId ?? '');
      const seatIndex =
        typeof payload?.seatIndex === 'number' ? payload.seatIndex : undefined;
      const res = store.inviteToSeat(socket.id, targetId, seatIndex);
      if (res.ok && res.targetSocketId) {
        io.to(res.targetSocketId).emit('seat:invited', {
          roomId: res.roomId,
          inviterName: res.inviterName,
          inviterRole: res.inviterRole,
          seatIndex,
        });
      }
      if (typeof ack === 'function') ack({ ok: res.ok, error: res.error });
    });

    socket.on('seat:invite_respond', (payload, ack) => {
      const accept = payload?.accept === true;
      const res = store.respondSeatInvite(socket.id, accept);
      if (res.ok && res.roomId) {
        broadcastRoomState(res.roomId);
        if (res.accepted) {
          io.to(res.roomId).emit('room:banner', {
            text: `🎙️ ${res.playerName} joined a seat!`,
            colorHex: '#10B981',
          });
        }
      }
      if (typeof ack === 'function') ack(res);
    });

    socket.on('seat:request_review', (payload, ack) => {
      const targetId = String(payload?.targetId ?? '');
      const approve = payload?.approve === true;
      const res = store.reviewSeatRequest(socket.id, targetId, approve);
      if (res.ok && res.roomId) {
        broadcastRoomState(res.roomId);
      }
      if (typeof ack === 'function') ack({ ok: res.ok, error: res.error });
    });

    socket.on('room:cohost', (payload, ack) => {
      const targetId = String(payload?.targetId ?? '');
      const assign = payload?.assign === true;
      const res = store.assignCoHost(socket.id, targetId, assign);
      if (res.ok && res.roomId) {
        broadcastRoomState(res.roomId);
        io.to(res.roomId).emit('room:banner', {
          text: assign
            ? `🛡️ ${res.targetName} is now a Co-Host!`
            : `🛡️ ${res.targetName} removed as Co-Host`,
          colorHex: '#8B5CF6',
        });
      }
      if (typeof ack === 'function') ack({ ok: res.ok, error: res.error });
    });

    socket.on('seat:leave', () => {
      const roomId = store.setSeated(socket.id, false);
      if (roomId) broadcastRoomState(roomId);
    });

    socket.on('seat:media', (patch) => {
      const roomId = store.updateMedia(socket.id, {
        camOn: patch?.camOn,
        micOn: patch?.micOn,
        isSpeaking: patch?.isSpeaking,
      });
      if (roomId) broadcastRoomState(roomId);
    });

    socket.on('seat:moderate', (payload, ack) => {
      const targetId = String(payload?.targetId ?? '');
      const rawAction = String(payload?.action ?? 'mute');
      const action =
        rawAction === 'unmute' ||
        rawAction === 'kick' ||
        rawAction === 'remove_seat' ||
        rawAction === 'kick_room' ||
        rawAction === 'ban_room'
          ? rawAction
          : 'mute';
      const res = store.moderateSeat(socket.id, targetId, action);
      if (res.ok && res.roomId) {
        if ((action === 'kick_room' || action === 'ban_room') && res.targetSocketId) {
          io.to(res.targetSocketId).emit('room:kicked', {
            roomId: res.roomId,
            banned: action === 'ban_room',
            reason:
              action === 'ban_room'
                ? 'You have been banned from this room.'
                : 'You were kicked from this party session.',
          });
          io.sockets.sockets.get(res.targetSocketId)?.leave(res.roomId);
        }
        broadcastRoomState(res.roomId);
        const label =
          action === 'ban_room'
            ? `🚫 ${res.targetName} was banned from this room`
            : action === 'kick_room'
              ? `👢 ${res.targetName} was kicked from the party`
              : action === 'kick' || action === 'remove_seat'
                ? `🛡️ ${res.targetName} was removed from seat`
                : action === 'unmute'
                  ? `🎙️ ${res.targetName} was unmuted`
                  : `🔇 ${res.targetName} was muted`;
        io.to(res.roomId).emit('room:banner', {
          text: label,
          colorHex:
            action === 'unmute'
              ? '#10B981'
              : action === 'ban_room'
                ? '#F43F5E'
                : '#F59E0B',
        });
        const actor = store.getMember(socket.id);
        monitor.record({
          category: 'ROOM',
          miloId: resolveMiloId(
            socketToUserId.get(socket.id),
            actor?.player.id.slice(0, 8) ?? 'MOD',
          ),
          playerName: actor?.player.name ?? 'HOST',
          broad: store.getRoomTitle(res.roomId),
          action: label,
          spentCoins: 0,
          hasReturn: false,
          returnCoins: 0,
          returnLabel: action.toUpperCase(),
          beansDelta: 0,
        });
      }
      if (typeof ack === 'function') ack({ ok: res.ok, error: res.error });
    });

    socket.on('luckybag:drop', (payload, ack) => {
      const mem = store.getMember(socket.id);
      if (!mem) {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      const totalCoins = Math.max(200, Math.min(100000, Math.floor(Number(payload?.totalCoins ?? 1000))));
      const slots = Math.max(2, Math.min(20, Math.floor(Number(payload?.slots ?? 5))));
      if (!store.spendCoins(mem.roomId, mem.player.id, totalCoins)) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Insufficient coins' });
        return;
      }
      const bagId = `bag_${Date.now().toString(36)}`;
      const expiresAt = Date.now() + 15000;
      const bag = {
        bagId,
        roomId: mem.roomId,
        senderName: mem.player.name,
        totalCoins,
        remainingCoins: totalCoins,
        totalSlots: slots,
        remainingSlots: slots,
        grabbers: new Set<string>(),
        expiresAt,
      };
      activeLuckyBags.set(bagId, bag);
      setTimeout(() => {
        if (activeLuckyBags.delete(bagId)) {
          io.to(mem.roomId).emit('luckybag:ended', { bagId, reason: 'expired' });
        }
      }, 15500);
      io.to(mem.roomId).emit('luckybag:active', {
        bagId,
        roomId: mem.roomId,
        senderName: mem.player.name,
        totalCoins,
        remainingCoins: totalCoins,
        slots,
        remainingSlots: slots,
        expiresAt,
      });
      io.to(mem.roomId).emit('room:banner', {
        text: `🧧 ${mem.player.name} dropped a ${totalCoins.toLocaleString()} Coins Lucky Bag!`,
        colorHex: '#FBBF24',
      });
      monitor.record({
        category: 'GIFT',
        miloId: resolveMiloId(socketToUserId.get(socket.id), mem.player.id.slice(0, 8)),
        playerName: mem.player.name,
        broad: store.getRoomTitle(mem.roomId),
        action: `🧧 Lucky Bag (${slots} slots)`,
        spentCoins: totalCoins,
        hasReturn: false,
        returnCoins: 0,
        returnLabel: 'ROOM DROP',
        beansDelta: 0,
      });
      broadcastRoomState(mem.roomId);
      if (typeof ack === 'function') ack({ ok: true, bagId });
    });

    socket.on('luckybag:grab', (payload, ack) => {
      const actorKey = socketToUserId.get(socket.id) ?? socket.id;
      if (!grabLimiter.allow(actorKey)) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Too many grab attempts.' });
        }
        return;
      }
      const mem = store.getMember(socket.id);
      const bagId = String(payload?.bagId ?? '').trim();
      const bag = activeLuckyBags.get(bagId);
      if (!mem || !bag || bag.roomId !== mem.roomId) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Lucky Bag has already ended!' });
        }
        return;
      }
      if (Date.now() > bag.expiresAt || bag.remainingSlots <= 0) {
        activeLuckyBags.delete(bagId);
        io.to(mem.roomId).emit('luckybag:ended', { bagId, reason: 'empty' });
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'All Lucky Bag slots were claimed!' });
        }
        return;
      }
      if (bag.grabbers.has(mem.player.id)) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'You already grabbed from this Lucky Bag!' });
        }
        return;
      }

      let wonCoins: number;
      if (bag.remainingSlots === 1) {
        wonCoins = bag.remainingCoins;
      } else {
        const avg = bag.remainingCoins / bag.remainingSlots;
        const minShare = Math.max(10, Math.floor(avg * 0.45));
        const maxShare = Math.max(
          minShare,
          Math.min(
            bag.remainingCoins - (bag.remainingSlots - 1) * 10,
            Math.ceil(avg * 1.55),
          ),
        );
        wonCoins =
          maxShare > minShare ? randomInt(minShare, maxShare + 1) : minShare;
      }

      bag.grabbers.add(mem.player.id);
      bag.remainingCoins = Math.max(0, bag.remainingCoins - wonCoins);
      bag.remainingSlots = Math.max(0, bag.remainingSlots - 1);
      store.creditCoins(mem.roomId, mem.player.id, wonCoins);

      if (bag.remainingSlots <= 0) {
        activeLuckyBags.delete(bagId);
        io.to(mem.roomId).emit('luckybag:ended', { bagId, reason: 'claimed' });
      } else {
        io.to(mem.roomId).emit('luckybag:active', {
          bagId: bag.bagId,
          roomId: bag.roomId,
          senderName: bag.senderName,
          totalCoins: bag.totalCoins,
          remainingCoins: bag.remainingCoins,
          slots: bag.totalSlots,
          remainingSlots: bag.remainingSlots,
          expiresAt: bag.expiresAt,
        });
      }

      io.to(mem.roomId).emit('room:banner', {
        text: `🧧 ${mem.player.name} grabbed +${wonCoins.toLocaleString()} Coins from ${bag.senderName}'s Lucky Bag!`,
        colorHex: '#FBBF24',
      });
      monitor.record({
        category: 'WIN',
        miloId: resolveMiloId(socketToUserId.get(socket.id), mem.player.id.slice(0, 8)),
        playerName: mem.player.name,
        broad: store.getRoomTitle(mem.roomId),
        action: `🧧 Grabbed Lucky Bag (${bag.senderName})`,
        spentCoins: 0,
        hasReturn: true,
        returnCoins: wonCoins,
        returnLabel: `+${wonCoins.toLocaleString()}c`,
        beansDelta: 0,
      });
      broadcastRoomState(mem.roomId);
      if (typeof ack === 'function') {
        ack({ ok: true, wonCoins, remainingSlots: bag.remainingSlots });
      }
    });

    socket.on('seat:react', (payload, ack) => {
      const actorKey = socketToUserId.get(socket.id) ?? socket.id;
      if (!reactLimiter.allow(actorKey)) {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      const mem = store.getMember(socket.id);
      const emoji = String(payload?.emoji ?? '').trim();
      const allowed = new Set(['😂', '🔥', '👏', '❤️', '🎉']);
      if (!mem || !allowed.has(emoji)) {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      io.to(mem.roomId).emit('seat:reaction', {
        playerId: mem.player.id,
        playerName: mem.player.name,
        emoji,
        ts: Date.now(),
      });
      if (typeof ack === 'function') ack({ ok: true });
    });

    socket.on('chat:send', (payload) => {
      const actorKey = socketToUserId.get(socket.id) ?? socket.id;
      if (!chatLimiter.allow(actorKey)) return;
      const roomId = store.sendChat(socket.id, String(payload?.text ?? ''));
      if (roomId) broadcastRoomState(roomId);
    });

    socket.on('gift:send', (payload, ack) => {
      const actorKey = socketToUserId.get(socket.id) ?? socket.id;
      if (!giftLimiter.allow(actorKey)) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Slow down gifting.' });
        }
        return;
      }
      const giftNonce =
        typeof payload?.giftNonce === 'string' ? payload.giftNonce : undefined;
      if (!nonceGuard.consume(`gift:${actorKey}`, giftNonce)) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Duplicate gift request blocked.' });
        }
        return;
      }

      // Authoritative Server Gift Catalog lookup (never trust client unitCost or category!)
      const rawGiftId = String(payload?.giftId ?? '').trim();
      const requestedCost = Number(payload?.unitCost ?? 0);
      const serverGift = resolveServerGift(rawGiftId, requestedCost);
      if (!serverGift) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Invalid gift item.' });
        }
        return;
      }
      if (
        rawGiftId !== 'coin_gift' &&
        Number.isFinite(requestedCost) &&
        requestedCost > 0 &&
        requestedCost !== serverGift.cost
      ) {
        monitor.record({
          category: 'ADMIN',
          miloId: resolveMiloId(socketToUserId.get(socket.id), socket.id.slice(0, 8)),
          playerName: store.getMember(socket.id)?.player.name ?? 'UNKNOWN',
          broad: 'Security Guard',
          action: `🚨 Blocked tampered gift price (${rawGiftId}: client=${requestedCost}, server=${serverGift.cost})`,
          spentCoins: 0,
          hasReturn: false,
          returnCoins: 0,
          returnLabel: 'MITM BLOCKED',
          beansDelta: 0,
        });
      }

      // Enforce server-side Wealth Level gate for elite Luxury gifts
      if (serverGift.minWealthLevel > 1) {
        const uid = socketToUserId.get(socket.id);
        const dbSender = uid ? db.getUserById(uid) : null;
        const wLv = dbSender ? computeWealthLevel(dbSender.wealthXp) : 1;
        if (wLv < serverGift.minWealthLevel) {
          if (typeof ack === 'function') {
            ack({
              ok: false,
              error: `Requires Wealth Lv.${serverGift.minWealthLevel}+ to send ${serverGift.name}.`,
            });
          }
          return;
        }
      }

      const result = store.sendGift(socket.id, {
        giftId: serverGift.id,
        giftIcon: serverGift.icon,
        giftName: serverGift.name,
        category: serverGift.category,
        unitCost: serverGift.cost,
        quantity: Number(payload?.quantity ?? 1),
        targetIds: Array.isArray(payload?.targetIds) ? payload.targetIds : [],
      });

      if (!result) {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }

      io.to(result.roomId).emit('gift:flight', result.flight);
      if (result.flight.category === 'Luxury') {
        io.emit('global:luxury_banner', {
          ...result.flight,
          roomId: result.roomId,
        });
      }
      // Return coins remain private to the gifter's ack popup & Admin Monitor (never broadcast to room!)
      broadcastRoomState(result.roomId);
      const totalSpent =
        serverGift.cost *
        result.flight.quantity *
        Math.max(1, result.flight.targetIds.length);
      const totalBeans = Math.round(
        result.flight.beansEach * Math.max(1, result.flight.targetIds.length),
      );
      monitor.record({
        category: 'GIFT',
        miloId: resolveMiloId(socketToUserId.get(socket.id), result.flight.senderName),
        playerName: result.flight.senderName,
        broad: store.getRoomTitle(result.roomId),
        action: `${result.flight.giftIcon} ${result.flight.giftName} x${result.flight.quantity}`,
        spentCoins: totalSpent,
        hasReturn: result.cashbackCoins > 0,
        returnCoins: result.cashbackCoins,
        returnLabel:
          result.cashbackCoins > 0
            ? `+${result.cashbackCoins.toLocaleString()}c (${result.cashbackMultiplier}x)`
            : `0c (${totalBeans.toLocaleString()}b)`,
        beansDelta: totalBeans,
      });
      if (typeof ack === 'function') {
        ack({
          ok: true,
          flight: result.flight,
          cashbackCoins: result.cashbackCoins,
          cashbackMultiplier: result.cashbackMultiplier,
          capturedMoment: result.capturedMoment,
        });
      }
    });

    socket.on('wallet:refill', (payload) => {
      const roomId = store.refillCoins(socket.id, Number(payload?.amount));
      if (roomId) {
        broadcastRoomState(roomId);
      } else {
        monitor.record({
          category: 'ADMIN',
          miloId: resolveMiloId(socketToUserId.get(socket.id), socket.id.slice(0, 8)),
          playerName: store.getMember(socket.id)?.player.name ?? 'UNKNOWN',
          broad: 'Security Guard',
          action: '🚨 Blocked unauthorized wallet:refill attempt',
          spentCoins: 0,
          hasReturn: false,
          returnCoins: 0,
          returnLabel: 'BLOCKED',
          beansDelta: 0,
        });
      }
    });

    socket.on('roller:sync', () => {
      const member = store.getMembership(socket.id);
      if (!member) return;
      const rollerState = roller.ensureRoom(member.roomId);
      socket.emit('roller:state', rollerState);
    });

    socket.on('roller:bet', (payload, ack) => {
      const actorKey = socketToUserId.get(socket.id) ?? socket.id;
      if (!betLimiter.allow(actorKey)) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Too many bets. Slow down.' });
        }
        return;
      }
      const betNonce =
        typeof payload?.betNonce === 'string' ? payload.betNonce : undefined;
      if (!nonceGuard.consume(`bet:${actorKey}`, betNonce)) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Duplicate bet replay blocked.' });
        }
        return;
      }
      const amount = Number(payload?.amount ?? 0);
      const ok = roller.placeBet(socket.id, {
        amount,
        round: typeof payload?.round === 'number' ? payload.round : undefined,
        basicPick: payload?.basicPick,
        division:
          typeof payload?.division === 'number' ? payload.division : undefined,
        number:
          typeof payload?.number === 'number' ? payload.number : undefined,
      });
      if (ok) {
        const mem = store.getMember(socket.id);
        if (mem) {
          const pickText = payload?.basicPick
            ? String(payload.basicPick).toUpperCase()
            : typeof payload?.division === 'number'
              ? `Div ${payload.division + 1}`
              : `#${payload?.number ?? 0}`;
          monitor.record({
            category: 'BET',
            miloId: resolveMiloId(socketToUserId.get(socket.id), mem.player.id.slice(0, 8)),
            playerName: mem.player.name,
            broad: store.getRoomTitle(mem.roomId),
            action: `🎯 Roller Bet ${pickText}`,
            spentCoins: amount,
            hasReturn: false,
            returnCoins: 0,
            returnLabel: 'PENDING',
            beansDelta: 0,
          });
        }
      }
      if (typeof ack === 'function') ack({ ok });
    });

    // ── WebRTC Voice & Video Signaling (Party, Live & 1-on-1 Calls) ──
    socket.on('rtc:join', (payload, ack) => {
      const channelId = String(payload?.channelId ?? '').trim();
      const playerId = String(payload?.playerId ?? '').trim();
      if (!channelId) {
        if (typeof ack === 'function') ack({ ok: false, peers: [] });
        return;
      }
      const set = rtcChannels.get(channelId) ?? new Set<string>();
      const existingPeers = Array.from(set).filter((id) => id !== socket.id);
      set.add(socket.id);
      rtcChannels.set(channelId, set);
      for (const peerId of existingPeers) {
        io.to(peerId).emit('rtc:peer-joined', {
          channelId,
          peerId: socket.id,
          playerId,
        });
      }
      if (typeof ack === 'function') {
        ack({ ok: true, selfId: socket.id, peers: existingPeers });
      }
    });

    // Real-time modulated voice frames (Cartoon, Deep Bass, Robot, KTV, Radio)
    socket.on('voice:frame', (payload) => {
      const mem = store.getMember(socket.id);
      const pcmB64 = typeof payload?.pcmB64 === 'string' ? payload.pcmB64 : '';
      if (!mem || !pcmB64 || pcmB64.length > 16_000) return;
      socket.to(mem.roomId).volatile.emit('voice:audio', {
        playerId: mem.player.id,
        pcmB64,
      });
    });

    socket.on('rtc:leave', (payload) => {
      const channelId = String(payload?.channelId ?? '').trim();
      if (channelId) {
        leaveRtcChannel(socket.id, channelId);
      } else {
        leaveAllRtcChannels(socket.id);
      }
    });

    socket.on('rtc:offer', (payload) => {
      const targetId = String(payload?.targetId ?? '');
      if (!targetId) return;
      const mem = store.getMember(socket.id);
      io.to(targetId).emit('rtc:offer', {
        fromId: socket.id,
        playerId: mem?.player.id ?? '',
        channelId: String(payload?.channelId ?? ''),
        sdp: payload?.sdp,
        type: payload?.type,
      });
    });

    socket.on('rtc:answer', (payload) => {
      const targetId = String(payload?.targetId ?? '');
      if (!targetId) return;
      const mem = store.getMember(socket.id);
      io.to(targetId).emit('rtc:answer', {
        fromId: socket.id,
        playerId: mem?.player.id ?? '',
        channelId: String(payload?.channelId ?? ''),
        sdp: payload?.sdp,
        type: payload?.type,
      });
    });

    socket.on('rtc:ice', (payload) => {
      const targetId = String(payload?.targetId ?? '');
      if (!targetId) return;
      io.to(targetId).emit('rtc:ice', {
        fromId: socket.id,
        channelId: String(payload?.channelId ?? ''),
        candidate: payload?.candidate,
        sdpMid: payload?.sdpMid,
        sdpMLineIndex: payload?.sdpMLineIndex,
      });
    });

    socket.on('disconnect', (reason) => {
      leaveAllRtcChannels(socket.id);
      const uid = socketToUserId.get(socket.id);
      if (uid && userIdToSocketId.get(uid) === socket.id) {
        userIdToSocketId.delete(uid);
      }
      socketToUserId.delete(socket.id);
      const left = store.leaveRoom(socket.id);
      if (left) {
        if (left.deleted) {
          roller.destroyRoom(left.roomId);
        } else {
          broadcastRoomState(left.roomId);
        }
      }
      console.log(`[disconnect] ${socket.id} (${reason})`);
    });
  });
}
