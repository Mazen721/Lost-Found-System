import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const optionalString = z
  .string()
  .optional()
  .transform((value) => (value ?? '').trim());

const optionalNonEmptyString = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = (value ?? '').trim();
    return trimmed.length > 0 ? trimmed : undefined;
  });

const optionalUrl = optionalNonEmptyString.pipe(
  z.string().url('PUBLIC_API_URL must be a valid URL').optional(),
);

const optionalStorageDriver = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = (value ?? '').trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : undefined;
  })
  .pipe(z.enum(['cloudinary', 'local']).optional());

const stringWithDefault = (fallback: string) =>
  z
    .string()
    .optional()
    .transform((value) => {
      const trimmed = (value ?? '').trim();
      return trimmed.length > 0 ? trimmed : fallback;
    });

const booleanString = z
  .string()
  .optional()
  .transform((value) => (value ?? 'false').trim().toLowerCase() || 'false')
  .pipe(z.enum(['true', 'false']))
  .transform((value) => value === 'true');

const PLACEHOLDER_JWT_SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /replace-with/i,
  /changeme/i,
  /change-me/i,
  /change_me/i,
  /secret-at-least/i,
  /your-secret/i,
  /placeholder/i,
];

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(5000),
    HOST: stringWithDefault('127.0.0.1'),
    TRUST_PROXY: stringWithDefault('1'),
    MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    JWT_EXPIRES_IN: z.string().min(2).default('1d'),
    CLIENT_URL: z.string().min(1).default('http://localhost:5173'),
    STORAGE_DRIVER: optionalStorageDriver,
    UPLOAD_DIR: optionalNonEmptyString,
    PUBLIC_API_URL: optionalUrl,
    CLOUDINARY_CLOUD_NAME: optionalString,
    CLOUDINARY_API_KEY: optionalString,
    CLOUDINARY_API_SECRET: optionalString,
    GEMINI_API_KEY: optionalString,
    GEMINI_MODEL: z.string().min(1).default('gemini-2.5-flash'),
    DEMO_MODE: booleanString,
    // Explicit opt-in for a NON-production showcase that still runs with
    // NODE_ENV=production (e.g. the Vercel trial). Default false: real
    // production (university VPS) refuses DEMO_MODE unless this is set.
    ALLOW_DEMO_MODE_IN_PRODUCTION: booleanString,
  })
  .superRefine((data, ctx) => {
    if (PLACEHOLDER_JWT_SECRET_PATTERNS.some((pattern) => pattern.test(data.JWT_SECRET))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_SECRET'],
        message: 'JWT_SECRET must not be a placeholder value',
      });
    }

    if (data.NODE_ENV !== 'production') {
      return;
    }

    if (data.DEMO_MODE && !data.ALLOW_DEMO_MODE_IN_PRODUCTION) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DEMO_MODE'],
        message:
          'DEMO_MODE must be false in production (set ALLOW_DEMO_MODE_IN_PRODUCTION=true only for a deliberate non-production showcase such as the Vercel trial; never on the university VPS)',
      });
    }

    const clientOrigins = data.CLIENT_URL.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);

    if (clientOrigins.some((origin) => /localhost|127\.0\.0\.1/i.test(origin))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CLIENT_URL'],
        message: 'CLIENT_URL must not contain localhost or 127.0.0.1 in production',
      });
    }

    const cloudinaryParts = [
      data.CLOUDINARY_CLOUD_NAME,
      data.CLOUDINARY_API_KEY,
      data.CLOUDINARY_API_SECRET,
    ].filter(Boolean).length;

    if (cloudinaryParts > 0 && cloudinaryParts < 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CLOUDINARY_CLOUD_NAME'],
        message:
          'Cloudinary configuration is incomplete: provide CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET together',
      });
    }

    const hasValidCloudinary = cloudinaryParts === 3;

    if (data.STORAGE_DRIVER !== 'local') {
      if (!hasValidCloudinary) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['STORAGE_DRIVER'],
          message:
            'Production requires complete Cloudinary configuration or STORAGE_DRIVER=local with UPLOAD_DIR and PUBLIC_API_URL',
        });
      }
      return;
    }

    if (!data.UPLOAD_DIR) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['UPLOAD_DIR'],
        message: 'UPLOAD_DIR is required when STORAGE_DRIVER=local',
      });
    }

    if (!data.PUBLIC_API_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['PUBLIC_API_URL'],
        message: 'PUBLIC_API_URL is required when STORAGE_DRIVER=local',
      });
    }
  });

export { envSchema };

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid environment configuration — ${details}`);
}

export const env = {
  ...parsed.data,
  IS_PRODUCTION: parsed.data.NODE_ENV === 'production',
  // Effective demo-login switch: on outside production when DEMO_MODE is
  // set; in production only with the explicit showcase opt-in above.
  DEMO_LOGIN_ENABLED:
    parsed.data.DEMO_MODE &&
    (parsed.data.NODE_ENV !== 'production' || parsed.data.ALLOW_DEMO_MODE_IN_PRODUCTION),
  CLOUDINARY_CONFIGURED: Boolean(
    parsed.data.CLOUDINARY_CLOUD_NAME &&
      parsed.data.CLOUDINARY_API_KEY &&
      parsed.data.CLOUDINARY_API_SECRET,
  ),
  ALLOWED_ORIGINS: parsed.data.CLIENT_URL.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
} as const;

export type Env = typeof env;
