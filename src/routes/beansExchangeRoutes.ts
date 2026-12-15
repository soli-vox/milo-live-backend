import { Request, RequestHandler, Router } from 'express';
import {
  calculateLocalPayout,
  LOCAL_PAYOUT_RATES,
  TRADER_ECONOMY,
} from '../config/traderEconomy';
import { RollerDb } from '../db';
import { AuthenticatedRequest } from '../middleware/authMiddleware';
import { RoomStore } from '../roomStore';
import { buildMePayload } from './mePayload';

function isValidAdmin(req: Request): boolean {
  const expected = process.env.MILO_ADMIN_KEY?.trim() || 'milo-dev-admin-key';
  const provided = String(req.headers['x-admin-key'] ?? '').trim();
  return provided.length > 0 && provided === expected;
}

export function createBeansExchangeRouter(params: {
  db: RollerDb;
  store: RoomStore;
  requireAuth: RequestHandler;
}): Router {
  const { db, store, requireAuth } = params;
  const router = Router();

  router.get(
    '/beans-exchange/me',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const payoutRate = calculateLocalPayout(100_000, user.countryCode);
      res.json({
        ok: true,
        minBeansCashout: TRADER_ECONOMY.minBeansCashout,
        beansToCoinsRate: TRADER_ECONOMY.beansToCoinsRate,
        localRatePer100k: payoutRate,
        localRates: LOCAL_PAYOUT_RATES,
        traders: db.traders.listVerifiedTraders(user.countryCode),
        orders: db.beansExchange.listOrdersForUser(user.id, 30),
      });
    },
  );

  router.post(
    '/beans-exchange/cashout',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const outcome = db.beansExchange.createEscrowCashout({
        receiverId: user.id,
        traderId: String(req.body?.traderId ?? ''),
        beans: Number(req.body?.beans ?? 0),
        payoutDetails: String(req.body?.payoutDetails ?? ''),
      });
      if (!outcome.ok) {
        res.status(outcome.status).json({ ok: false, error: outcome.error });
        return;
      }
      res.json({
        ok: true,
        order: outcome.order,
        orders: db.beansExchange.listOrdersForUser(user.id, 30),
        ...buildMePayload(db, store, outcome.receiver ?? user),
      });
    },
  );

  router.post(
    '/beans-exchange/swap',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const outcome = db.beansExchange.swapBeansToCoinsViaTrader({
        receiverId: user.id,
        traderId: String(req.body?.traderId ?? ''),
        beans: Number(req.body?.beans ?? 0),
      });
      if (!outcome.ok) {
        res.status(outcome.status).json({ ok: false, error: outcome.error });
        return;
      }
      res.json({
        ok: true,
        order: outcome.order,
        orders: db.beansExchange.listOrdersForUser(user.id, 30),
        ...buildMePayload(db, store, outcome.receiver ?? user),
      });
    },
  );

  router.post(
    '/beans-exchange/:orderId/mark-paid',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const outcome = db.beansExchange.traderMarkPaid({
        traderId: user.id,
        orderId: String(req.params.orderId ?? ''),
        paymentRef: String(req.body?.paymentRef ?? ''),
      });
      if (!outcome.ok) {
        res.status(outcome.status).json({ ok: false, error: outcome.error });
        return;
      }
      res.json({
        ok: true,
        order: outcome.order,
        orders: db.beansExchange.listOrdersForUser(user.id, 30),
      });
    },
  );

  router.post(
    '/beans-exchange/:orderId/confirm',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const outcome = db.beansExchange.receiverConfirmCashReceived({
        receiverId: user.id,
        orderId: String(req.params.orderId ?? ''),
      });
      if (!outcome.ok) {
        res.status(outcome.status).json({ ok: false, error: outcome.error });
        return;
      }
      res.json({
        ok: true,
        order: outcome.order,
        orders: db.beansExchange.listOrdersForUser(user.id, 30),
        ...buildMePayload(db, store, outcome.receiver ?? user),
      });
    },
  );

  router.post(
    '/beans-exchange/:orderId/cancel',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const outcome = db.beansExchange.receiverCancelOrDispute({
        receiverId: user.id,
        orderId: String(req.params.orderId ?? ''),
      });
      if (!outcome.ok) {
        res.status(outcome.status).json({ ok: false, error: outcome.error });
        return;
      }
      res.json({
        ok: true,
        order: outcome.order,
        orders: db.beansExchange.listOrdersForUser(user.id, 30),
        ...buildMePayload(db, store, outcome.receiver ?? user),
      });
    },
  );

  router.post(
    '/trader/recycle-beans',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const outcome = db.beansExchange.traderRecycleBeansToStock({
        traderId: user.id,
        beans: Number(req.body?.beans ?? 0),
      });
      if (!outcome.ok) {
        res.status(outcome.status).json({ ok: false, error: outcome.error });
        return;
      }
      res.json({
        ok: true,
        baseCoins: outcome.baseCoins,
        commissionCoins: outcome.commissionCoins,
        totalStockCoins: outcome.totalStockCoins,
        ...buildMePayload(db, store, outcome.trader ?? user),
      });
    },
  );

  router.post('/admin/escrow/:orderId/resolve', (req, res) => {
    if (!isValidAdmin(req)) {
      res.status(403).json({ ok: false, error: 'Invalid admin key.' });
      return;
    }
    const releaseToTrader = req.body?.releaseToTrader === true;
    const outcome = db.beansExchange.adminResolveDispute({
      orderId: String(req.params.orderId ?? ''),
      releaseToTrader,
    });
    if (!outcome.ok) {
      res.status(404).json({ ok: false, error: 'Escrow order not resolvable.' });
      return;
    }
    res.json({ ok: true, order: outcome.order });
  });

  return router;
}
