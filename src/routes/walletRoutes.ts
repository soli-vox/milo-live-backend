import { RequestHandler, Router } from 'express';
import { RollerDb } from '../db';
import { AuthenticatedRequest } from '../middleware/authMiddleware';
import { RoomStore } from '../roomStore';
import { buildMePayload } from './mePayload';

export function createWalletRouter(
  db: RollerDb,
  store: RoomStore,
  requireAuth: RequestHandler,
): Router {
  const router = Router();

  router.post('/seller/recharge', (req, res) => {
    const sellerSecret = process.env.MILO_SELLER_KEY ?? 'milo-dev-seller-key';
    const provided = String(req.headers['x-seller-key'] ?? '');
    if (!provided || provided !== sellerSecret) {
      res.status(403).json({ ok: false, error: 'Forbidden: invalid seller key' });
      return;
    }
    const miloId = String(req.body?.miloId ?? '').trim();
    const coins = Number(req.body?.coins ?? 0);
    const note = req.body?.note ? String(req.body.note) : 'seller_recharge';
    if (!miloId || !Number.isFinite(coins) || coins <= 0) {
      res.status(400).json({
        ok: false,
        error: 'Valid miloId and positive coins required',
      });
      return;
    }
    const updated = db.rechargeByMiloId(miloId, coins, note);
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Milo ID not found' });
      return;
    }
    res.json({
      ok: true,
      user: {
        id: updated.id,
        miloId: updated.miloId,
        username: updated.username,
        coins: updated.coins,
      },
    });
  });

  router.post('/me/withdraw', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const outcome = db.requestWithdrawal(
      user.id,
      Number(req.body?.beans ?? 0),
      String(req.body?.payoutMethod ?? ''),
      String(req.body?.payoutAccount ?? ''),
    );
    if (!outcome.ok) {
      res.status(outcome.status).json({
        ok: false,
        error: outcome.error ?? 'Withdrawal failed.',
      });
      return;
    }
    res.json({ ok: true, ...buildMePayload(db, store, outcome.user ?? user) });
  });

  router.post('/me/daily', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const outcome = db.claimDailyReward(user.id);
    res.json({
      ok: true,
      claimed: outcome.claimed,
      ...buildMePayload(db, store, outcome.user ?? user),
    });
  });

  return router;
}
