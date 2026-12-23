import { randomUUID, timingSafeEqual } from 'node:crypto';
import compression from 'compression';
import cors, { type CorsOptions } from 'cors';
import express from 'express';
import helmet from 'helmet';
import mongoose from 'mongoose';
import pinoHttp from 'pino-http';
import { env } from './config/env';
import { errorHandler, notFoundHandler } from './shared/middleware/errorHandler';
import { languageMiddleware } from './shared/middleware/language';
import { apiLimiter } from './shared/middleware/rateLimit';
import { LOCAL_UPLOADS_DIR } from './shared/services/upload.service';
import { apiRouter } from './routes';

const corsOptions: CorsOptions = {
  origin(origin, callback) {
    // Same-origin requests, curl and server health checks have no Origin header.
    if (!origin || env.ALLOWED_ORIGINS.includes(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Accept-Language'],
  // Spec 011: the monthly-report download reads its Arabic filename
  // from Content-Disposition; without this, cross-origin fetch hides
  // the header and the client falls back to a generic name.
  exposedHeaders: ['Content-Disposition'],
  credentials: false,
  maxAge: 86_400,
};

function parseTrustProxy(value: string): boolean | number | string {
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  return trimmed;
}

export const app = express();

app.disable('x-powered-by');
app.set('trust proxy', parseTrustProxy(env.TRUST_PROXY));

app.use(helmet());
app.use(compression({ threshold: 1024 }));
app.use(cors(corsOptions));
app.use(
  pinoHttp({
    level: env.NODE_ENV === 'test' ? 'silent' : 'info',
    genReqId: () => randomUUID(),
    redact: [
      'req.headers.authorization',
      'req.body.password',
      'req.body.newPassword',
      'req.body.currentPassword',
      '*.token',
    ],
  }),
);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(languageMiddleware);

async function isDatabaseHealthy(): Promise<boolean> {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    return false;
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      mongoose.connection.db.admin().ping(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Database ping timeout')), 2000);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function healthCheck(_req: express.Request, res: express.Response): Promise<void> {
  const healthy = await isDatabaseHealthy();
  if (healthy) {
    res.status(200).json({ status: 'ok', db: 'connected' });
    return;
  }
  res.status(503).json({ status: 'degraded', db: 'disconnected' });
}

app.get('/health', (req, res) => {
  void healthCheck(req, res);
});
app.get('/api/v1/health', (req, res) => {
  void healthCheck(req, res);
});

// Readiness (production-readiness pass, 2026-11-22): unlike the liveness
// check above, this reports Mongo connectivity so a load balancer /
// uptime monitor does not treat a process with a dead DB as ready.
app.get('/health/ready', (_req, res) => {
  const dbConnected = mongoose.connection.readyState === 1;
  res
    .status(dbConnected ? 200 : 503)
    .json({ status: dbConnected ? 'ready' : 'degraded', db: dbConnected ? 'connected' : 'disconnected' });
});

// Local public item photos fallback when Cloudinary is unavailable. Both
// paths point ONLY at the public items directory — claim evidence lives in a
// sibling private directory and is never statically served.
if (
  env.STORAGE_DRIVER === 'local' ||
  (!env.IS_PRODUCTION && !env.CLOUDINARY_CONFIGURED)
) {
  const publicUploadHeaders = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    // Images are rendered by the SPA on a different origin in development and
    // production deployments (Vercel + Render), so helmet's same-origin default
    // would make every uploaded preview fail to load.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  };

  app.use(
    '/uploads/items',
    publicUploadHeaders,
    express.static(LOCAL_UPLOADS_DIR, { fallthrough: true, maxAge: '7d' }),
  );
  app.use(
    '/uploads',
    publicUploadHeaders,
    express.static(LOCAL_UPLOADS_DIR, { fallthrough: true, maxAge: '7d' }),
  );
}

// TEMPORARY showcase reseed endpoint (removed immediately after use).
app.post('/api/v1/__seed', (req, res) => {
  const secret = process.env.SEED_SECRET ?? '';
  const provided = req.header('x-seed-secret') ?? '';
  const enabled =
    secret.length >= 32 &&
    env.DEMO_MODE &&
    env.ALLOW_DEMO_MODE_IN_PRODUCTION;
  if (!enabled) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
    return;
  }
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
    return;
  }
  void (async () => {
    try {
      const { seedDatabase } = await import('./seed/seed');
      const report = await seedDatabase({ silent: true, fullDemoData: true, showcaseReseed: true });
      res.status(200).json({ ok: true, report });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: error instanceof Error ? error.message : 'Seed failed',
      });
    }
  })();
});

app.use('/api/v1', apiLimiter, apiRouter);

app.use(notFoundHandler);
app.use(errorHandler);
