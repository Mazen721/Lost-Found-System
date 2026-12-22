import type { Express } from 'express';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Vercel showcase shape: NODE_ENV=production + DEMO_MODE=true +
 * ALLOW_DEMO_MODE_IN_PRODUCTION=true must boot and serve demo-login.
 * Without the allow flag the same config is refused at env validation
 * (covered in tests/unit/env-validation.test.ts), which is what keeps
 * the university VPS production protected by default.
 */
let replSet: MongoMemoryReplSet;
let app: Express;

// This file mutates process.env to the production-showcase shape; restore
// every touched key afterwards so later suites in the same run are not
// poisoned with NODE_ENV=production.
const ENV_KEYS = [
  'NODE_ENV',
  'MONGODB_URI',
  'JWT_SECRET',
  'JWT_EXPIRES_IN',
  'CLIENT_URL',
  'DEMO_MODE',
  'ALLOW_DEMO_MODE_IN_PRODUCTION',
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
] as const;
const originalEnv = new Map<string, string | undefined>();

beforeAll(async () => {
  for (const key of ENV_KEYS) originalEnv.set(key, process.env[key]);

  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });

  process.env.NODE_ENV = 'production';
  process.env.MONGODB_URI = replSet.getUri('campuscare-demo-showcase');
  process.env.JWT_SECRET = 'test-only-jwt-secret-for-vitest-0123456789abcdef';
  process.env.JWT_EXPIRES_IN = '1d';
  process.env.CLIENT_URL = 'https://lost-found-system-virid.vercel.app';
  process.env.DEMO_MODE = 'true';
  process.env.ALLOW_DEMO_MODE_IN_PRODUCTION = 'true';
  process.env.CLOUDINARY_CLOUD_NAME = 'campuscare-cloud';
  process.env.CLOUDINARY_API_KEY = 'test-cloudinary-key';
  process.env.CLOUDINARY_API_SECRET = 'test-cloudinary-secret';
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_MODEL = 'gemini-2.5-flash';

  await mongoose.connect(process.env.MONGODB_URI);

  const { DEMO_ACCOUNTS } = await import('../../src/config/constants');
  const { User } = await import('../../src/modules/auth/user.model');
  await User.create({
    name: DEMO_ACCOUNTS.SUPER_ADMIN.name,
    nameAr: DEMO_ACCOUNTS.SUPER_ADMIN.nameAr,
    email: DEMO_ACCOUNTS.SUPER_ADMIN.email,
    passwordHash: 'not-a-real-hash-demo-login-only',
    role: 'SUPER_ADMIN',
    department: DEMO_ACCOUNTS.SUPER_ADMIN.department,
    isActive: true,
  });

  ({ app } = await import('../../src/app'));
}, 240_000);

afterAll(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('Production showcase demo opt-in', () => {
  it('boots in production with demo mode and serves demo-login', async () => {
    const response = await request(app)
      .post('/api/v1/auth/demo-login')
      .send({ role: 'SUPER_ADMIN' })
      .expect(200);

    expect(response.body.token).toBeTypeOf('string');
    expect(response.body.user.role).toBe('SUPER_ADMIN');
  });

  it('reports healthy with the database connected', async () => {
    const response = await request(app).get('/health').expect(200);
    expect(response.body).toEqual({ status: 'ok', db: 'connected' });
  });
});
