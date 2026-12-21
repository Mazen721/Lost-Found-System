import { Types } from 'mongoose';
import {
  LOST_FOUND_CATEGORIES,
  type ItemStatus,
  type LostFoundCategory,
  type ReportType,
} from '../../../config/constants';
import { ApiError } from '../../../shared/utils/ApiError';
import { invalidateDashboardCache } from '../../dashboard/dashboard.service';
import { LostFoundItem } from '../items/lostFoundItem.model';
import { ItemMatch } from './itemMatch.model';
import {
  canRefreshMatch,
  scorePair,
  type MatchableItem,
  type MatchableLocation,
} from './matching.service';

interface LeanLocation {
  _id: Types.ObjectId;
  buildingName?: string;
  floor?: string;
}

interface LeanItem {
  _id: Types.ObjectId;
  reportType: ReportType;
  category: LostFoundCategory;
  locationId?: Types.ObjectId | LeanLocation | null;
  occurrenceDate: Date;
  color?: string;
  brand?: string;
  itemTitle: string;
  description: string;
  itemTitleAr?: string;
  descriptionAr?: string;
  status: ItemStatus;
  publicationStatus?: string;
  reporterId: Types.ObjectId;
}

interface ExistingMatchSummary {
  _id: Types.ObjectId;
  lostItemId: Types.ObjectId;
  foundItemId: Types.ObjectId;
  status: string;
}

export interface MatchingRunResult {
  considered: number;
  created: number;
  updated: number;
  removed: number;
  skipped: number;
}

const LOCATION_POPULATION = {
  path: 'locationId',
  select: 'buildingName floor',
};

const ITEM_SCORING_SELECT =
  'reportType category locationId occurrenceDate color brand itemTitle description itemTitleAr descriptionAr status publicationStatus reporterId';

const DAY_MS = 24 * 60 * 60 * 1000;
const CANDIDATE_WINDOW_DAYS = 14;

function isLeanLocation(value: unknown): value is LeanLocation {
  return (
    typeof value === 'object' &&
    value !== null &&
    '_id' in value &&
    'buildingName' in value
  );
}

function toMatchableLocation(
  value: LeanItem['locationId'],
): MatchableLocation | null {
  if (!value) {
    return null;
  }

  if (value instanceof Types.ObjectId) {
    return { id: value.toString() };
  }

  if (isLeanLocation(value)) {
    return {
      id: value._id.toString(),
      buildingName: value.buildingName,
      floor: value.floor,
    };
  }

  return null;
}

function toMatchableItem(item: LeanItem): MatchableItem {
  return {
    id: item._id.toString(),
    reportType: item.reportType,
    category: item.category,
    location: toMatchableLocation(item.locationId),
    occurrenceDate: item.occurrenceDate,
    color: item.color,
    brand: item.brand,
    itemTitle: item.itemTitle,
    description: item.description,
    itemTitleAr: item.itemTitleAr,
    descriptionAr: item.descriptionAr,
  };
}

function pairKey(lostItemId: string, foundItemId: string): string {
  return `${lostItemId}:${foundItemId}`;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function emptyResult(): MatchingRunResult {
  return { considered: 0, created: 0, updated: 0, removed: 0, skipped: 0 };
}

/**
 * Scores one item against every OPEN candidate of the opposite type and
 * persists the suggestions. Only SUGGESTED matches may be refreshed; confirmed
 * and dismissed decisions are never resurrected (MASTER_SPEC section 6.3).
 */
export async function runMatchingFor(
  itemId: string,
): Promise<MatchingRunResult> {
  const source = await LostFoundItem.findById(itemId)
    .select(ITEM_SCORING_SELECT)
    .populate(LOCATION_POPULATION)
    .lean<LeanItem | null>();

  if (!source) {
    throw ApiError.notFound('Lost and found item not found', 'itemNotFound');
  }

  if (source.status !== 'OPEN') {
    return emptyResult();
  }

  // Spec 012: unpublished items never match, in either direction.
  if (
    source.publicationStatus === 'PENDING_APPROVAL' ||
    source.publicationStatus === 'REJECTED'
  ) {
    return emptyResult();
  }

  const oppositeType: ReportType = source.reportType === 'LOST' ? 'FOUND' : 'LOST';
  const windowStart = new Date(
    source.occurrenceDate.getTime() - CANDIDATE_WINDOW_DAYS * DAY_MS,
  );
  const windowEnd = new Date(
    source.occurrenceDate.getTime() + CANDIDATE_WINDOW_DAYS * DAY_MS,
  );

  // Compatible categories: the same category, or either side classified as
  // "Other". When the source is "Other", every category is compatible.
  const compatibleCategories =
    source.category === 'Other'
      ? [...LOST_FOUND_CATEGORIES]
      : [source.category, 'Other'];

  const candidates = await LostFoundItem.find({
    _id: { $ne: source._id },
    reportType: oppositeType,
    status: 'OPEN',
    publicationStatus: { $nin: ['PENDING_APPROVAL', 'REJECTED'] },
    category: { $in: compatibleCategories },
    occurrenceDate: { $gte: windowStart, $lte: windowEnd },
  })
    .sort({ occurrenceDate: -1 })
    .limit(500)
    .select(ITEM_SCORING_SELECT)
    .populate(LOCATION_POPULATION)
    .lean<LeanItem[]>();

  const existingMatches = await ItemMatch.find({
    $or: [{ lostItemId: source._id }, { foundItemId: source._id }],
  })
    .select('_id lostItemId foundItemId status')
    .lean<ExistingMatchSummary[]>();

  const existingByPair = new Map<string, ExistingMatchSummary>();
  existingMatches.forEach((match) => {
    existingByPair.set(
      pairKey(match.lostItemId.toString(), match.foundItemId.toString()),
      match,
    );
  });

  const result = emptyResult();
  const sourceItem = toMatchableItem(source);
  const operations: Parameters<typeof ItemMatch.bulkWrite>[0] = [];
  const evaluatedPairs = new Set<string>();
  const now = new Date();

  // All mutations are collected and flushed in ONE bulkWrite.

  for (const candidate of candidates) {
    result.considered += 1;

    const candidateItem = toMatchableItem(candidate);
    const lost =
      source.reportType === 'LOST' ? sourceItem : candidateItem;
    const found =
      source.reportType === 'FOUND' ? sourceItem : candidateItem;

    const key = pairKey(lost.id, found.id);
    evaluatedPairs.add(key);
    const existing = existingByPair.get(key);

    if (existing && !canRefreshMatch(existing.status)) {
      result.skipped += 1;
      continue;
    }

    const scored = scorePair(lost, found);

    if (!scored || scored.level === null) {
      if (existing) {
        operations.push({ deleteOne: { filter: { _id: existing._id } } });
        existingByPair.delete(key);
        result.removed += 1;
      }
      continue;
    }

    if (existing) {
      operations.push({
        updateOne: {
          filter: { _id: existing._id, status: 'SUGGESTED' },
          update: {
            $set: {
              score: scored.score,
              level: scored.level,
              breakdown: scored.breakdown,
              updatedAt: now,
            },
          },
        },
      });
      result.updated += 1;
      continue;
    }

    operations.push({
      insertOne: {
        document: {
          lostItemId: new Types.ObjectId(lost.id),
          foundItemId: new Types.ObjectId(found.id),
          score: scored.score,
          level: scored.level,
          breakdown: scored.breakdown,
          status: 'SUGGESTED',
          createdAt: now,
          updatedAt: now,
        },
      },
    });
    result.created += 1;
  }

  // Any previously suggested pair that fell out of the pre-filter (category,
  // date window, or non-OPEN status) is stale and must not survive a refresh.
  for (const [key, existing] of existingByPair) {
    if (existing.status !== 'SUGGESTED' || evaluatedPairs.has(key)) continue;
    operations.push({ deleteOne: { filter: { _id: existing._id } } });
    existingByPair.delete(key);
    result.removed += 1;
  }

  if (operations.length > 0) {
    try {
      await ItemMatch.bulkWrite(operations, { ordered: false });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        const writeErrors =
          (
            error as {
              writeErrors?: Array<{ code?: number; index?: number }>;
            }
          ).writeErrors ?? [];
        const duplicateCount = writeErrors.filter((entry) => entry.code === 11000).length;
        if (writeErrors.length > 0 && duplicateCount === writeErrors.length) {
          result.skipped += duplicateCount;
          result.created = Math.max(0, result.created - duplicateCount);
        } else {
          throw error;
        }
      } else {
        throw error;
      }
    }
  }

  if (result.created > 0 || result.updated > 0 || result.removed > 0) {
    invalidateDashboardCache();
  }

  return result;
}

// ---------------------------------------------------------------------------
// Concurrency-1 background matching queue
// ---------------------------------------------------------------------------

const pendingMatching: string[] = [];
let matchingQueueRunning = false;

function drainMatchingQueue(): void {
  if (matchingQueueRunning) return;
  const nextItemId = pendingMatching.shift();
  if (!nextItemId) return;

  matchingQueueRunning = true;
  void runMatchingFor(nextItemId)
    .catch((error) => {
      console.error('[campuscare] background matching failed', nextItemId, error);
    })
    .finally(() => {
      matchingQueueRunning = false;
      if (pendingMatching.length > 0) {
        setImmediate(drainMatchingQueue);
      }
    });
}

/**
 * Runs matching after an item commit. Tests await it inline so deterministic
 * integration assertions see matches immediately; development/production
 * resolve immediately and process matching in a concurrency-1 background queue.
 */
export function enqueueMatching(itemId: string): Promise<void> {
  if (process.env.NODE_ENV === 'test') {
    return runMatchingFor(itemId)
      .then(() => undefined)
      .catch((error) => {
        console.error('[campuscare] background matching failed', itemId, error);
      });
  }

  pendingMatching.push(itemId);
  if (!matchingQueueRunning) {
    setImmediate(drainMatchingQueue);
  }
  return Promise.resolve();
}
