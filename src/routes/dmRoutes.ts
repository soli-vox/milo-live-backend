import { RequestHandler, Router } from 'express';
import { RollerDb } from '../db';
import { AuthenticatedRequest } from '../middleware/authMiddleware';
import { DmCallRealtimeHub } from '../sockets/dmCallSocket';

export function createDmRouter(
  db: RollerDb,
  requireAuth: RequestHandler,
  hub: DmCallRealtimeHub,
): Router {
  const router = Router();

  router.get('/dm/inbox', requireAuth, (req, res) => {
    const me = (req as AuthenticatedRequest).authUser!;
    const onlineIds = hub.getOnlineUserIds();
    const conversations = db.dm.getInbox(me.id, onlineIds);
    const availableCreators = db.calls.listAvailableCreators(me.id, onlineIds);
    res.json({
      ok: true,
      unreadTotal: db.dm.getTotalUnreadCount(me.id),
      conversations,
      availableCreators,
    });
  });

  router.get('/dm/thread/:peerId', requireAuth, (req, res) => {
    const me = (req as AuthenticatedRequest).authUser!;
    const peerId = String(req.params.peerId ?? '').trim();
    const thread = db.dm.getThread(me.id, peerId, 80, hub.getOnlineUserIds());
    if (!thread.peer) {
      res.status(404).json({ ok: false, error: 'User not found.' });
      return;
    }
    res.json({
      ok: true,
      peer: thread.peer,
      messages: thread.messages,
      freeMessagesRemaining: thread.freeMessagesRemaining,
      paidMessageCost: thread.paidMessageCost,
    });
  });

  router.post('/dm/send', requireAuth, (req, res) => {
    const me = (req as AuthenticatedRequest).authUser!;
    const receiverId = String(req.body?.receiverId ?? '').trim();
    const body = String(req.body?.body ?? '');
    const result = db.dm.sendTextMessage(me.id, receiverId, body);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }

    hub.emitToUser(receiverId, 'dm:received', {
      message: result.message,
      sender: db.dm.getPeerSummary(me.id, hub.getOnlineUserIds()),
      unreadTotal: db.dm.getTotalUnreadCount(receiverId),
    });

    res.json({
      ok: true,
      message: result.message,
      freeMessagesRemaining: result.freeMessagesRemaining,
      senderCoins: result.senderCoins,
    });
  });

  router.post('/dm/gift', requireAuth, (req, res) => {
    const me = (req as AuthenticatedRequest).authUser!;
    const receiverId = String(req.body?.receiverId ?? '').trim();
    const result = db.dm.sendDmGift(me.id, receiverId, {
      giftId: String(req.body?.giftId ?? 'rose'),
      giftName: String(req.body?.giftName ?? 'Rose'),
      giftIcon: String(req.body?.giftIcon ?? '🌹'),
      category: String(req.body?.category ?? 'Hot'),
      unitCost: Number(req.body?.unitCost ?? 10),
      quantity: Number(req.body?.quantity ?? 1),
    });
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }

    hub.emitToUser(receiverId, 'dm:received', {
      message: result.message,
      sender: db.dm.getPeerSummary(me.id, hub.getOnlineUserIds()),
      unreadTotal: db.dm.getTotalUnreadCount(receiverId),
    });

    res.json(result);
  });

  return router;
}
