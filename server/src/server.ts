import type { Server } from 'node:http';
import mongoose from 'mongoose';
import { app } from './app';
import { env } from './config/env';
import { ensureAiInsightCacheIndexes } from './modules/ai/aiInsightCache.model';
import { User } from './modules/auth/user.model';
import { ClaimRequest } from './modules/lost-found/claims/claimRequest.model';
import { LostFoundItem } from './modules/lost-found/items/lostFoundItem.model';
import { ItemMatch } from './modules/lost-found/matches/itemMatch.model';
import { Location } from './modules/locations/location.model';
import { ActivityLog } from './shared/models/ActivityLog.model';
import { Notification } from './shared/models/Notification.model';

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
    // Pool explicitly tuned: 20 is ample for a single VPS instance
    // (multiply per worker when sizing the Mongo side); timeouts bound
    // failure detection.
    await mongoose.connect(env.MONGODB_URI, {
      maxPoolSize: 20,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 5_000,
      socketTimeoutMS: 30_000,
      connectTimeoutMS: 10_000,
    });
    console.log('[campuscare] connected to MongoDB');

    try {
      await ensureAiInsightCacheIndexes();
      // Do not rely on implicit autoIndex alone: build every declared
      // index explicitly so a production connection string that disables
      // autoIndex can never silently drop them.
      await Promise.all([
        User.createIndexes(),
        LostFoundItem.createIndexes(),
        ClaimRequest.createIndexes(),
        ItemMatch.createIndexes(),
        Location.createIndexes(),
        ActivityLog.createIndexes(),
        Notification.createIndexes(),
      ]);
    } catch (error) {
      console.error('[campuscare] failed to ensure indexes', error);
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
