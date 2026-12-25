import { Router } from 'express';
import { RollerDb } from '../db';
import { RoomStore } from '../roomStore';
import { createHttpRateLimit } from '../services/securityGuard';
import { buildMePayload } from './mePayload';

const GEO_COUNTRIES: Record<string, { flag: string; dialCode: string }> = {
  NP: { flag: '🇳🇵', dialCode: '+977' },
  IN: { flag: '🇮🇳', dialCode: '+91' },
  GB: { flag: '🇬🇧', dialCode: '+44' },
  US: { flag: '🇺🇸', dialCode: '+1' },
  AE: { flag: '🇦🇪', dialCode: '+971' },
  AU: { flag: '🇦🇺', dialCode: '+61' },
  CA: { flag: '🇨🇦', dialCode: '+1' },
  KR: { flag: '🇰🇷', dialCode: '+82' },
  DE: { flag: '🇩🇪', dialCode: '+49' },
  PH: { flag: '🇵🇭', dialCode: '+63' },
  SA: { flag: '🇸🇦', dialCode: '+966' },
  QA: { flag: '🇶🇦', dialCode: '+974' },
  SG: { flag: '🇸🇬', dialCode: '+65' },
  MY: { flag: '🇲🇾', dialCode: '+60' },
  JP: { flag: '🇯🇵', dialCode: '+81' },
};

export function createAuthRouter(db: RollerDb, store: RoomStore): Router {
  const router = Router();

  router.get('/geo', (req, res) => {
    const cfCountry = String(
      req.headers['cf-ipcountry'] ?? req.headers['x-country-code'] ?? '',
    )
      .trim()
      .toUpperCase();
    let code = GEO_COUNTRIES[cfCountry] ? cfCountry : '';
    if (!code) {
      const acceptLang = String(req.headers['accept-language'] ?? '');
      const match = acceptLang.match(/[a-z]{2}-([A-Z]{2})/);
      if (match && GEO_COUNTRIES[match[1]]) {
        code = match[1];
      }
    }
    if (!code) code = 'NP';
    const entry = GEO_COUNTRIES[code] ?? GEO_COUNTRIES.GB;
    res.json({
      ok: true,
      countryCode: code,
      countryFlag: entry.flag,
      dialCode: entry.dialCode,
    });
  });

  const authRateLimit = createHttpRateLimit(
    15,
    60_000,
    'Too many auth attempts. Please wait a minute.',
  );

  router.post('/auth/register', authRateLimit, (req, res) => {
    try {
      const result = db.register({
        username: String(req.body?.username ?? ''),
        email: req.body?.email ? String(req.body.email) : undefined,
        phone: req.body?.phone ? String(req.body.phone) : undefined,
        password: String(req.body?.password ?? ''),
        gender: req.body?.gender ? String(req.body.gender) : undefined,
        countryCode: req.body?.countryCode
          ? String(req.body.countryCode)
          : undefined,
        dialCode: req.body?.dialCode ? String(req.body.dialCode) : undefined,
        countryFlag: req.body?.countryFlag
          ? String(req.body.countryFlag)
          : undefined,
        language: req.body?.language ? String(req.body.language) : undefined,
      });
      res.json({ ok: true, ...result, ...buildMePayload(db, store, result.user) });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Registration failed',
      });
    }
  });

  router.post('/auth/login', authRateLimit, (req, res) => {
    try {
      const result = db.login({
        identifier: String(req.body?.identifier ?? ''),
        password: String(req.body?.password ?? ''),
      });
      if (result.user.isBanned) {
        res.status(403).json({
          ok: false,
          error: 'This account has been suspended by Milo Live Admin.',
        });
        return;
      }
      res.json({ ok: true, ...result, ...buildMePayload(db, store, result.user) });
    } catch (err) {
      res.status(401).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Login failed',
      });
    }
  });

  router.post('/auth/guest', authRateLimit, (req, res) => {
    const result = db.createGuest({
      username: req.body?.username ? String(req.body.username) : undefined,
      countryFlag: req.body?.countryFlag
        ? String(req.body.countryFlag)
        : undefined,
      language: req.body?.language ? String(req.body.language) : undefined,
    });
    res.json({ ok: true, ...result, ...buildMePayload(db, store, result.user) });
  });

  router.post('/auth/google', authRateLimit, async (req, res) => {
    try {
      const idToken = String(req.body?.idToken ?? '').trim();
      const accessToken = String(req.body?.accessToken ?? '').trim();
      if (!idToken && !accessToken) {
        res.status(400).json({
          ok: false,
          error: 'Missing Google authentication token.',
        });
        return;
      }

      let email = '';
      let displayName = '';
      let avatarUrl = '';

      if (idToken) {
        const verifyRes = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
        );
        if (!verifyRes.ok) {
          res.status(401).json({
            ok: false,
            error: 'Google sign-in token is invalid or expired. Please try again.',
          });
          return;
        }
        const info = (await verifyRes.json()) as {
          email?: string;
          email_verified?: string | boolean;
          name?: string;
          picture?: string;
          aud?: string;
        };
        const expectedClientId = process.env.GOOGLE_CLIENT_ID?.trim();
        if (expectedClientId && info.aud && info.aud !== expectedClientId) {
          res.status(401).json({
            ok: false,
            error: 'Google token audience mismatch.',
          });
          return;
        }
        if (
          info.email_verified !== true &&
          info.email_verified !== 'true'
        ) {
          res.status(401).json({
            ok: false,
            error: 'Please use a verified Google email address.',
          });
          return;
        }
        email = String(info.email ?? '');
        displayName = String(info.name ?? '');
        avatarUrl = String(info.picture ?? '');
      } else {
        const userInfoRes = await fetch(
          'https://www.googleapis.com/oauth2/v3/userinfo',
          {
            headers: { Authorization: `Bearer ${accessToken}` },
          },
        );
        if (!userInfoRes.ok) {
          res.status(401).json({
            ok: false,
            error: 'Google access token could not be verified. Please try again.',
          });
          return;
        }
        const info = (await userInfoRes.json()) as {
          email?: string;
          email_verified?: boolean;
          name?: string;
          picture?: string;
        };
        if (info.email_verified === false) {
          res.status(401).json({
            ok: false,
            error: 'Please use a verified Google email address.',
          });
          return;
        }
        email = String(info.email ?? '');
        displayName = String(info.name ?? '');
        avatarUrl = String(info.picture ?? '');
      }

      const result = db.loginOrRegisterWithGoogle({
        email,
        displayName:
          displayName ||
          (req.body?.displayName ? String(req.body.displayName) : undefined),
        avatarUrl:
          avatarUrl ||
          (req.body?.avatarUrl ? String(req.body.avatarUrl) : undefined),
        countryCode: req.body?.countryCode
          ? String(req.body.countryCode)
          : undefined,
        dialCode: req.body?.dialCode ? String(req.body.dialCode) : undefined,
        countryFlag: req.body?.countryFlag
          ? String(req.body.countryFlag)
          : undefined,
        language: req.body?.language ? String(req.body.language) : undefined,
      });

      if (result.user.isBanned) {
        res.status(403).json({
          ok: false,
          error: 'This account has been suspended by Milo Live Admin.',
        });
        return;
      }

      res.json({
        ok: true,
        ...result,
        ...buildMePayload(db, store, result.user),
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Google sign-in failed',
      });
    }
  });

  return router;
}
