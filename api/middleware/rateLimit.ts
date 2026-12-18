import { createHash } from 'crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  getRateLimitStore,
  type LoginFailureRecord,
  type RateLimitRecord,
  type RateLimitStore,
} from './rateLimitStore';

interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
  message?: string;
  maxBlockMs?: number;
  identity?: (req: VercelRequest) => string | null;
  namespace?: string;
}

/**
 * Prefer platform-set client IP headers. Vercel injects `x-real-ip` with the
 * true client address; the first `x-forwarded-for` hop is attacker-controlled
 * when the edge does not overwrite it, so it is only a last resort.
 */
export function clientIp(req: VercelRequest): string {
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  if (Array.isArray(realIp) && realIp[0]) return realIp[0].trim();

  const vercelForwarded = req.headers['x-vercel-forwarded-for'];
  if (typeof vercelForwarded === 'string' && vercelForwarded.trim()) {
    return vercelForwarded.split(',')[0].trim();
  }

  const forwarded = req.headers['x-forwarded-for'];
  if (Array.isArray(forwarded) && forwarded[0]) {
    return forwarded[forwarded.length - 1].trim() || forwarded[0].trim();
  }
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const hops = forwarded.split(',').map(part => part.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }

  return req.socket?.remoteAddress || 'unknown';
}

function routeName(req: VercelRequest): string {
  return (req.url || 'unknown').split('?')[0];
}

function anonymize(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function loginKeys(req: VercelRequest, email: string): string[] {
  return [
    `login:ip:${clientIp(req)}`,
    `login:account:${email.trim().toLowerCase()}`,
  ];
}

export async function enforceLoginLockout(
  req: VercelRequest,
  res: VercelResponse,
  email: string,
): Promise<boolean> {
  const now = Date.now();
  const store = getRateLimitStore();
  const records = await Promise.all(
    loginKeys(req, email).map(async key => store.getLoginFailure(key)),
  );
  const blocked = records.find(record => record && record.blockedUntil > now);
  if (!blocked) return false;

  const retryAfter = Math.max(1, Math.ceil((blocked.blockedUntil - now) / 1000));
  res.setHeader('Retry-After', retryAfter.toString());
  res.status(429).json({
    error: 'Too many failed login attempts. Please try again later.',
    retryAfter,
  });
  return true;
}

export async function recordLoginFailure(req: VercelRequest, email: string): Promise<void> {
  const store = getRateLimitStore();
  const keys = loginKeys(req, email);
  for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt += 1) {
    const now = Date.now();
    const changes = await Promise.all(keys.map(async key => {
      const previous = await store.getLoginFailure(key);
      const fresh = !previous || now - previous.lastFailure > HOUR_MS;
      const count = fresh ? 1 : previous.count + 1;
      const blockMs = count < 10 ? 0 : Math.min(15 * 60_000 * 2 ** Math.floor((count - 10) / 5), DAY_MS);
      const next = {
        count,
        blockedUntil: Math.max(fresh ? 0 : previous.blockedUntil, blockMs ? now + blockMs : 0),
        lastFailure: now,
      };
      return { key, previous, next, ttlMs: DAY_MS };
    }));
    if (!await store.commitChanges('lf', changes)) continue;
    for (const { key, next } of changes) {
      if (next.blockedUntil > now) {
        console.warn(JSON.stringify({
          event: 'login_lockout',
          scope: key.includes(':account:') ? 'account' : 'ip',
          identifierHash: anonymize(key),
          failures: next.count,
        }));
      }
    }
    return;
  }
  throw new Error('Concurrent login failure updates did not settle');
}

export async function clearLoginFailures(req: VercelRequest, email: string): Promise<void> {
  const store = getRateLimitStore();
  await Promise.all(loginKeys(req, email).map(key => store.deleteLoginFailure(key)));
}

function keysForRequest(req: VercelRequest, config: RateLimitConfig) {
  const route = config.namespace ?? routeName(req);
  const keys = [{ scope: 'ip', value: `${route}:ip:${clientIp(req)}` }];
  const identity = config.identity?.(req)?.trim().toLowerCase();
  if (identity) keys.push({ scope: 'account', value: `${route}:account:${identity}` });
  return keys;
}

function emptyRecord(now: number, windowMs: number): RateLimitRecord {
  return { count: 0, resetTime: now + windowMs, blockedUntil: 0, violations: 0, lastSeen: now };
}

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_UPDATE_ATTEMPTS = 8;

function updateRecord(previous: RateLimitRecord | null, now: number, windowMs: number): RateLimitRecord {
  const record = previous ? { ...previous, lastSeen: now } : emptyRecord(now, windowMs);
  if (now >= record.resetTime && now >= record.blockedUntil) {
    record.count = 0;
    record.resetTime = now + windowMs;
    record.violations = Math.max(0, record.violations - 1);
  }
  record.count += 1;
  return record;
}

export function rateLimit(config: RateLimitConfig) {
  return async (
    req: VercelRequest,
    res: VercelResponse,
    next: () => unknown | Promise<unknown>,
  ) => {
    try {
      if (!await admitRequest(config, req, res)) return;
    } catch (error) {
      console.error(JSON.stringify({
        event: 'rate_limit_store_error',
        message: error instanceof Error ? error.message : 'unknown',
      }));
      return res.status(503).json({ error: 'Rate limiting temporarily unavailable' });
    }
    return await next();
  };
}

function sendBlocked(config: RateLimitConfig, res: VercelResponse, expiresAt: number, now: number): false {
  const retryAfter = Math.max(1, Math.ceil((expiresAt - now) / 1000));
  res.setHeader('Retry-After', retryAfter.toString());
  res.status(429).json({ error: config.message || 'Too many requests, please try again later', retryAfter });
  return false;
}

async function admitRequest(config: RateLimitConfig, req: VercelRequest, res: VercelResponse): Promise<boolean> {
  const store = getRateLimitStore();
  const requestKeys = keysForRequest(req, config);
  for (let attempt = 0; attempt < MAX_UPDATE_ATTEMPTS; attempt += 1) {
    const now = Date.now();
    const records = await Promise.all(requestKeys.map(async ({ scope, value: key }) => ({
      scope, key, previous: await store.getRecord(key),
    })));
    const blockedUntil = Math.max(...records.map(({ previous }) => previous?.blockedUntil ?? 0));
    if (blockedUntil > now) return sendBlocked(config, res, blockedUntil, now);

    const changes = records.map(record => ({
      ...record,
      next: updateRecord(record.previous, now, config.windowMs),
      ttlMs: config.windowMs * 4,
    }));
    const exceeded = changes.find(({ next }) => next.count > config.maxRequests);
    if (exceeded) {
      exceeded.next.violations += 1;
      const blockMs = Math.min(config.windowMs * 2 ** (exceeded.next.violations - 1), config.maxBlockMs ?? DAY_MS);
      exceeded.next.blockedUntil = now + blockMs;
      exceeded.ttlMs = Math.max(blockMs, config.windowMs) * 2;
    }
    if (!await store.commitChanges('rl', changes)) continue;

    if (exceeded) {
      console.warn(JSON.stringify({
        event: 'rate_limit_exceeded',
        route: routeName(req),
        scope: exceeded.scope,
        identifierHash: anonymize(exceeded.key),
        count: exceeded.next.count,
        limit: config.maxRequests,
      }));
      return sendBlocked(config, res, exceeded.next.blockedUntil, now);
    }
    const remaining = Math.min(...changes.map(({ next }) => config.maxRequests - next.count));
    const resetTime = Math.max(...changes.map(({ next }) => next.resetTime));
    res.setHeader('X-RateLimit-Limit', config.maxRequests.toString());
    res.setHeader('X-RateLimit-Remaining', remaining.toString());
    res.setHeader('X-RateLimit-Reset', Math.ceil(resetTime / 1000).toString());
    return true;
  }
  throw new Error('Concurrent rate limit updates did not settle');
}

export function cleanupRateLimitStore() {
  const store = getRateLimitStore() as RateLimitStore & { cleanup?: () => void };
  if (typeof store.cleanup === 'function') {
    store.cleanup();
  }
}

const requestEmail = (req: VercelRequest) => (
  typeof req.body?.email === 'string' ? req.body.email : null
);

export const authRateLimit = rateLimit({
  namespace: 'auth',
  maxRequests: 5,
  windowMs: 60 * 1000,
  message: 'Too many login attempts. Please try again later.',
  identity: requestEmail,
});

export const registrationCodeRateLimit = rateLimit({
  namespace: 'registration-code',
  maxRequests: 3,
  windowMs: 10 * 60_000,
  identity: requestEmail,
});

export const registerRateLimit = rateLimit({
  namespace: 'registration',
  maxRequests: 3,
  windowMs: 10 * 60 * 1000,
  message: 'Too many registration attempts. Please try again later.',
  identity: requestEmail,
});

export const forgotPasswordRateLimit = rateLimit({
  namespace: 'forgot-password',
  maxRequests: 3,
  windowMs: 60 * 60 * 1000,
  message: 'Too many password reset attempts. Please try again later.',
  identity: requestEmail,
});

export const resetPasswordRateLimit = rateLimit({
  namespace: 'reset-password',
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
  message: 'Too many password reset attempts. Please try again later.',
});

export const generalRateLimit = rateLimit({
  maxRequests: 30,
  windowMs: 60 * 1000,
  message: 'Too many requests. Please try again later.',
  identity: req => typeof (req as any).auth?.userId === 'string'
    ? (req as any).auth.userId
    : null,
});
