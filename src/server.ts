import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { Server } from 'socket.io';
import { RollerDb } from './db';
import { createRequireAuth } from './middleware/authMiddleware';
import { createDefaultPaymentRegistry } from './repositories/gateways';
import { RoomStore } from './roomStore';
import { createAdminRouter } from './routes/adminRoutes';
import { ActivityMonitorHub } from './services/activityMonitor';
import { createAuthRouter } from './routes/authRoutes';
import { createBeansExchangeRouter } from './routes/beansExchangeRoutes';
import { createCallRouter } from './routes/callRoutes';
import { createDmRouter } from './routes/dmRoutes';
import { createPaymentRouter } from './routes/paymentRoutes';
import { createProfileRouter } from './routes/profileRoutes';
import { createShopRouter } from './routes/shopRoutes';
import { createSocialRouter } from './routes/socialRoutes';
import { createTraderRouter } from './routes/traderRoutes';
import { createWalletRouter } from './routes/walletRoutes';
import { DmCallRealtimeHub } from './sockets/dmCallSocket';
import { registerRoomSockets } from './sockets/roomSocket';

interface GiftAssetManifestEntry {
  type: 'video_sbs' | 'video_screen' | 'lottie';
  url: string;
  updatedAt: number;
}

function buildGiftsManifest(
  giftsDir: string,
): Record<string, GiftAssetManifestEntry> {
  const assets: Record<string, GiftAssetManifestEntry> = {};
  if (!fs.existsSync(giftsDir)) return assets;

  const rank: Record<GiftAssetManifestEntry['type'], number> = {
    video_sbs: 3,
    video_screen: 2,
    lottie: 1,
  };

  for (const file of fs.readdirSync(giftsDir)) {
    let giftId = '';
    let type: GiftAssetManifestEntry['type'] | null = null;
    if (file.endsWith('.sbs.mp4')) {
      giftId = file.slice(0, -'.sbs.mp4'.length);
      type = 'video_sbs';
    } else if (file.endsWith('.mp4')) {
      giftId = file.slice(0, -'.mp4'.length);
      type = 'video_screen';
    } else if (file.endsWith('.json')) {
      giftId = file.slice(0, -'.json'.length);
      type = 'lottie';
    }
    if (!giftId || !type) continue;

    const existing = assets[giftId];
    if (existing && rank[existing.type] >= rank[type]) continue;

    const stat = fs.statSync(path.join(giftsDir, file));
    assets[giftId] = {
      type,
      url: `/gifts/${encodeURIComponent(file)}`,
      updatedAt: Math.floor(stat.mtimeMs),
    };
  }
  return assets;
}

const PORT = Number(process.env.PORT ?? 4000);
const db = new RollerDb();
const store = new RoomStore(db);
const monitor = new ActivityMonitorHub();
let ioInstance: Server | null = null;
const requireAuth = createRequireAuth(db);
const paymentRegistry = createDefaultPaymentRegistry();

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use(cors());
app.use(express.json({ limit: '8mb' }));

const giftsDir = path.resolve(__dirname, '..', 'public', 'gifts');
const uploadsDir = path.resolve(__dirname, '..', 'public', 'uploads');
const adminDir = path.resolve(__dirname, '..', 'public', 'admin');
const avatarsDir = path.join(uploadsDir, 'avatars');
const kycDir = path.join(uploadsDir, 'kyc');
fs.mkdirSync(giftsDir, { recursive: true });
fs.mkdirSync(avatarsDir, { recursive: true });
fs.mkdirSync(kycDir, { recursive: true });

app.use('/gifts', express.static(giftsDir, { maxAge: '1d' }));
app.use('/uploads', express.static(uploadsDir, { maxAge: '7d' }));
app.use('/admin', express.static(adminDir));
app.use(createAdminRouter(db, store, monitor, () => ioInstance));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'roller-server',
    uptimeSec: Math.round(process.uptime()),
  });
});

app.get('/gifts/manifest', (_req, res) => {
  res.json({ ok: true, assets: buildGiftsManifest(giftsDir) });
});

app.get('/rooms', (_req, res) => {
  res.json({ rooms: store.listRooms() });
});

app.use(createAuthRouter(db, store));
app.use(
  createProfileRouter({ db, store, requireAuth, avatarsDir, kycDir }),
);
app.use(createWalletRouter(db, store, requireAuth));
app.use(
  createPaymentRouter({ db, store, requireAuth, registry: paymentRegistry }),
);
app.use(createTraderRouter({ db, store, requireAuth }));
app.use(createBeansExchangeRouter({ db, store, requireAuth }));
app.use(createShopRouter(db, store, monitor, requireAuth));
app.use(createSocialRouter(db, store, requireAuth));

const httpServer = http.createServer(app);
httpServer.keepAliveTimeout = 65_000;
httpServer.headersTimeout = 66_000;
const io = new Server(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
});
ioInstance = io;
monitor.attachIo(io);

const dmCallHub = new DmCallRealtimeHub(io, db);
app.use(createDmRouter(db, requireAuth, dmCallHub));
app.use(createCallRouter(db, requireAuth, dmCallHub));

app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    const msg =
      err instanceof SyntaxError
        ? 'Invalid JSON request payload.'
        : 'Internal server error.';
    const status = err instanceof SyntaxError ? 400 : 500;
    if (status >= 500) {
      console.error('[express-error]', err);
    }
    res.status(status).json({ ok: false, error: msg });
  },
);

registerRoomSockets(io, db, store, monitor);

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Roller server listening on http://0.0.0.0:${PORT}`);
});
