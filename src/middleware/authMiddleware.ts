import { NextFunction, Request, RequestHandler, Response } from 'express';
import { UserRecord } from '../repositories/schema';

export interface TokenVerifier {
  verifyToken(token: string): UserRecord | null;
}

export interface AuthenticatedRequest extends Request {
  authUser?: UserRecord;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

export function createRequireAuth(verifier: TokenVerifier): RequestHandler {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    const user = token ? verifier.verifyToken(token) : null;
    if (!user) {
      res.status(401).json({ ok: false, error: 'Unauthorized' });
      return;
    }
    req.authUser = user;
    next();
  };
}
