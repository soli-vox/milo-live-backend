import { RequestHandler, Router } from 'express';
import { RollerDb } from '../db';
import { AuthenticatedRequest } from '../middleware/authMiddleware';
import { RoomStore } from '../roomStore';
import { buildMePayload } from './mePayload';

export function createSocialRouter(
  db: RollerDb,
  store: RoomStore,
  requireAuth: RequestHandler,
): Router {
  const router = Router();

  router.get('/roller/history', (_req, res) => {
    res.json({ ok: true, allHistory: db.getAllGameHistory(50) });
  });

  router.get('/me/history', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    res.json({
      ok: true,
      gameHistory: db.getGameHistory(user.id, 30),
      allGameHistory: db.getAllGameHistory(50),
    });
  });

  router.post(
    '/me/friends/toggle',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const targetUserId = String(req.body?.targetUserId ?? '');
      const result = db.toggleFriend(user.id, targetUserId);
      res.json({
        ok: true,
        isFriend: result.isFriend,
        ...buildMePayload(db, store, db.getUserById(user.id) ?? user),
      });
    },
  );

  router.get('/me/moments', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ ok: true, moments: db.getUserMoments(req.authUser!.id, 20) });
  });

  router.post(
    '/me/moments/:id/post',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const momentId = Number(req.params.id);
      const isPosted = db.toggleMomentPosted(user.id, momentId);
      if (isPosted === null) {
        res.status(404).json({ ok: false, error: 'Moment not found' });
        return;
      }
      res.json({
        ok: true,
        isPosted,
        moments: db.getUserMoments(user.id, 20),
      });
    },
  );

  return router;
}
