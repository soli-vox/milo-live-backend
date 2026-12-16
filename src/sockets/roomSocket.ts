import { Server } from 'socket.io';
import { RollerDb } from '../db';
import { RollerEngineManager } from '../rollerEngine';
import { RoomStore } from '../roomStore';

export function registerRoomSockets(
  io: Server,
  db: RollerDb,
  store: RoomStore,
): void {
  const socketToUserId = new Map<string, string>();
  const rtcChannels = new Map<string, Set<string>>();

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
  });

  io.on('connection', (socket) => {
    const token = socket.handshake.auth?.token;
    const authUser = typeof token === 'string' ? db.verifyToken(token) : null;
    if (authUser) {
      socketToUserId.set(socket.id, authUser.id);
    }

    console.log(
      `[connect] ${socket.id}${authUser ? ` (${authUser.username})` : ''}`,
    );
    socket.emit('rooms:list', store.listRooms());

    socket.on('rooms:list', () => {
      socket.emit('rooms:list', store.listRooms());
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

    socket.on('seat:request', () => {
      const roomId = store.setSeated(socket.id, true);
      if (roomId) broadcastRoomState(roomId);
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

    socket.on('chat:send', (payload) => {
      const roomId = store.sendChat(socket.id, String(payload?.text ?? ''));
      if (roomId) broadcastRoomState(roomId);
    });

    socket.on('gift:send', (payload, ack) => {
      const result = store.sendGift(socket.id, {
        giftId: String(payload?.giftId ?? 'gift'),
        giftIcon: String(payload?.giftIcon ?? '🌹'),
        giftName: String(payload?.giftName ?? 'Rose'),
        category: payload?.category ? String(payload.category) : undefined,
        unitCost: Number(payload?.unitCost ?? 10),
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
      if (
        result.cashbackCoins >=
        result.flight.quantity * Number(payload?.unitCost ?? 10)
      ) {
        io.to(result.roomId).emit('room:banner', {
          text: `🍀 ${result.flight.senderName} got +${result.cashbackCoins} Coins Lucky Return!`,
          colorHex: '#FBBF24',
        });
      }
      broadcastRoomState(result.roomId);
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
      if (roomId) broadcastRoomState(roomId);
    });

    socket.on('roller:sync', () => {
      const member = store.getMembership(socket.id);
      if (!member) return;
      const rollerState = roller.ensureRoom(member.roomId);
      socket.emit('roller:state', rollerState);
    });

    socket.on('roller:bet', (payload, ack) => {
      const ok = roller.placeBet(socket.id, {
        amount: Number(payload?.amount ?? 0),
        basicPick: payload?.basicPick,
        division:
          typeof payload?.division === 'number' ? payload.division : undefined,
        number:
          typeof payload?.number === 'number' ? payload.number : undefined,
      });
      if (typeof ack === 'function') ack({ ok });
    });

    // ── WebRTC Voice & Video Signaling (Party, Live & 1-on-1 Calls) ──
    socket.on('rtc:join', (payload, ack) => {
      const channelId = String(payload?.channelId ?? '').trim();
      if (!channelId) {
        if (typeof ack === 'function') ack({ ok: false, peers: [] });
        return;
      }
      const set = rtcChannels.get(channelId) ?? new Set<string>();
      const existingPeers = Array.from(set).filter((id) => id !== socket.id);
      set.add(socket.id);
      rtcChannels.set(channelId, set);
      for (const peerId of existingPeers) {
        io.to(peerId).emit('rtc:peer-joined', { channelId, peerId: socket.id });
      }
      if (typeof ack === 'function') {
        ack({ ok: true, selfId: socket.id, peers: existingPeers });
      }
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
      io.to(targetId).emit('rtc:offer', {
        fromId: socket.id,
        channelId: String(payload?.channelId ?? ''),
        sdp: payload?.sdp,
        type: payload?.type,
      });
    });

    socket.on('rtc:answer', (payload) => {
      const targetId = String(payload?.targetId ?? '');
      if (!targetId) return;
      io.to(targetId).emit('rtc:answer', {
        fromId: socket.id,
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
