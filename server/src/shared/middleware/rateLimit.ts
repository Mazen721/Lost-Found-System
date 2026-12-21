import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit, type Options } from 'express-rate-limit';
import { buildErrorBody } from './errorHandler';

const ONE_MINUTE_MS = 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

interface LimiterOptions extends Partial<Options> {
  message: string;
  messageKey: string;
}

function skipInTests(): boolean {
  return process.env.NODE_ENV === 'test';
}

function ipKey(req: Request): string {
  return `ip:${ipKeyGenerator(req.ip ?? '')}`;
}

function loginEmailKey(req: Request): string {
  const rawEmail = (req.body as { email?: unknown } | undefined)?.email;
  const normalized = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  return normalized ? `email:${normalized}` : ipKey(req);
}

function loginAccountKey(req: Request): string {
  // Main-side NAT lesson: key by IP + account, never by email alone, so an
  // attacker cannot lock a victim's account from elsewhere and a whole
  // campus behind one NAT address is not throttled as a single user.
  return `${ipKey(req)}:${loginEmailKey(req)}`;
}

function userOrIpKey(req: Request): string {
  const user = req.user as
    | { _id?: { toString(): string }; id?: string }
    | undefined;
  const userId = user?._id?.toString() ?? user?.id;
  return userId ? `user:${userId}` : ipKey(req);
}

function buildLimiter({
  message,
  messageKey,
  ...options
}: LimiterOptions): RequestHandler {
  return rateLimit({
    windowMs: ONE_MINUTE_MS,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
    skip: skipInTests,
    handler: (_req, res, _next, rateLimitOptions) => {
      res.status(rateLimitOptions.statusCode).json(
        buildErrorBody('RATE_LIMITED', message, { messageKey }),
      );
    },
    ...options,
  });
}

/**
 * Generous per-IP ceiling for the whole API. A university campus sits
 * behind NAT, so this must absorb many students browsing at once from one
 * address (1200/min); per-account/per-user limiters below do the real work.
 */
export const apiLimiter = buildLimiter({
  windowMs: ONE_MINUTE_MS,
  limit: 1200,
  message: 'Too many requests. Please slow down and try again shortly.',
  messageKey: 'rateLimited',
});

/**
 * Limits failed sign-in attempts per (IP + account); successful logins are
 * not counted. 20/15min stops hammering one account without locking out a
 * NAT-shared campus or letting an attacker lock a victim's email globally.
 */
export const loginEmailLimiter = buildLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  limit: 20,
  skipSuccessfulRequests: true,
  keyGenerator: loginAccountKey,
  message: 'Too many failed sign-in attempts for this account. Please try again later.',
  messageKey: 'rateLimited',
});

/**
 * Generous per-IP sign-in ceiling (1000/15min, from main) that bounds
 * credential stuffing and bcrypt CPU while staying far above legitimate
 * NAT-shared campus login volume. Chore's 60/15min would lock out a whole
 * university behind one address at a launch rush.
 */
export const loginIpLimiter = buildLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  limit: 1000,
  message: 'Too many sign-in attempts from this network. Please try again later.',
  messageKey: 'rateLimited',
});

export const uploadLimiter = buildLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  limit: 20,
  keyGenerator: userOrIpKey,
  message: 'Too many image uploads. Please try again later.',
  messageKey: 'rateLimited',
});

export const aiLimiter = buildLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  limit: 15,
  keyGenerator: userOrIpKey,
  message: 'Too many AI insight requests. Please try again later.',
  messageKey: 'rateLimited',
});

/** Demo login is passwordless by design — keep its abuse ceiling low. */
export const demoLoginLimiter = buildLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  limit: 30,
  message: 'Too many demo sign-in attempts. Please try again later.',
  messageKey: 'rateLimited',
});

export const rateLimitKeyGenerators = {
  loginEmailKey,
  loginAccountKey,
  userOrIpKey,
};
