import { NextFunction, Request, Response, Router } from 'express';
import { TraderTierId } from '../config/traderEconomy';
import { RollerDb } from '../db';
import { RoomStore } from '../roomStore';

const ADMIN_SECRET = process.env.ADMIN_SECRET || 'gyanii-admin-2026';

function requireAdminKey(req: Request, res: Response, next: NextFunction): void {
  const headerKey = String(req.headers['x-admin-key'] ?? '').trim();
  const queryKey = String(req.query.key ?? '').trim();
  if (headerKey !== ADMIN_SECRET && queryKey !== ADMIN_SECRET) {
    res.status(401).json({ ok: false, error: 'Invalid Admin Secret Key.' });
    return;
  }
  next();
}

export function createAdminRouter(db: RollerDb, store: RoomStore): Router {
  const router = Router();

  router.get('/admin/api/overview', requireAdminKey, (_req, res) => {
    const rooms = store.listRooms();
    const hallOfFame = db.calls.getMonthlyHallOfFame();
    const luckyPool = db.getLuckyPool();
    const economy = db.admin.getEconomyStats();
    const pendingApps = db.traders.listPendingTraders();
    const verifiedTraders = db.traders.listVerifiedTraders();
    const allOrders = db.traders.listStockOrders(undefined, 40);
    const pendingWholesale = allOrders.filter((o) => o.status === 'pending');
    const recentLedger = db.admin.listRecentAdminLedger(25);

    res.json({
      ok: true,
      service: 'milo-live-backend',
      uptimeSec: Math.round(process.uptime()),
      kpis: {
        activeRooms: rooms.length,
        onlinePlayers: rooms.reduce((s, r) => s + r.onlineCount, 0),
        totalUsers: economy.totalUsers,
        verifiedUsers: economy.verifiedUsers,
        totalCoinsInCirculation: economy.totalCoinsInCirculation,
        totalBeansLiability: economy.totalBeansLiability,
        totalTraderStock: economy.totalTraderStock,
        luckyPoolCoins: Math.round(luckyPool),
        hallOfFamePoolCoins: hallOfFame.poolCoins,
        totalCallCoinsMonth: hallOfFame.totalCallCoins,
        totalDmCoinsMonth: hallOfFame.totalDmCoins,
        verifiedTradersCount: verifiedTraders.length,
        pendingTraderApps: pendingApps.length,
        pendingWholesaleOrders: pendingWholesale.length,
      },
      rooms,
      pendingApps,
      verifiedTraders,
      pendingWholesale,
      hallOfFame,
      recentLedger,
    });
  });

  router.get('/admin/api/users', requireAdminKey, (req, res) => {
    const q = String(req.query.q ?? '');
    const users = db.admin.listUsers(q, 80);
    res.json({ ok: true, users });
  });

  router.get('/admin/api/users/lookup', requireAdminKey, (req, res) => {
    const id = String(req.query.q ?? '').trim();
    const user = db.admin.findUser(id);
    if (!user) {
      res.status(404).json({ ok: false, error: `User "${id}" not found.` });
      return;
    }
    res.json({
      ok: true,
      user,
      ledger: db.getLedger(user.id, 12),
    });
  });

  router.post('/admin/api/users/credit', requireAdminKey, (req, res) => {
    const identifier = String(req.body?.identifier ?? '').trim();
    const amount = Number(req.body?.amount ?? 0);
    const target =
      req.body?.target === 'trader_stock' ? 'trader_stock' : 'coins';
    const note = String(req.body?.note ?? '');

    const result = db.admin.creditByIdentifier({
      identifier,
      amount,
      target,
      note,
    });
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  router.post(
    '/admin/api/users/:userId/verify-kyc',
    requireAdminKey,
    (req, res) => {
      const userId = String(req.params.userId ?? '');
      const verified = req.body?.verified !== false;
      const updated = db.admin.setFaceVerified(userId, verified);
      if (!updated) {
        res.status(404).json({ ok: false, error: 'User not found.' });
        return;
      }
      res.json({ ok: true, user: updated });
    },
  );

  router.post(
    '/admin/api/traders/:userId/review',
    requireAdminKey,
    (req, res) => {
      const userId = String(req.params.userId ?? '');
      const approve = req.body?.approve === true;
      const tier: TraderTierId =
        req.body?.tier === 'silver' || req.body?.tier === 'gold'
          ? req.body.tier
          : 'bronze';
      const updated = db.traders.adminSetTraderStatus({
        userId,
        status: approve ? 'verified' : 'rejected',
        tier,
      });
      if (!updated) {
        res.status(404).json({ ok: false, error: 'User not found.' });
        return;
      }
      res.json({ ok: true, user: updated });
    },
  );

  router.post(
    '/admin/api/wholesale/:id/approve',
    requireAdminKey,
    (req, res) => {
      const orderId = String(req.params.id ?? '');
      const result = db.traders.adminReviewStockOrder(orderId, true);
      if (!result.ok) {
        res.status(404).json({ ok: false, error: 'Order not found.' });
        return;
      }
      res.json({ ok: true, order: result.order });
    },
  );

  return router;
}
