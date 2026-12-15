import { RequestHandler, Router } from 'express';
import { RollerDb } from '../db';
import { AuthenticatedRequest } from '../middleware/authMiddleware';
import { PaymentGatewayRegistry } from '../repositories/paymentGateway';
import { INTERNATIONAL_COIN_PACKS } from '../repositories/paymentRepository';
import { RoomStore } from '../roomStore';
import { buildMePayload } from './mePayload';

export function createPaymentRouter(params: {
  db: RollerDb;
  store: RoomStore;
  requireAuth: RequestHandler;
  registry: PaymentGatewayRegistry;
}): Router {
  const { db, store, requireAuth, registry } = params;
  const router = Router();

  router.get('/payments/config', (_req, res) => {
    res.json({
      ok: true,
      providers: registry.list(),
      packs: INTERNATIONAL_COIN_PACKS,
    });
  });

  router.post(
    '/payments/checkout',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const providerId = String(req.body?.providerId ?? '').trim();
      const packId = String(req.body?.packId ?? '').trim();
      const currency =
        String(req.body?.currency ?? 'USD')
          .trim()
          .toUpperCase() || 'USD';

      const gateway = registry.get(providerId);
      if (!gateway) {
        res.status(400).json({
          ok: false,
          error: `Unsupported payment provider: ${providerId}`,
        });
        return;
      }

      const pack = db.payments.getPack(packId);
      if (!pack) {
        res.status(400).json({ ok: false, error: `Unknown coin pack: ${packId}` });
        return;
      }

      const order = db.payments.createOrder({
        userId: user.id,
        miloId: user.miloId,
        providerId: gateway.id,
        pack,
        currency,
      });

      try {
        const session = await gateway.createCheckoutSession({
          orderId: order.id,
          userId: user.id,
          miloId: user.miloId,
          pack,
          currency,
        });
        res.json({ ok: true, order, session });
      } catch (err) {
        res.status(502).json({
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'Could not initialize payment session.',
        });
      }
    },
  );

  router.post(
    '/payments/confirm',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const orderId = String(req.body?.orderId ?? '').trim();
      const providerRef =
        String(req.body?.providerRef ?? '').trim() || `sandbox_${Date.now()}`;

      const order = db.payments.getOrder(orderId);
      if (!order || order.userId !== user.id) {
        res.status(404).json({ ok: false, error: 'Payment order not found.' });
        return;
      }

      const gateway = registry.get(order.providerId);
      if (!gateway) {
        res.status(400).json({ ok: false, error: 'Unknown payment provider.' });
        return;
      }
      if (!gateway.sandboxMode) {
        res.status(403).json({
          ok: false,
          error: 'Live payments must be confirmed via verified provider webhook.',
        });
        return;
      }

      const outcome = db.payments.completeOrder(order.id, providerRef);
      const refreshed = outcome.user ?? db.getUserById(user.id) ?? user;
      res.json({
        ok: true,
        credited: outcome.completed,
        alreadyCompleted: outcome.alreadyCompleted,
        order: outcome.order,
        ...buildMePayload(db, store, refreshed),
      });
    },
  );

  router.post('/payments/webhook/:providerId', async (req, res) => {
    const gateway = registry.get(String(req.params.providerId ?? ''));
    if (!gateway) {
      res.status(404).json({ ok: false, error: 'Unknown payment provider' });
      return;
    }
    const rawBody = Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    const sig = String(
      req.headers['stripe-signature'] ??
        req.headers['paypal-transmission-sig'] ??
        req.headers['x-webhook-signature'] ??
        '',
    );
    const verified = await gateway.verifyWebhook(rawBody, sig);
    if (!verified.verified || !verified.orderId) {
      res.status(400).json({ ok: false, error: 'Invalid webhook signature' });
      return;
    }
    const outcome = db.payments.completeOrder(
      verified.orderId,
      verified.providerRef ?? `wh_${Date.now()}`,
    );
    res.json({
      ok: true,
      completed: outcome.completed,
      alreadyCompleted: outcome.alreadyCompleted,
    });
  });

  router.get('/me/orders', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({
      ok: true,
      orders: db.payments.listUserOrders(req.authUser!.id, 25),
    });
  });

  return router;
}
