import { RequestHandler, Router } from 'express';
import { RollerDb } from '../db';
import { AuthenticatedRequest } from '../middleware/authMiddleware';
import { ShopCategory } from '../repositories/shopRepository';
import { RoomStore } from '../roomStore';
import { ActivityMonitorHub } from '../services/activityMonitor';

export function createShopRouter(
  db: RollerDb,
  store: RoomStore,
  monitor: ActivityMonitorHub,
  requireAuth: RequestHandler,
): Router {
  const router = Router();

  router.get('/shop/catalog', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = db.getUserById(req.authUser!.id);
    if (!user) {
      res.status(404).json({ ok: false, error: 'Account not found.' });
      return;
    }
    res.json({
      ok: true,
      items: db.shop.listCatalog(user),
      coins: user.coins,
      activeFrame: user.frame,
      activeRide: user.activeRide,
      miloId: user.miloId,
    });
  });

  router.post('/shop/buy', requireAuth, (req: AuthenticatedRequest, res) => {
    const itemId = String(req.body?.itemId ?? '').trim();
    if (!itemId) {
      res.status(400).json({ ok: false, error: 'itemId is required.' });
      return;
    }

    const result = db.shop.buyItem(req.authUser!.id, itemId);
    if (!result.ok || !result.user || !result.item) {
      res.status(400).json({ ok: false, error: result.error ?? 'Purchase failed.' });
      return;
    }

    monitor.record({
      category: 'SHOP',
      miloId: result.user.miloId || result.user.id.slice(0, 8),
      playerName: result.user.username,
      broad: 'Milo Shop',
      action: `${result.item.emoji} Bought ${result.item.name}`,
      spentCoins: result.item.priceCoins,
      hasReturn: false,
      returnCoins: 0,
      returnLabel: '100% MARGIN',
      beansDelta: 0,
    });

    res.json({
      ok: true,
      item: result.item,
      user: result.user,
      items: db.shop.listCatalog(result.user),
    });
  });

  router.post('/shop/equip', requireAuth, (req: AuthenticatedRequest, res) => {
    const itemId = String(req.body?.itemId ?? '').trim();
    const category = req.body?.category as ShopCategory | undefined;
    if (!itemId) {
      res.status(400).json({ ok: false, error: 'itemId is required.' });
      return;
    }

    const result = db.shop.equipItem(req.authUser!.id, itemId, category);
    if (!result.ok || !result.user) {
      res.status(400).json({ ok: false, error: result.error ?? 'Equip failed.' });
      return;
    }

    res.json({
      ok: true,
      user: result.user,
      items: db.shop.listCatalog(result.user),
    });
  });

  return router;
}
