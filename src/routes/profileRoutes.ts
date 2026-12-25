import { RequestHandler, Router } from 'express';
import { RollerDb } from '../db';
import { AuthenticatedRequest } from '../middleware/authMiddleware';
import { RoomStore } from '../roomStore';
import { saveBase64Image } from '../utils/imageUpload';
import { buildMePayload } from './mePayload';

export function createProfileRouter(params: {
  db: RollerDb;
  store: RoomStore;
  requireAuth: RequestHandler;
  avatarsDir: string;
  kycDir: string;
}): Router {
  const { db, store, requireAuth, avatarsDir, kycDir } = params;
  const router = Router();

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ ok: true, ...buildMePayload(db, store, req.authUser!) });
  });

  router.post(
    '/me/welcome-bonus',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      const outcome = db.claimWelcomeBonus(user.id, {
        username: req.body?.username ? String(req.body.username) : undefined,
        gender: req.body?.gender ? String(req.body.gender) : undefined,
        email: req.body?.email ? String(req.body.email) : undefined,
        phone: req.body?.phone ? String(req.body.phone) : undefined,
      });
      if (!outcome.claimed) {
        res.status(outcome.alreadyClaimed ? 409 : 400).json({
          ok: false,
          claimed: false,
          error: outcome.error ?? 'Could not claim welcome bonus.',
        });
        return;
      }
      res.json({
        ok: true,
        claimed: true,
        bonusCoins: outcome.bonusCoins,
        ...buildMePayload(db, store, outcome.user ?? user),
      });
    },
  );

  router.get('/users/by-milo-id/:miloId', (req, res) => {
    const found = db.getUserByMiloId(String(req.params.miloId ?? ''));
    if (!found) {
      res.status(404).json({ ok: false, error: 'Milo ID not found' });
      return;
    }
    res.json({
      ok: true,
      user: {
        id: found.id,
        miloId: found.miloId,
        username: found.username,
        countryFlag: found.countryFlag,
        level: found.level,
      },
    });
  });

  router.patch('/me/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    try {
      const updated = db.updateProfile(user.id, {
        username:
          req.body?.username !== undefined
            ? String(req.body.username)
            : undefined,
        gender:
          req.body?.gender !== undefined ? String(req.body.gender) : undefined,
        bio: req.body?.bio !== undefined ? String(req.body.bio) : undefined,
        birthDate:
          req.body?.birthDate !== undefined
            ? String(req.body.birthDate)
            : undefined,
        city: req.body?.city !== undefined ? String(req.body.city) : undefined,
        interests: Array.isArray(req.body?.interests)
          ? req.body.interests.map((x: unknown) => String(x))
          : undefined,
        language:
          req.body?.language !== undefined
            ? String(req.body.language)
            : undefined,
        countryCode:
          req.body?.countryCode !== undefined
            ? String(req.body.countryCode)
            : undefined,
        dialCode:
          req.body?.dialCode !== undefined
            ? String(req.body.dialCode)
            : undefined,
        countryFlag:
          req.body?.countryFlag !== undefined
            ? String(req.body.countryFlag)
            : undefined,
        avatarUrl:
          req.body?.avatarUrl !== undefined
            ? String(req.body.avatarUrl)
            : undefined,
      });
      res.json({ ok: true, ...buildMePayload(db, store, updated ?? user) });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Profile update failed',
      });
    }
  });

  router.post('/me/avatar', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const saved = saveBase64Image({
      rawBase64: String(req.body?.imageBase64 ?? ''),
      targetDir: avatarsDir,
      urlPrefix: '/uploads/avatars',
      filePrefix: user.id,
      mimeType: String(req.body?.mimeType ?? 'image/jpeg'),
      emptyError: 'Avatar image must be non-empty and under 6 MB.',
    });
    if (!saved.ok) {
      res.status(400).json({ ok: false, error: saved.error });
      return;
    }
    const updated = db.setAvatarUrl(user.id, saved.publicUrl) ?? user;
    res.json({
      ok: true,
      avatarUrl: saved.publicUrl,
      ...buildMePayload(db, store, updated),
    });
  });

  router.post(
    '/me/kyc/face-verify',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const user = req.authUser!;
      if (req.body?.livenessPassed !== true) {
        res
          .status(400)
          .json({ ok: false, error: 'Live blink & turn check required.' });
        return;
      }
      const saved = saveBase64Image({
        rawBase64: String(req.body?.imageBase64 ?? ''),
        targetDir: kycDir,
        urlPrefix: '/uploads/kyc',
        filePrefix: user.id,
        defaultExt: 'jpg',
        emptyError: 'Valid selfie image is required.',
      });
      if (!saved.ok) {
        res.status(400).json({ ok: false, error: saved.error });
        return;
      }
      const updated = db.markFaceVerified(user.id, saved.publicUrl) ?? user;
      res.json({
        ok: true,
        verified: true,
        ...buildMePayload(db, store, updated),
      });
    },
  );

  return router;
}
