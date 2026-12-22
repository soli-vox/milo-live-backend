import { timingSafeEqual } from 'node:crypto';
import { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { Server } from 'socket.io';
import { TraderTierId } from '../config/traderEconomy';
import { RollerDb } from '../db';
import { RoomStore } from '../roomStore';
import { ActivityMonitorHub } from '../services/activityMonitor';
import { createHttpRateLimit } from '../services/securityGuard';

const ADMIN_SECRET = process.env.ADMIN_SECRET || 'gyanii-admin-2026';
const adminRateLimit: RequestHandler = createHttpRateLimit(
  90,
  60_000,
  'Admin rate limit exceeded.',
);

function safeSecretEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function requireAdminKey(req: Request, res: Response, next: NextFunction): void {
  adminRateLimit(req, res, () => {
    const headerKey = String(req.headers['x-admin-key'] ?? '').trim();
    if (!headerKey || !safeSecretEquals(headerKey, ADMIN_SECRET)) {
      res.status(401).json({ ok: false, error: 'Invalid Admin Secret Key.' });
      return;
    }
    next();
  });
}

export function createAdminRouter(
  db: RollerDb,
  store: RoomStore,
  monitor: ActivityMonitorHub,
  getIo: () => Server | null,
): Router {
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
    const beansEscrows = db.admin.listBeansEscrowOrders(40);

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
        totalBeansLiabilityNpr: Math.round(economy.totalBeansLiability / 100),
        totalTraderStock: economy.totalTraderStock,
        luckyPoolCoins: Math.round(luckyPool),
        hallOfFamePoolCoins: hallOfFame.poolCoins,
        totalCallCoinsMonth: hallOfFame.totalCallCoins,
        totalDmCoinsMonth: hallOfFame.totalDmCoins,
        verifiedTradersCount: verifiedTraders.length,
        pendingTraderApps: pendingApps.length,
        pendingWholesaleOrders: pendingWholesale.length,
        pendingEscrowOrders: beansEscrows.filter(
          (e) => e.status === 'escrow_locked' || e.status === 'trader_paid',
        ).length,
      },
      rooms,
      pendingApps,
      verifiedTraders,
      pendingWholesale,
      beansEscrows,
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
    monitor.record({
      category: 'ADMIN',
      miloId: result.user.miloId || result.user.id.slice(0, 8),
      playerName: result.user.username,
      broad: 'Admin Console',
      action:
        target === 'trader_stock'
          ? '📦 Trader Stock Credit'
          : '💰 Admin Coin Credit',
      spentCoins: 0,
      hasReturn: true,
      returnCoins: result.amount,
      returnLabel: `+${result.amount.toLocaleString()}c`,
      beansDelta: 0,
    });
    res.json(result);
  });

  router.post('/admin/api/users/deduct', requireAdminKey, (req, res) => {
    const identifier = String(req.body?.identifier ?? '').trim();
    const amount = Number(req.body?.amount ?? 0);
    const note = String(req.body?.note ?? '');
    const result = db.admin.deductByIdentifier({ identifier, amount, note });
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    monitor.record({
      category: 'ADMIN',
      miloId: result.user.miloId || result.user.id.slice(0, 8),
      playerName: result.user.username,
      broad: 'Admin Console',
      action: '🔻 Admin Coin Deduct',
      spentCoins: result.amount,
      hasReturn: false,
      returnCoins: 0,
      returnLabel: `-${result.amount.toLocaleString()}c`,
      beansDelta: 0,
    });
    res.json(result);
  });

  router.get('/admin/api/monitor/events', requireAdminKey, (req, res) => {
    const limit = Number(req.query.limit ?? 150);
    res.json({ ok: true, events: monitor.getRecent(limit) });
  });

  router.post('/admin/api/broadcast', requireAdminKey, (req, res) => {
    const message = String(req.body?.message ?? '').trim().slice(0, 140);
    const colorHex = String(req.body?.colorHex ?? '#FBBF24').trim();
    if (!message) {
      res.status(400).json({ ok: false, error: 'Broadcast message is required.' });
      return;
    }
    const io = getIo();
    io?.emit('room:banner', { text: `📢 ${message}`, colorHex });
    monitor.record({
      category: 'ADMIN',
      miloId: 'ADMIN',
      playerName: 'SYSTEM',
      broad: 'ALL ROOMS',
      action: `📢 ${message}`,
      spentCoins: 0,
      hasReturn: false,
      returnCoins: 0,
      returnLabel: 'BROADCAST',
      beansDelta: 0,
    });
    res.json({ ok: true, sent: message });
  });

  router.post('/admin/api/rooms/:roomId/close', requireAdminKey, (req, res) => {
    const roomId = String(req.params.roomId ?? '');
    const closed = store.forceCloseRoom(roomId);
    if (!closed.ok) {
      res.status(400).json(closed);
      return;
    }
    const io = getIo();
    io?.to(roomId).emit('room:banner', {
      text: '⚠️ This room was closed by Milo Live Admin.',
      colorHex: '#F43F5E',
    });
    io?.emit('rooms:list', store.listRooms());
    monitor.record({
      category: 'ADMIN',
      miloId: 'ADMIN',
      playerName: 'SYSTEM',
      broad: `${closed.title} (${roomId})`,
      action: '🛑 Force-Closed Room',
      spentCoins: 0,
      hasReturn: false,
      returnCoins: 0,
      returnLabel: 'CLOSED',
      beansDelta: 0,
    });
    res.json({ ok: true, roomId });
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

  router.post('/admin/api/users/:userId/ban', requireAdminKey, (req, res) => {
    const userId = String(req.params.userId ?? '');
    const banned = req.body?.banned === true;
    const updated = db.admin.setBanned(userId, banned);
    if (!updated) {
      res.status(404).json({ ok: false, error: 'User not found.' });
      return;
    }
    monitor.record({
      category: 'ADMIN',
      miloId: updated.miloId || updated.id.slice(0, 8),
      playerName: updated.username,
      broad: 'Admin Console',
      action: banned ? '🚫 Account Suspended' : '✅ Account Restored',
      spentCoins: 0,
      hasReturn: false,
      returnCoins: 0,
      returnLabel: banned ? 'BANNED' : 'ACTIVE',
      beansDelta: 0,
    });
    res.json({ ok: true, user: updated });
  });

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
