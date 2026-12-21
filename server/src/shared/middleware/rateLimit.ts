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
 * Generous per-IP ceiling for the whole API so shared campus NAT addresses
 * never lock students out during normal browsing.
 */
export const apiLimiter = buildLimiter({
  windowMs: ONE_MINUTE_MS,
  limit: 300,
  message: 'Too many requests. Please slow down and try again shortly.',
  messageKey: 'rateLimited',
});

/**
 * Limits failed sign-in attempts per normalized email regardless of the
 * originating IP; successful logins are not counted.
 */
export const loginEmailLimiter = buildLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: loginEmailKey,
  message: 'Too many failed sign-in attempts for this account. Please try again later.',
  messageKey: 'rateLimited',
});

/**
 * Generous per-IP sign-in ceiling that protects bcrypt CPU while remaining
 * friendly to university campus NAT.
 */
export const loginIpLimiter = buildLimiter({
  windowMs: FIFTEEN_MINUTES_MS,
  limit: 60,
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
  limit: 6,
  keyGenerator: userOrIpKey,
  message: 'Too many AI insight requests. Please try again later.',
  messageKey: 'rateLimited',
});

export const rateLimitKeyGenerators = {
  loginEmailKey,
  userOrIpKey,
};
