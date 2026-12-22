/**
 * Vercel serverless entry point (showcase/trial deployment only).
 *
 * The university VPS production runs the normal long-lived server
 * (`node dist/server.js` via systemd) and never touches this file.
 * On Vercel there is no long-lived process, so this adapter:
 *   1. lazily opens ONE cached Mongoose connection per warm instance
 *      (small pool — many short-lived instances share the Atlas cluster),
 *   2. ensures declared indexes once per instance (best effort, logged,
 *      mirroring src/server.ts),
 *   3. hands the request to the same Express app the VPS runs.
 *
 * Requires the TypeScript build first (`npm run build` in server/),
 * which server/vercel.json wires as the Vercel build command.
 * Demo login on this deployment additionally needs DEMO_MODE=true AND
 * ALLOW_DEMO_MODE_IN_PRODUCTION=true (see src/config/env.ts); the VPS
 * must never set the allow flag.
 */
const mongoose = require('mongoose');
const { app } = require('../dist/app');
const { env } = require('../dist/config/env');
const { ensureAiInsightCacheIndexes } = require('../dist/modules/ai/aiInsightCache.model');
const { User } = require('../dist/modules/auth/user.model');
const { ClaimRequest } = require('../dist/modules/lost-found/claims/claimRequest.model');
const { LostFoundItem } = require('../dist/modules/lost-found/items/lostFoundItem.model');
const { ItemMatch } = require('../dist/modules/lost-found/matches/itemMatch.model');
const { Location } = require('../dist/modules/locations/location.model');
const { ActivityLog } = require('../dist/shared/models/ActivityLog.model');
const { Notification } = require('../dist/shared/models/Notification.model');

let connectionPromise = global.__campuscareMongoosePromise;

async function ensureIndexes() {
  try {
    await ensureAiInsightCacheIndexes();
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
    // Same policy as src/server.ts: log, do not crash the request path.
    // NOTE: index creation can fail on a database that already contains
    // duplicate active claims — check/clean those before first deploy.
    console.error('[campuscare] failed to ensure indexes', error);
  }
}

function connectOnce() {
  if (!connectionPromise) {
    connectionPromise = mongoose
      .connect(env.MONGODB_URI, {
        maxPoolSize: 5,
        minPoolSize: 0,
        serverSelectionTimeoutMS: 5_000,
        socketTimeoutMS: 30_000,
        connectTimeoutMS: 10_000,
      })
      .then(async () => {
        await ensureIndexes();
      })
      .catch((error) => {
        // Do not cache a rejected promise: the next request retries.
        connectionPromise = undefined;
        global.__campuscareMongoosePromise = undefined;
        throw error;
      });
    global.__campuscareMongoosePromise = connectionPromise;
  }
  return connectionPromise;
}

async function handler(req, res) {
  try {
    await connectOnce();
  } catch (error) {
    console.error('[campuscare] database connection failed', error);
    if (req.url && (req.url.startsWith('/health') || req.url.startsWith('/api/v1/health'))) {
      // Let the app's own health handlers report degraded state.
      return app(req, res);
    }
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: { code: 'DB_UNAVAILABLE', message: 'Database unavailable' } }));
    return undefined;
  }
  return app(req, res);
}

module.exports = handler;
module.exports.default = handler;
