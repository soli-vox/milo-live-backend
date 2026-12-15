import { RequestHandler, Router } from 'express';
import { RollerDb } from '../db';
import { AuthenticatedRequest } from '../middleware/authMiddleware';
import {
  ALLOWED_VIDEO_RATES,
  ALLOWED_VOICE_RATES,
} from '../repositories/callRepository';
import { DmCallRealtimeHub } from '../sockets/dmCallSocket';

export function createCallRouter(
  db: RollerDb,
  requireAuth: RequestHandler,
  hub: DmCallRealtimeHub,
): Router {
  const router = Router();

  router.get('/calls/creators', requireAuth, (req, res) => {
    const me = (req as AuthenticatedRequest).authUser!;
    res.json({
      ok: true,
      creators: db.calls.listAvailableCreators(me.id, hub.getOnlineUserIds()),
      voiceRates: ALLOWED_VOICE_RATES,
      videoRates: ALLOWED_VIDEO_RATES,
    });
  });

  router.post('/calls/settings', requireAuth, (req, res) => {
    const me = (req as AuthenticatedRequest).authUser!;
    const result = db.calls.updateCallSettings(me.id, {
      callEnabled:
        typeof req.body?.callEnabled === 'boolean'
          ? req.body.callEnabled
          : undefined,
      voiceRate:
        req.body?.voiceRate !== undefined
          ? Number(req.body.voiceRate)
          : undefined,
      videoRate:
        req.body?.videoRate !== undefined
          ? Number(req.body.videoRate)
          : undefined,
    });
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  router.post('/calls/start', requireAuth, (req, res) => {
    const me = (req as AuthenticatedRequest).authUser!;
    const receiverId = String(req.body?.receiverId ?? '').trim();
    const callType = req.body?.callType === 'voice' ? 'voice' : 'video';

    const created = db.calls.createCallSession(me.id, receiverId, callType);
    if (!created.ok) {
      res.status(400).json(created);
      return;
    }

    const callerPeer = db.dm.getPeerSummary(me.id, hub.getOnlineUserIds());
    const receiverPeer = db.dm.getPeerSummary(receiverId, hub.getOnlineUserIds());

    // Notify receiver in real time
    hub.emitToUser(receiverId, 'call:incoming', {
      session: created.session,
      caller: callerPeer,
    });

    // Seeded verified bot creators auto-accept after 1.5s so testers can experience live paid calls!
    if (receiverId.startsWith('host_r')) {
      setTimeout(() => {
        const current = db.calls.getCallSession(created.session.id);
        if (!current || current.status !== 'ringing') return;
        const billed = db.calls.billMinute(current.id, true);
        if (!billed.ok) {
          const ended = db.calls.endCallSession(current.id, 'missed');
          hub.emitToUser(me.id, 'call:ended', {
            callId: current.id,
            reason: 'insufficient_coins',
            session: ended,
          });
          return;
        }
        hub.startCallBilling(billed.session);
        hub.emitToUser(me.id, 'call:accepted', {
          session: billed.session,
          callerCoins: billed.callerCoins,
          receiverBeans: billed.receiverBeans,
          lowBalance: billed.lowBalance,
        });
      }, 1500);
    }

    res.json({
      ok: true,
      session: created.session,
      receiver: receiverPeer,
    });
  });

  router.post('/calls/:id/accept', requireAuth, (req, res) => {
    const me = (req as AuthenticatedRequest).authUser!;
    const callId = String(req.params.id ?? '').trim();
    const session = db.calls.getCallSession(callId);
    if (!session || session.receiverId !== me.id) {
      res.status(404).json({ ok: false, error: 'Incoming call not found.' });
      return;
    }
    if (session.status !== 'ringing') {
      res.status(400).json({ ok: false, error: 'Call is no longer ringing.' });
      return;
    }

    const billed = db.calls.billMinute(callId, true);
    if (!billed.ok) {
      const ended = db.calls.endCallSession(callId, 'missed');
      hub.emitToUser(session.callerId, 'call:ended', {
        callId,
        reason: 'insufficient_coins',
        session: ended,
      });
      res.status(400).json(billed);
      return;
    }

    hub.startCallBilling(billed.session);
    const payload = {
      session: billed.session,
      callerCoins: billed.callerCoins,
      receiverBeans: billed.receiverBeans,
      lowBalance: billed.lowBalance,
    };
    hub.emitToUser(session.callerId, 'call:accepted', payload);
    res.json({ ok: true, ...payload });
  });

  router.post('/calls/:id/decline', requireAuth, (req, res) => {
    const me = (req as AuthenticatedRequest).authUser!;
    const callId = String(req.params.id ?? '').trim();
    const session = db.calls.getCallSession(callId);
    if (!session || (session.receiverId !== me.id && session.callerId !== me.id)) {
      res.status(404).json({ ok: false, error: 'Call not found.' });
      return;
    }
    hub.clearCallTimers(callId);
    const ended = db.calls.endCallSession(
      callId,
      session.receiverId === me.id ? 'declined' : 'missed',
    );
    const payload = { callId, reason: 'declined', session: ended };
    hub.emitToUser(session.callerId, 'call:ended', payload);
    hub.emitToUser(session.receiverId, 'call:ended', payload);
    res.json({ ok: true, session: ended });
  });

  router.post('/calls/:id/end', requireAuth, (req, res) => {
    const me = (req as AuthenticatedRequest).authUser!;
    const callId = String(req.params.id ?? '').trim();
    const session = db.calls.getCallSession(callId);
    if (!session || (session.receiverId !== me.id && session.callerId !== me.id)) {
      res.status(404).json({ ok: false, error: 'Call not found.' });
      return;
    }
    hub.clearCallTimers(callId);
    const ended = db.calls.endCallSession(callId, 'ended');
    const payload = { callId, reason: 'ended', session: ended };
    hub.emitToUser(session.callerId, 'call:ended', payload);
    hub.emitToUser(session.receiverId, 'call:ended', payload);
    res.json({ ok: true, session: ended });
  });

  router.get('/hall-of-fame', requireAuth, (_req, res) => {
    res.json({
      ok: true,
      hallOfFame: db.calls.getMonthlyHallOfFame(),
    });
  });

  return router;
}
