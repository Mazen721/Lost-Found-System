import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ENV_KEYS = [
  'NODE_ENV',
  'MONGODB_URI',
  'JWT_SECRET',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
] as const;

const originalEnv = new Map<string, string | undefined>();
let envSchema: typeof import('../../src/config/env').envSchema;

beforeAll(async () => {
  for (const key of ENV_KEYS) {
    originalEnv.set(key, process.env[key]);
  }

  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = 'mongodb://localhost:27017/campuscare-env-test';
  process.env.JWT_SECRET = 'env-validation-test-secret-32-plus-chars';
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_MODEL = 'gemini-2.5-flash';

  ({ envSchema } = await import('../../src/config/env'));
});

afterAll(() => {
  for (const [key, value] of originalEnv) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

const VALID_BASE = {
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb://localhost:27017/campuscare',
  JWT_SECRET: 'production-secret-that-is-long-enough-32-chars',
  CLIENT_URL: 'https://lostfound.example.edu',
  DEMO_MODE: 'false',
  CLOUDINARY_CLOUD_NAME: 'campuscare-cloud',
  CLOUDINARY_API_KEY: '1234567890',
  CLOUDINARY_API_SECRET: 'super-secret-api-value',
};

describe('environment validation', () => {
  it('accepts a complete production Cloudinary configuration and applies host defaults', () => {
    const result = envSchema.safeParse(VALID_BASE);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.HOST).toBe('127.0.0.1');
      expect(result.data.TRUST_PROXY).toBe('1');
      expect(result.data.STORAGE_DRIVER).toBeUndefined();
      expect(result.data.UPLOAD_DIR).toBeUndefined();
      expect(result.data.PUBLIC_API_URL).toBeUndefined();
    }
  });

  it('rejects placeholder JWT secrets', () => {
    for (const secret of [
      'replace-with-a-random-secret-at-least-32-characters-long',
      'please-changeme-this-is-long-enough-secret',
      'my-secret-at-least-32-characters-long-value',
    ]) {
      const result = envSchema.safeParse({
        ...VALID_BASE,
        JWT_SECRET: secret,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.path.includes('JWT_SECRET'))).toBe(true);
      }
    }
  });

  it('rejects demo mode, localhost client URLs, and partial Cloudinary config in production', () => {
    const demo = envSchema.safeParse({ ...VALID_BASE, DEMO_MODE: 'true' });
    expect(demo.success).toBe(false);

    for (const origin of ['http://localhost:5173', 'https://app.127.0.0.1:5173']) {
      const localClient = envSchema.safeParse({ ...VALID_BASE, CLIENT_URL: origin });
      expect(localClient.success).toBe(false);
    }

    const partial = envSchema.safeParse({
      ...VALID_BASE,
      CLOUDINARY_API_SECRET: '',
    });
    expect(partial.success).toBe(false);
    if (!partial.success) {
      expect(
        partial.error.issues.some((issue) => issue.path.includes('CLOUDINARY_CLOUD_NAME')),
      ).toBe(true);
    }
  });

  it('allows production demo mode only with the explicit showcase opt-in', () => {
    // Default: refused (university VPS production stays protected).
    const refused = envSchema.safeParse({ ...VALID_BASE, DEMO_MODE: 'true' });
    expect(refused.success).toBe(false);
    if (!refused.success) {
      expect(refused.error.issues.some((issue) => issue.path.includes('DEMO_MODE'))).toBe(true);
    }

    const refusedExplicitFalse = envSchema.safeParse({
      ...VALID_BASE,
      DEMO_MODE: 'true',
      ALLOW_DEMO_MODE_IN_PRODUCTION: 'false',
    });
    expect(refusedExplicitFalse.success).toBe(false);

    // Deliberate showcase opt-in (Vercel trial): accepted.
    const showcase = envSchema.safeParse({
      ...VALID_BASE,
      DEMO_MODE: 'true',
      ALLOW_DEMO_MODE_IN_PRODUCTION: 'true',
    });
    expect(showcase.success).toBe(true);
    if (showcase.success) {
      expect(showcase.data.DEMO_MODE).toBe(true);
      expect(showcase.data.ALLOW_DEMO_MODE_IN_PRODUCTION).toBe(true);
    }

    // Production without demo: normal, flag defaults off.
    const normal = envSchema.safeParse(VALID_BASE);
    expect(normal.success).toBe(true);
    if (normal.success) {
      expect(normal.data.DEMO_MODE).toBe(false);
      expect(normal.data.ALLOW_DEMO_MODE_IN_PRODUCTION).toBe(false);
    }
  });

  it('requires Cloudinary or explicit local storage with UPLOAD_DIR and PUBLIC_API_URL in production', () => {
    const missingStorage = envSchema.safeParse({
      ...VALID_BASE,
      CLOUDINARY_CLOUD_NAME: '',
      CLOUDINARY_API_KEY: '',
      CLOUDINARY_API_SECRET: '',
    });
    expect(missingStorage.success).toBe(false);

    const localMissingPaths = envSchema.safeParse({
      ...VALID_BASE,
      CLOUDINARY_CLOUD_NAME: '',
      CLOUDINARY_API_KEY: '',
      CLOUDINARY_API_SECRET: '',
      STORAGE_DRIVER: 'local',
    });
    expect(localMissingPaths.success).toBe(false);
    if (!localMissingPaths.success) {
      const paths = localMissingPaths.error.issues.flatMap((issue) => issue.path);
      expect(paths).toContain('UPLOAD_DIR');
      expect(paths).toContain('PUBLIC_API_URL');
    }

    const localComplete = envSchema.safeParse({
      ...VALID_BASE,
      CLOUDINARY_CLOUD_NAME: '',
      CLOUDINARY_API_KEY: '',
      CLOUDINARY_API_SECRET: '',
      STORAGE_DRIVER: 'local',
      UPLOAD_DIR: '/var/lib/campuscare/uploads',
      PUBLIC_API_URL: 'https://lostfound.example.edu',
    });
    expect(localComplete.success).toBe(true);
  });

  it('keeps non-production development defaults usable without Cloudinary', () => {
    const result = envSchema.safeParse({
      NODE_ENV: 'development',
      MONGODB_URI: VALID_BASE.MONGODB_URI,
      JWT_SECRET: VALID_BASE.JWT_SECRET,
      CLIENT_URL: 'http://localhost:5173',
      DEMO_MODE: 'true',
    });

    expect(result.success).toBe(true);
  });
});
