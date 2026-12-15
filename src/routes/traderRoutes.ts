import { Request, RequestHandler, Router } from 'express';
import {
  getOwnerBinanceSettlementDetails,
  TRADER_ECONOMY,
  TRADER_TIERS,
  TraderTierId,
} from '../config/traderEconomy';
import { RollerDb } from '../db';
import {
  AuthenticatedRequest,
  extractBearerToken,
} from '../middleware/authMiddleware';
import { RoomStore } from '../roomStore';
import { buildMePayload } from './mePayload';

function isValidAdmin(req: Request): boolean {
  const expected = process.env.MILO_ADMIN_KEY?.trim() || 'milo-dev-admin-key';
  const provided = String(req.headers['x-admin-key'] ?? '').trim();
  return provided.length > 0 && provided === expected;
}

export function createTraderRouter(params: {
  db: RollerDb;
  store: RoomStore;
  requireAuth: RequestHandler;
}): Router {
  const { db, store, requireAuth } = params;
  const router = Router();

  router.get('/trader/config', (req, res) => {
    const token = extractBearerToken(req);
    const caller = token ? db.verifyToken(token) : null;
    const isVerifiedTrader =
      caller !== null && caller.isTrader && caller.traderStatus === 'verified';

    res.json({
      ok: true,
      economy: TRADER_ECONOMY,
      tiers: Object.values(TRADER_TIERS),
      binanceSettlement: isVerifiedTrader
        ? getOwnerBinanceSettlementDetails()
        : null,
    });
  });

  router.get('/traders', (req, res) => {
    const countryCode = req.query.countryCode
      ? String(req.query.countryCode)
      : undefined;
    res.json({
      ok: true,
      traders: db.traders.listVerifiedTraders(countryCode),
    });
  });

  router.post('/trader/apply', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const outcome = db.traders.applyForTrader(user.id);
    if (!outcome.ok) {
      res.status(outcome.status).json({ ok: false, error: outcome.error });
      return;
    }
    res.json({
      ok: true,
      ...buildMePayload(db, store, outcome.user ?? user),
    });
  });

  router.get('/trader/me', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    res.json({
      ok: true,
      stockOrders: db.traders.listStockOrders(user.id, 30),
      transfers: db.traders.listTransfersForUser(user.id, 30),
      todayTransferredCoins: db.traders.getTodayTransferredCoins(user.id),
    });
  });

  router.post(
    '/trader/stock-orders',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const outcome = db.traders.createStockOrder({
        traderId: user.id,
        requestedCoins: Number(req.body?.requestedCoins ?? 0),
        txId: String(req.body?.txId ?? ''),
      });
      if (!outcome.ok) {
        res.status(outcome.status).json({ ok: false, error: outcome.error });
        return;
      }
      res.json({
        ok: true,
        order: outcome.order,
        stockOrders: db.traders.listStockOrders(user.id, 30),
      });
    },
  );

  router.post(
    '/trader/transfer',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const outcome = db.traders.transferBulkToPlayer({
        traderId: user.id,
        buyerMiloId: String(req.body?.buyerMiloId ?? ''),
        units: Number(req.body?.units ?? 0),
      });
      if (!outcome.ok) {
        res.status(outcome.status).json({ ok: false, error: outcome.error });
        return;
      }
      const refreshed = outcome.trader ?? user;
      res.json({
        ok: true,
        transfer: outcome.transfer,
        todayTransferredCoins: db.traders.getTodayTransferredCoins(user.id),
        transfers: db.traders.listTransfersForUser(user.id, 30),
        ...buildMePayload(db, store, refreshed),
      });
    },
  );

  // ---- Owner Admin Routes (protected by X-Admin-Key) ----
  router.get('/admin/trader-overview', (req, res) => {
    if (!isValidAdmin(req)) {
      res.status(403).json({ ok: false, error: 'Invalid admin key.' });
      return;
    }
    res.json({
      ok: true,
      pendingTraders: db.traders.listPendingTraders(),
      verifiedTraders: db.traders.listVerifiedTraders(),
      stockOrders: db.traders.listStockOrders(undefined, 40),
    });
  });

  router.post('/admin/traders/:userId/verify', (req, res) => {
    if (!isValidAdmin(req)) {
      res.status(403).json({ ok: false, error: 'Invalid admin key.' });
      return;
    }
    const rawStatus = String(req.body?.status ?? 'verified');
    const status =
      rawStatus === 'rejected' ||
      rawStatus === 'suspended' ||
      rawStatus === 'none'
        ? rawStatus
        : 'verified';
    const rawTier = String(req.body?.tier ?? 'bronze');
    const tier: TraderTierId =
      rawTier === 'silver' || rawTier === 'gold' ? rawTier : 'bronze';

    const updated = db.traders.adminSetTraderStatus({
      userId: String(req.params.userId ?? ''),
      status,
      tier,
    });
    if (!updated) {
      res.status(404).json({ ok: false, error: 'User not found.' });
      return;
    }
    res.json({ ok: true, user: updated });
  });

  router.post('/admin/stock-orders/:orderId/review', (req, res) => {
    if (!isValidAdmin(req)) {
      res.status(403).json({ ok: false, error: 'Invalid admin key.' });
      return;
    }
    const approve = req.body?.approve !== false;
    const outcome = db.traders.adminReviewStockOrder(
      String(req.params.orderId ?? ''),
      approve,
    );
    if (!outcome.ok) {
      res.status(404).json({ ok: false, error: 'Stock order not found.' });
      return;
    }
    res.json({
      ok: true,
      alreadyReviewed: Boolean(outcome.alreadyReviewed),
      order: outcome.order,
      trader: outcome.trader,
    });
  });

  return router;
}
