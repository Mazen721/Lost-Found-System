import { Types, type ClientSession, type FilterQuery } from 'mongoose';
import type { MatchLevel, MatchStatus, Role } from '../../../config/constants';
import { logActivity } from '../../../shared/services/activityLog.service';
import { notify } from '../../../shared/services/notification.service';
import { assertItemTransition } from '../../../shared/state-machines/item.sm';
import { ApiError } from '../../../shared/utils/ApiError';
import { paginate, parsePagination } from '../../../shared/utils/paginate';
import { withTransaction } from '../../../shared/utils/withTransaction';
import { User } from '../../auth/user.model';
import { invalidateDashboardCache } from '../../dashboard/dashboard.service';
import { LostFoundItem } from '../items/lostFoundItem.model';
import {
  itemValueFields,
  toPublicItem,
  type ItemValueFields,
  type ProjectableItem,
  type PublicItem,
} from '../items/item.projection';
import { ItemMatch, type IItemMatch, type MatchBreakdown } from './itemMatch.model';
import type {
  ListMatchesQuery,
  ReviewMatchInput,
} from './match.validation';

export interface MatchActor {
  id: string;
  role: Role;
}

interface PopulatedReviewer {
  _id: Types.ObjectId;
  name: string;
  role?: Role;
}

interface PopulatedMatch {
  _id: Types.ObjectId;
  lostItemId?: ProjectableItem | null;
  foundItemId?: ProjectableItem | null;
  score: number;
  level: MatchLevel;
  breakdown: MatchBreakdown;
  status: MatchStatus;
  reviewedBy?: Types.ObjectId | PopulatedReviewer | null;
  reviewedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Embedded match items carry the staff-only value fields (spec 008).
 * This is safe only because match.routes.ts gates the whole module to
 * LOST_FOUND_MANAGER / SUPER_ADMIN — do not reuse this serializer on any
 * student-reachable surface.
 */
export interface MatchItem extends PublicItem, ItemValueFields {}

export interface SerializedMatch {
  id: string;
  score: number;
  level: MatchLevel;
  status: MatchStatus;
  breakdown: MatchBreakdown;
  lostItem: MatchItem | null;
  foundItem: MatchItem | null;
  reviewedBy: { id: string; name: string; role?: Role } | null;
  reviewedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

// Staff-only module: the select also opts into the select:false value
// fields (spec 008). This const is local to this staff-gated module.
const PUBLIC_ITEM_SELECT =
  'reportNumber reportType itemTitle itemTitleAr description descriptionAr category color colorAr brand brandAr locationDetails locationDetailsAr occurrenceDate images status locationId +estimatedValueEGP +valueSource +valueAdjustedBy +valueAdjustedAt';

// DB-08: list endpoints embed only the summary fields, never the 4000-char
// free-text descriptions.
const LIST_PUBLIC_ITEM_SELECT =
  'reportNumber reportType itemTitle itemTitleAr category color colorAr brand brandAr locationDetails locationDetailsAr occurrenceDate images status locationId +estimatedValueEGP +valueSource +valueAdjustedBy +valueAdjustedAt';

const LOCATION_POPULATE = {
  path: 'locationId',
  select: 'buildingName buildingNameAr floor floorAr room roomAr locationType',
};

const LOST_ITEM_POPULATE = {
  path: 'lostItemId',
  select: PUBLIC_ITEM_SELECT,
  populate: LOCATION_POPULATE,
};

const FOUND_ITEM_POPULATE = {
  path: 'foundItemId',
  select: PUBLIC_ITEM_SELECT,
  populate: LOCATION_POPULATE,
};

const LIST_LOST_ITEM_POPULATE = {
  path: 'lostItemId',
  select: LIST_PUBLIC_ITEM_SELECT,
  populate: LOCATION_POPULATE,
};

const LIST_FOUND_ITEM_POPULATE = {
  path: 'foundItemId',
  select: LIST_PUBLIC_ITEM_SELECT,
  populate: LOCATION_POPULATE,
};

const REVIEWER_POPULATE = {
  path: 'reviewedBy',
  select: 'name role',
};

function isProjectableItem(value: unknown): value is ProjectableItem {
  return (
    typeof value === 'object' &&
    value !== null &&
    '_id' in value &&
    'reportNumber' in value &&
    'status' in value
  );
}

function isPopulatedReviewer(value: unknown): value is PopulatedReviewer {
  return (
    typeof value === 'object' &&
    value !== null &&
    '_id' in value &&
    'name' in value
  );
}

function serializeMatch(doc: PopulatedMatch): SerializedMatch {
  const reviewer = isPopulatedReviewer(doc.reviewedBy)
    ? {
        id: doc.reviewedBy._id.toString(),
        name: doc.reviewedBy.name,
        role: doc.reviewedBy.role,
      }
    : null;

  return {
    id: doc._id.toString(),
    score: doc.score,
    level: doc.level,
    status: doc.status,
    breakdown: doc.breakdown,
    lostItem: isProjectableItem(doc.lostItemId)
      ? { ...toPublicItem(doc.lostItemId), ...itemValueFields(doc.lostItemId) }
      : null,
    foundItem: isProjectableItem(doc.foundItemId)
      ? { ...toPublicItem(doc.foundItemId), ...itemValueFields(doc.foundItemId) }
      : null,
    reviewedBy: reviewer,
    reviewedAt: doc.reviewedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

async function loadMatchById(
  id: string,
  session?: ClientSession,
): Promise<SerializedMatch> {
  const query = ItemMatch.findById(id)
    .populate(LOST_ITEM_POPULATE)
    .populate(FOUND_ITEM_POPULATE)
    .populate(REVIEWER_POPULATE);

  if (session) {
    query.session(session);
  }

  const doc = await query.lean<PopulatedMatch | null>();

  if (!doc) {
    throw ApiError.notFound('Match suggestion not found', 'matchNotFound');
  }

  return serializeMatch(doc);
}

export async function listMatches(
  query: ListMatchesQuery,
): Promise<{
  data: SerializedMatch[];
  page: number;
  limit: number;
  total: number;
}> {
  const { page, limit } = parsePagination(query);
  const filter: FilterQuery<IItemMatch> = {};

  if (query.status) {
    filter.status = query.status;
  }

  if (query.itemId) {
    const itemId = new Types.ObjectId(query.itemId);
    filter.$or = [{ lostItemId: itemId }, { foundItemId: itemId }];
  }

  const [documents, total] = await Promise.all([
    ItemMatch.find(filter)
      .populate(LIST_LOST_ITEM_POPULATE)
      .populate(LIST_FOUND_ITEM_POPULATE)
      .populate(REVIEWER_POPULATE)
      .sort({ score: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<PopulatedMatch[]>(),
    ItemMatch.countDocuments(filter),
  ]);

  return paginate(documents.map(serializeMatch), page, limit, total);
}

async function dismissMatch(
  actor: MatchActor,
  id: string,
): Promise<SerializedMatch> {
  const match = await ItemMatch.findOneAndUpdate(
    { _id: id, status: 'SUGGESTED' },
    {
      $set: {
        status: 'DISMISSED',
        reviewedBy: new Types.ObjectId(actor.id),
        reviewedAt: new Date(),
      },
    },
    { new: true },
  );

  if (!match) {
    const existing = await ItemMatch.findById(id).select('_id status').lean();
    if (!existing) {
      throw ApiError.notFound('Match suggestion not found', 'matchNotFound');
    }
    throw ApiError.conflict('Only suggested matches can be reviewed', 'suggestedMatchesOnlyReview');
  }

  await logActivity({
    actorId: actor.id,
    action: 'MATCH_DISMISSED',
    entityType: 'ItemMatch',
    entityId: match._id,
    description: 'Dismissed a lost and found match suggestion',
    descriptionKey: 'matchDismissed',
    metadata: { lostItemId: match.lostItemId.toString(), foundItemId: match.foundItemId.toString() },
  });

  invalidateDashboardCache();
  return loadMatchById(id);
}

async function confirmMatch(
  actor: MatchActor,
  id: string,
): Promise<SerializedMatch> {
  const result = await withTransaction(async (session) => {
    const match = await ItemMatch.findById(id).session(session);

    if (!match) {
      throw ApiError.notFound('Match suggestion not found', 'matchNotFound');
    }

    if (match.status !== 'SUGGESTED') {
      throw ApiError.conflict('Only suggested matches can be reviewed', 'suggestedMatchesOnlyReview');
    }

    const [lost, found] = await Promise.all([
      LostFoundItem.findById(match.lostItemId).session(session),
      LostFoundItem.findById(match.foundItemId).session(session),
    ]);

    if (!lost || !found) {
      throw ApiError.notFound('One of the matched items no longer exists', 'matchedItemMissing');
    }

    assertItemTransition(lost.status, 'MATCH_CONFIRMED', 'LOST_FOUND_MANAGER');
    assertItemTransition(found.status, 'MATCH_CONFIRMED', 'LOST_FOUND_MANAGER');

    const updatedMatch = await ItemMatch.findOneAndUpdate(
      { _id: match._id, status: 'SUGGESTED' },
      {
        $set: {
          status: 'CONFIRMED',
          reviewedBy: new Types.ObjectId(actor.id),
          reviewedAt: new Date(),
        },
      },
      { new: true, session },
    );
    if (!updatedMatch) {
      throw ApiError.conflict(
        'Only suggested matches can be reviewed',
        'suggestedMatchesOnlyReview',
      );
    }

    lost.status = 'MATCH_CONFIRMED';
    found.status = 'MATCH_CONFIRMED';
    await lost.save({ session });
    await found.save({ session });

    const lostReporter = await User.findById(lost.reporterId)
      .select('role')
      .session(session)
      .lean();
    const reporterIsStaff =
      lostReporter?.role === 'LOST_FOUND_MANAGER' ||
      lostReporter?.role === 'SUPER_ADMIN';
    const linkUrl = reporterIsStaff
      ? `/lost-found/items/${found._id.toString()}`
      : `/lost-found/claims/new?itemId=${found._id.toString()}&linkedLostItemId=${lost._id.toString()}`;

    await notify(
      [lost.reporterId],
      {
        type: 'MATCH_CONFIRMED',
        title: 'Possible match confirmed',
        message: `A found item matching your lost report ${lost.reportNumber} was confirmed. Submit a claim to verify ownership.`,
        titleKey: 'matchConfirmed',
        messageKey: 'matchConfirmedMsg',
        params: { code: lost.reportNumber },
        relatedEntityType: 'ItemMatch',
        relatedEntityId: match._id,
        linkUrl,
      },
      session,
    );

    await logActivity(
      {
        actorId: actor.id,
        action: 'MATCH_CONFIRMED',
        entityType: 'ItemMatch',
        entityId: match._id,
        description: `Confirmed match between ${lost.reportNumber} and ${found.reportNumber}`,
        descriptionKey: 'matchConfirmed',
        params: { lostCode: lost.reportNumber, foundCode: found.reportNumber },
        metadata: {
          lostItemId: lost._id.toString(),
          foundItemId: found._id.toString(),
          score: match.score,
          level: match.level,
        },
      },
      session,
    );

    return loadMatchById(id, session);
  });

  invalidateDashboardCache();
  return result;
}

export async function reviewMatch(
  actor: MatchActor,
  id: string,
  input: ReviewMatchInput,
): Promise<SerializedMatch> {
  return input.action === 'DISMISS'
    ? dismissMatch(actor, id)
    : confirmMatch(actor, id);
}
