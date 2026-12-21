import { beforeAll, describe, expect, it } from 'vitest';

type SanitizeFn =
  (typeof import('../../src/modules/ai/lostFoundInsights.service'))['sanitizeInsightStats'];

let sanitizeInsightStats: SanitizeFn;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = 'mongodb://localhost:27017/campuscare-ai-unit';
  process.env.JWT_SECRET = 'ai-unit-test-secret-with-32-plus-characters';
  process.env.GEMINI_API_KEY = '';
  process.env.GEMINI_MODEL = 'gemini-2.5-flash';

  ({ sanitizeInsightStats } = await import('../../src/modules/ai/lostFoundInsights.service'));
});

describe('sanitizeInsightStats', () => {
  it('strips personal and free-text fields while preserving numeric aggregates', () => {
    const stats = {
      scope: 'ADMIN',
      period: '7d',
      rangeStart: '2026-12-01T00:00:00.000Z',
      rangeEnd: '2026-12-08T00:00:00.000Z',
      lostFound: {
        totalLostItems: 12,
        pendingClaimsCount: 2,
        activeClaims: [
          {
            code: 'CLM-1001',
            status: 'PENDING_REVIEW',
            claimant: 'Youssef El-Ashry',
            itemCode: 'LF-1001',
            itemTitle: 'Black North Face backpack',
            daysOpen: 3,
          },
        ],
        suggestedMatches: [
          {
            score: 86.5,
            level: 'STRONG',
            lostCode: 'LF-1001',
            lostTitle: 'Black backpack',
            foundCode: 'LF-1002',
            foundTitle: 'Found backpack',
          },
        ],
      },
      users: {
        total: 40,
        active: 38,
        inactive: 2,
        inactiveAccounts: [
          {
            name: 'Sara Ali',
            email: 'sara.ali@example.edu',
            role: 'STUDENT',
            department: 'Engineering',
          },
        ],
      },
      locations: {
        buildings: 4,
        activityByBuilding: [
          { building: 'Engineering Complex', lostFoundReports: 9, totalActivity: 9 },
        ],
      },
      recentActivity: [
        {
          action: 'CLAIM_SUBMITTED',
          entityType: 'ClaimRequest',
          actor: 'Ahmed El-Desouky',
          description: 'Submitted claim CLM-1001 by youssef@example.edu',
          createdAt: '2026-12-05T10:00:00.000Z',
        },
      ],
    };

    const sanitized = sanitizeInsightStats(stats);
    const serialized = JSON.stringify(sanitized);

    expect(serialized).not.toContain('Youssef El-Ashry');
    expect(serialized).not.toContain('Black North Face backpack');
    expect(serialized).not.toContain('Sara Ali');
    expect(serialized).not.toContain('sara.ali@example.edu');
    expect(serialized).not.toContain('youssef@example.edu');
    expect(serialized).not.toContain('Black backpack');
    expect(serialized).not.toContain('Ahmed El-Desouky');
    expect(serialized).not.toContain('Submitted claim');

    expect(sanitized).toMatchObject({
      scope: 'ADMIN',
      period: '7d',
      rangeStart: '2026-12-01T00:00:00.000Z',
      rangeEnd: '2026-12-08T00:00:00.000Z',
      lostFound: {
        totalLostItems: 12,
        pendingClaimsCount: 2,
        activeClaims: [
          {
            code: 'CLM-1001',
            status: 'PENDING_REVIEW',
            itemCode: 'LF-1001',
            daysOpen: 3,
          },
        ],
        suggestedMatches: [
          {
            score: 86.5,
            level: 'STRONG',
            lostCode: 'LF-1001',
            foundCode: 'LF-1002',
          },
        ],
      },
      users: {
        total: 40,
        active: 38,
        inactive: 2,
      },
      locations: {
        buildings: 4,
        activityByBuilding: [
          { building: 'Engineering Complex', lostFoundReports: 9, totalActivity: 9 },
        ],
      },
    });
    expect((sanitized.users as Record<string, unknown>).inactiveAccounts).toBeUndefined();
  });
});
