import { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Sliding-window in-memory rate limiter for HTTP endpoints and Socket.IO events.
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxHits: number,
    private readonly windowMs: number,
  ) {}

  public allow(key: string): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const prev = this.hits.get(key);
    const recent = prev ? prev.filter((t) => t > cutoff) : [];
    if (recent.length >= this.maxHits) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);

    if (this.hits.size > 5000) {
      for (const [k, list] of this.hits.entries()) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) {
          this.hits.delete(k);
        }
      }
    }
    return true;
  }
}

/**
 * Replay-protection guard tracking per-actor request nonces within a TTL window.
 * Prevents a MITM or proxy from replaying captured bet/gift/grab packets.
 */
export class NonceGuard {
  private readonly seen = new Map<string, number>();

  constructor(private readonly ttlMs = 60_000) {}

  /**
   * Returns true if the nonce is fresh (or omitted for legacy clients),
   * and false if the exact nonce was already seen within ttlMs.
   */
  public consume(actorKey: string, nonce?: string): boolean {
    const clean = (nonce ?? '').trim();
    if (!clean) return true;
    const now = Date.now();
    const composite = `${actorKey}:${clean}`;
    const prev = this.seen.get(composite);
    if (prev !== undefined && now - prev < this.ttlMs) {
      return false;
    }
    this.seen.set(composite, now);

    if (this.seen.size > 10_000) {
      for (const [k, ts] of this.seen.entries()) {
        if (now - ts >= this.ttlMs) {
          this.seen.delete(k);
        }
      }
    }
    return true;
  }
}

export function extractClientIp(req: Request): string {
  const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
  return fwd || req.ip || req.socket.remoteAddress || 'unknown';
}

export function createHttpRateLimit(
  maxHits: number,
  windowMs: number,
  message = 'Too many requests. Please slow down.',
): RequestHandler {
  const limiter = new RateLimiter(maxHits, windowMs);
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = extractClientIp(req);
    if (!limiter.allow(ip)) {
      res.status(429).json({ ok: false, error: message });
      return;
    }
    next();
  };
}
