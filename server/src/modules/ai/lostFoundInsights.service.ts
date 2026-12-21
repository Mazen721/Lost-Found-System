import type { Role } from '../../config/constants';
import { env } from '../../config/env';
import { ApiError } from '../../shared/utils/ApiError';
import {
  AI_INSIGHTS_PROMPT_VERSION,
  AiInsightCache,
  type IAiInsightCache,
  type InsightContent,
  type InsightScope,
} from './aiInsightCache.model';
import {
  parseInsightsContent,
  type InsightPeriod,
  type InsightsBody,
} from './ai.validation';
import { generateGeminiText, type AiClientResult } from './gemini.client';
import { getLostFoundInsightStats } from '../dashboard/dashboard.service';

const SYSTEM_INSTRUCTION =
  'You are a senior Lost & Found operations analyst for a university campus ' +
  'writing an executive brief that is calm, clear, and quick to scan. You ' +
  'receive aggregated Lost & Found stats plus item codes (LF-*), claim codes ' +
  '(CLM-*), match scores, categories, buildings, and date ranges. Use only ' +
  'the supplied data; never invent facts or people. Do NOT repeat raw KPI ' +
  'totals already visible on the dashboard, and NEVER output raw system ' +
  'status enums — translate statuses into natural human phrasing in Arabic. ' +
  'Write 2 to 3 crisp bullets per section (12 to 25 words each, max 200 ' +
  'characters, no crowded parenthetical lists). Return a JSON object with ' +
  'exactly four arrays of strings: observations (what changed or stands out ' +
  'most in lost/found reports), repeatedPatterns (recurring item categories, ' +
  'buildings, or locations where items are lost and found), operationalRisks ' +
  '(stalled matches or claims, items waiting longest, handovers at risk, ' +
  'paired with their real campus impact), and preventiveRecommendations ' +
  '(actionable "Owner -> Next step + timeframe" directives supported by the ' +
  'data). Write every string value in Modern Standard Arabic. Keep JSON keys ' +
  'in English. Return raw JSON only, without markdown fences.';

const ADMIN_SYSTEM_INSTRUCTION =
  'You are the chief campus governance analyst briefing the Super ' +
  'Administrator of CampusCare Lost & Found in a clear, scannable executive ' +
  'tone. You receive Lost & Found data (reports, match suggestions, ' +
  'ownership claims, handovers) together with user accounts, campus ' +
  'buildings/locations, and audit-log activity. Use only supplied data; ' +
  'never invent facts or people. Do NOT recite basic platform headcounts or ' +
  'report totals already visible on the dashboard, and NEVER include raw ' +
  'English enum tokens inside prose — express states naturally in Arabic. ' +
  'Keep each bullet to one crisp, easy-to-read sentence (12 to 25 words, max ' +
  '200 characters, avoid dense parentheticals) citing concrete codes (LF-*, ' +
  'CLM-*), buildings, and categories only where they clarify action. Return a ' +
  'JSON object with exactly four arrays of strings: observations (key ' +
  'priorities across Lost & Found and governance), repeatedPatterns (campus ' +
  'building hotspots or lost & found clusters), operationalRisks (stalled ' +
  'matches/claims, inactive accounts, or audit concerns and their ' +
  'consequence), and preventiveRecommendations (concrete "Owner -> Action" ' +
  'next steps for the Lost & Found office and administration). Write every ' +
  'string value in Modern Standard Arabic. Keep JSON keys in English. ' +
  'Return raw JSON only, without markdown fences.';

export const INSIGHT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_LANG = 'ar' as const;

const BLOCKED_STATS_KEYS = new Set([
  'name',
  'namear',
  'email',
  'claimant',
  'claimantid',
  'description',
  'descriptionar',
  'itemtitle',
  'itemtitlar',
  'losttitle',
  'foundtitle',
  'inactiveaccounts',
  'actor',
  'actorid',
  'reporter',
  'reporterid',
  'department',
  'departmentar',
  'contactphone',
  'phone',
  'phonenumber',
  'userid',
  'passwordhash',
]);

export type InsightGenerator = (
  prompt: string,
  systemInstruction: string,
) => Promise<AiClientResult>;

export interface InsightsActor {
  id: string;
  role: Role;
}

export interface LostFoundInsightsResponse {
  available: boolean;
  stats: Record<string, unknown>;
  insights?: InsightContent;
  generatedAt?: Date;
  rangeStart: Date;
  rangeEnd: Date;
  message?: string;
}

function isBlockedStatsKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (BLOCKED_STATS_KEYS.has(lower)) {
    return true;
  }
  if (
    lower.includes('email') ||
    lower.includes('claimant') ||
    lower.includes('inactiveaccount') ||
    lower.includes('description') ||
    lower.includes('itemtitle') ||
    lower.includes('losttitle') ||
    lower.includes('foundtitle') ||
    lower.includes('phone') ||
    lower.includes('password')
  ) {
    return true;
  }
  return lower.endsWith('name') && lower !== 'buildingname' && lower !== 'categoryname';
}

function sanitizeStatsValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeStatsValue(entry));
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value && typeof value === 'object') {
    const sanitized: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (isBlockedStatsKey(key)) {
        continue;
      }
      sanitized[key] = sanitizeStatsValue(entry);
    }
    return sanitized;
  }

  return value;
}

/**
 * Defensive allow-list-by-key sanitizer used before sending stats to Gemini:
 * removes every personal field (names, emails, claimants, free-text
 * descriptions/titles, inactive account lists) while preserving numeric
 * counts, codes, building/category aggregates and date ranges.
 */
export function sanitizeInsightStats(
  stats: Record<string, unknown>,
): Record<string, unknown> {
  return sanitizeStatsValue(stats) as Record<string, unknown>;
}

function buildPrompt(stats: Record<string, unknown>, period: InsightPeriod): string {
  const sanitizedStats = sanitizeInsightStats(stats);

  return [
    `Period: ${period}`,
    'Analyze the following Lost & Found data and return the requested',
    'JSON object. Reference specific codes, buildings, categories and numbers where',
    'the data provides them.',
    JSON.stringify(sanitizedStats),
  ].join('\n');
}

interface InsightCacheValues {
  generatedAt: Date;
  rangeStart: Date;
  rangeEnd: Date;
  stats: Record<string, unknown>;
  insights: InsightContent;
  model: string;
}

type CachedInsight = Pick<
  IAiInsightCache,
  'generatedAt' | 'rangeStart' | 'rangeEnd' | 'stats' | 'insights'
>;

function cacheResponse(
  cached: CachedInsight,
  context: {
    scope: InsightScope;
    period: InsightPeriod;
    fallbackStats?: Record<string, unknown>;
    preferFallbackStats?: boolean;
  },
): LostFoundInsightsResponse {
  const baseStats =
    context.preferFallbackStats && context.fallbackStats
      ? context.fallbackStats
      : cached.stats ?? context.fallbackStats ?? {};

  return {
    available: true,
    stats: { scope: context.scope, period: context.period, ...baseStats },
    insights: cached.insights,
    generatedAt: cached.generatedAt,
    rangeStart: cached.rangeStart,
    rangeEnd: cached.rangeEnd,
  };
}

function cacheFilter(scope: InsightScope, period: InsightPeriod) {
  return {
    scope,
    period,
    lang: CACHE_LANG,
    promptVersion: AI_INSIGHTS_PROMPT_VERSION,
    model: env.GEMINI_MODEL,
  };
}

function isCacheFresh(generatedAt: Date): boolean {
  return Date.now() - new Date(generatedAt).getTime() <= INSIGHT_CACHE_TTL_MS;
}

async function findFreshInsightCache(
  scope: InsightScope,
  period: InsightPeriod,
): Promise<CachedInsight | null> {
  const freshSince = new Date(Date.now() - INSIGHT_CACHE_TTL_MS);
  return AiInsightCache.findOne({
    ...cacheFilter(scope, period),
    generatedAt: { $gte: freshSince },
  }).lean<CachedInsight | null>();
}

async function saveInsightCache(
  scope: InsightScope,
  period: InsightPeriod,
  values: InsightCacheValues,
): Promise<void> {
  const filter = { scope, period, lang: CACHE_LANG };
  const update = {
    $set: {
      scope,
      period,
      lang: CACHE_LANG,
      promptVersion: AI_INSIGHTS_PROMPT_VERSION,
      ...values,
    },
  };

  try {
    await AiInsightCache.findOneAndUpdate(filter, update, {
      upsert: true,
      new: true,
    });
  } catch (error) {
    if ((error as { code?: number }).code !== 11_000) {
      throw error;
    }

    // Concurrent upsert race: the document now exists, so retry the update.
    await AiInsightCache.findOneAndUpdate(filter, update, {
      upsert: false,
      new: true,
    });
  }
}

async function runScopedInsights(
  scope: InsightScope,
  period: InsightPeriod,
  regenerate: boolean,
  baseInstruction: string,
  statsBundle: {
    stats: Record<string, unknown>;
    rangeStart: Date;
    rangeEnd: Date;
  },
  generator: InsightGenerator,
): Promise<LostFoundInsightsResponse> {
  const { stats, rangeStart, rangeEnd } = statsBundle;
  const cached = await AiInsightCache.findOne(cacheFilter(scope, period)).lean<
    CachedInsight | null
  >();

  if (cached && !regenerate && isCacheFresh(cached.generatedAt)) {
    return cacheResponse(cached, { scope, period, fallbackStats: stats });
  }

  const result = await generator(buildPrompt(stats, period), baseInstruction);

  if (!result.available) {
    if (cached && !regenerate) {
      // Stale-while-error: keep serving the last good brief when Gemini is
      // unavailable and the caller did not explicitly request regeneration.
      return cacheResponse(cached, {
        scope,
        period,
        fallbackStats: stats,
        preferFallbackStats: true,
      });
    }

    return {
      available: false,
      stats,
      ...(cached
        ? {
            insights: cached.insights,
            generatedAt: cached.generatedAt,
          }
        : {}),
      rangeStart,
      rangeEnd,
      message: result.message,
    };
  }

  const insights = parseInsightsContent(result.text);

  if (!insights) {
    if (cached && !regenerate) {
      return cacheResponse(cached, {
        scope,
        period,
        fallbackStats: stats,
        preferFallbackStats: true,
      });
    }

    return {
      available: false,
      stats,
      ...(cached
        ? {
            insights: cached.insights,
            generatedAt: cached.generatedAt,
          }
        : {}),
      rangeStart,
      rangeEnd,
      message:
        'The AI service returned an unreadable response. Showing calculated statistics instead.',
    };
  }

  const generatedAt = new Date();

  await saveInsightCache(scope, period, {
    generatedAt,
    rangeStart,
    rangeEnd,
    stats,
    insights,
    model: env.GEMINI_MODEL,
  });

  return {
    available: true,
    stats,
    insights,
    generatedAt,
    rangeStart,
    rangeEnd,
  };
}

const inFlightInsights = new Map<string, Promise<LostFoundInsightsResponse>>();

function runWithSingleFlight(
  scope: InsightScope,
  period: InsightPeriod,
  regenerate: boolean,
  baseInstruction: string,
  generator: InsightGenerator,
): Promise<LostFoundInsightsResponse> {
  const key = `${scope}:${period}:${CACHE_LANG}`;
  const existing = inFlightInsights.get(key);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    const statsBundle = await getLostFoundInsightStats(period, scope);
    return runScopedInsights(
      scope,
      period,
      regenerate,
      baseInstruction,
      statsBundle,
      generator,
    );
  })().finally(() => {
    if (inFlightInsights.get(key) === promise) {
      inFlightInsights.delete(key);
    }
  });

  inFlightInsights.set(key, promise);
  return promise;
}

const defaultGenerator: InsightGenerator = (prompt, instruction) =>
  generateGeminiText(prompt, instruction, {
    maxOutputTokens: 1200,
    temperature: 0.3,
  });

const defaultAdminGenerator: InsightGenerator = (prompt, instruction) =>
  generateGeminiText(prompt, instruction, {
    maxOutputTokens: 1400,
    temperature: 0.3,
  });

/**
 * Generates (or returns cached) Arabic AI Lost & Found insights for the
 * Lost & Found Manager. Fresh cached briefs are returned before any stats
 * aggregation runs.
 */
export async function generateLostFoundInsights(
  actor: InsightsActor,
  input: InsightsBody,
  generator: InsightGenerator = defaultGenerator,
): Promise<LostFoundInsightsResponse> {
  if (actor.role !== 'LOST_FOUND_MANAGER') {
    throw ApiError.forbidden(
      'Only Lost & Found managers can generate insights',
      'managerInsightsOnly',
    );
  }

  const { period, regenerate = false } = input;

  if (!regenerate) {
    const freshCached = await findFreshInsightCache('LOST_FOUND', period);
    if (freshCached) {
      return cacheResponse(freshCached, { scope: 'LOST_FOUND', period });
    }
  }

  return runWithSingleFlight(
    'LOST_FOUND',
    period,
    regenerate,
    SYSTEM_INSTRUCTION,
    generator,
  );
}

/**
 * Generates (or returns cached) Arabic AI platform insights (Lost & Found +
 * governance) for a Super Admin.
 */
export async function generateAdminInsights(
  actor: InsightsActor,
  input: InsightsBody,
  generator: InsightGenerator = defaultAdminGenerator,
): Promise<LostFoundInsightsResponse> {
  if (actor.role !== 'SUPER_ADMIN') {
    throw ApiError.forbidden(
      'Only administrators can generate platform insights',
      'forbidden',
    );
  }

  const { period, regenerate = false } = input;

  if (!regenerate) {
    const freshCached = await findFreshInsightCache('ADMIN', period);
    if (freshCached) {
      return cacheResponse(freshCached, { scope: 'ADMIN', period });
    }
  }

  return runWithSingleFlight(
    'ADMIN',
    period,
    regenerate,
    ADMIN_SYSTEM_INSTRUCTION,
    generator,
  );
}
