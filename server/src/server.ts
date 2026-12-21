import type { Server } from 'node:http';
import mongoose from 'mongoose';
import { app } from './app';
import { env } from './config/env';
import { ensureAiInsightCacheIndexes } from './modules/ai/aiInsightCache.model';

let server: Server | undefined;
let shuttingDown = false;

function gracefulShutdown(signal: string, exitCode = 0): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.error(`[campuscare] received ${signal}, shutting down`);

  const forcedExitTimer = setTimeout(() => {
    console.error('[campuscare] forced shutdown after 10s timeout');
    process.exit(1);
  }, 10_000);
  forcedExitTimer.unref?.();

  const closeServer = (): Promise<void> =>
    new Promise((resolve) => {
      if (!server) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });

  void (async () => {
    try {
      await closeServer();
    } catch (error) {
      console.error('[campuscare] error while closing HTTP server', error);
    } finally {
      try {
        await mongoose.disconnect();
      } catch (error) {
        console.error('[campuscare] error while disconnecting MongoDB', error);
      } finally {
        clearTimeout(forcedExitTimer);
        process.exit(exitCode);
      }
    }
  })();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  console.error('[campuscare] unhandled promise rejection', reason);
  gracefulShutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  console.error('[campuscare] uncaught exception', error);
  gracefulShutdown('uncaughtException', 1);
});

async function start(): Promise<void> {
  try {
    await mongoose.connect(env.MONGODB_URI, {
      maxPoolSize: 20,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 30000,
      connectTimeoutMS: 10000,
    });
    console.log('[campuscare] connected to MongoDB');

    try {
      await ensureAiInsightCacheIndexes();
    } catch (error) {
      console.error('[campuscare] failed to repair AI insight cache indexes', error);
    }

    server = app.listen(env.PORT, env.HOST, () => {
      console.log(`[campuscare] API listening on http://${env.HOST}:${env.PORT}`);
    });
  } catch (error) {
    console.error('[campuscare] failed to start', error);
    process.exitCode = 1;
    try {
      await mongoose.disconnect();
    } catch {
      // ignore disconnect errors during startup failure
    }
  }
}

void start();
