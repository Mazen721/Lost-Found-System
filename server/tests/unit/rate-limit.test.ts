import type { Request } from 'express';
import { beforeAll, describe, expect, it } from 'vitest';

type KeyGenerators = typeof import('../../src/shared/middleware/rateLimit').rateLimitKeyGenerators;

let rateLimitKeyGenerators: KeyGenerators;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = 'mongodb://localhost:27017/campuscare-rate-limit';
  process.env.JWT_SECRET = 'rate-limit-test-secret-with-32-plus-character';

  ({ rateLimitKeyGenerators } = await import('../../src/shared/middleware/rateLimit'));
});

function fakeRequest(overrides: Record<string, unknown>): Request {
  return overrides as unknown as Request;
}

describe('rate limit key generators', () => {
  it('normalizes login emails and falls back to IP', () => {
    const withEmail = rateLimitKeyGenerators.loginEmailKey(
      fakeRequest({ body: { email: '  Student@Example.EDU ' }, ip: '10.0.0.1' }),
    );
    const sameEmail = rateLimitKeyGenerators.loginEmailKey(
      fakeRequest({ body: { email: 'student@example.edu' }, ip: '10.0.0.2' }),
    );
    expect(withEmail).toBe('email:student@example.edu');
    expect(sameEmail).toBe(withEmail);

    const fallback = rateLimitKeyGenerators.loginEmailKey(
      fakeRequest({ body: {}, ip: '127.0.0.1' }),
    );
    expect(fallback).toContain('ip:');
    expect(fallback).toContain('127.0.0.1');
  });

  it('keys uploads and AI requests by authenticated user id before IP', () => {
    const byUser = rateLimitKeyGenerators.userOrIpKey(
      fakeRequest({ user: { _id: { toString: () => 'user-123' } }, ip: '10.0.0.1' }),
    );
    expect(byUser).toBe('user:user-123');

    const byIp = rateLimitKeyGenerators.userOrIpKey(
      fakeRequest({ ip: '127.0.0.1' }),
    );
    expect(byIp).toContain('ip:');
    expect(byIp).toContain('127.0.0.1');
  });
});
