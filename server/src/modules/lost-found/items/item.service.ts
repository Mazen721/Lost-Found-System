import { Types, type FilterQuery } from 'mongoose';
import type { ItemStatus, Role } from '../../../config/constants';
import type { ImageAsset } from '../../../shared/schemas/image.schema';
import { assertItemTransition } from '../../../shared/state-machines/item.sm';
import { logActivity } from '../../../shared/services/activityLog.service';
import { nextNumber } from '../../../shared/services/counter.service';
import { ApiError } from '../../../shared/utils/ApiError';
import { paginate, parsePagination } from '../../../shared/utils/paginate';
import { withTransaction } from '../../../shared/utils/withTransaction';
import { invalidateDashboardCache } from '../../dashboard/dashboard.service';
import { Location } from '../../locations/location.model';
import { getPostingSettings } from '../../moderation/moderation.service';
import { ClaimRequest } from '../claims/claimRequest.model';
import { canonicalColorGroup, normalizeText } from '../matches/matching-text';
import { enqueueMatching } from '../matches/matching.runner';
import { ItemMatch } from '../matches/itemMatch.model';
import {
  buildSearchText,
  LostFoundItem,
  type ILostFoundItem,
} from './lostFoundItem.model';
import {
  itemValueFields,
  toPublicItem,
  VALUE_FIELDS_SELECT,
  type ItemValueFields,
  type ProjectableItem,
  type PublicItem,
} from './item.projection';
import { estimateItemValue } from './item-value';
import type {
  AdjustItemValueInput,
  CreateItemInput,
  ListItemsQuery,
  UpdateItemInput,
} from './item.validation';

export interface ItemActor {
  id: string;
  role: Role;
}

/** Value data (spec 008) exists for staff roles only — never students. */
export function isStaffRole(role: Role): boolean {
  return role === 'LOST_FOUND_MANAGER' || role === 'SUPER_ADMIN';
}

interface PopulatedReporter {
  _id: Types.ObjectId;
  name: string;
  nameAr?: string;
  email?: string;
  department?: string;
  departmentAr?: string;
  role?: Role;
}

interface PopulatedItem extends ProjectableItem {
  privateIdentificationDetails?: string;
  reporterId?: Types.ObjectId | PopulatedReporter | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface SerializedItem extends PublicItem, Partial<ItemValueFields> {
  privateIdentificationDetails?: string;
  reporter?: {
    id: string;
    name: string;
    nameAr?: string;
    email?: string;
    department?: string;
    departmentAr?: string;
    role?: Role;
  } | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const LOCATION_POPULATION = {
  path: 'locationId',
  select: 'buildingName buildingNameAr floor floorAr room roomAr locationType',
};

const REPORTER_POPULATION = {
  path: 'reporterId',
  select: 'name nameAr email department departmentAr role',
};

export const BROWSE_ACTIVE_STATUSES: ItemStatus[] = [
  'OPEN',
  'MATCH_CONFIRMED',
  'CLAIM_UNDER_REVIEW',
];

export const ARCHIVED_ITEM_STATUSES: ItemStatus[] = [
  'APPROVED_FOR_HANDOVER',
  'RETURNED',
  'CLOSED',
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function objectIdOf(
  value: Types.ObjectId | { _id: Types.ObjectId } | null | undefined,
): string | undefined {
  if (!value) return undefined;
  if (value instanceof Types.ObjectId) return value.toString();
  return value._id.toString();
}

function serializeItem(
  item: PopulatedItem,
  includePrivate: boolean,
  includeValue = false,
): SerializedItem {
  const publicItem = toPublicItem(item);
  // Value fields are a separate gate from the private view: the item's
  // own reporter (a student) gets private details but never the value.
  const valueFields = includeValue ? itemValueFields(item) : {};

  if (!includePrivate) {
    return { ...publicItem, ...valueFields };
  }

  const reporter =
    item.reporterId && !(item.reporterId instanceof Types.ObjectId)
      ? {
          id: item.reporterId._id.toString(),
          name: item.reporterId.name,
          nameAr: item.reporterId.nameAr,
          email: item.reporterId.email,
          department: item.reporterId.department,
          departmentAr: item.reporterId.departmentAr,
          role: item.reporterId.role,
        }
      : null;

  return {
    ...publicItem,
    ...valueFields,
    privateIdentificationDetails: item.privateIdentificationDetails,
    reporter,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

async function loadItem(
  id: string,
  includePrivate: boolean,
  includeValue = false,
): Promise<PopulatedItem> {
  const query = LostFoundItem.findById(id).populate(LOCATION_POPULATION);

  if (includePrivate) {
    query.populate(REPORTER_POPULATION).select('+privateIdentificationDetails');
  }
  if (includeValue) {
    query.select(VALUE_FIELDS_SELECT);
  }

  const item = await query.lean<PopulatedItem | null>();

  if (!item) {
    throw ApiError.notFound('Lost and found item not found', 'itemNotFound');
  }

  return item;
}

async function requireActiveLocation(locationId: string): Promise<void> {
  const location = await Location.findOne({
    _id: locationId,
    isActive: true,
  })
    .select('_id')
    .lean();

  if (!location) {
    throw ApiError.badRequest('Select an active campus location', 'activeLocationRequired');
  }
}

export async function createItem(
  actor: ItemActor,
  input: CreateItemInput,
  images: ImageAsset[],
): Promise<SerializedItem> {
  await requireActiveLocation(input.locationId);

  // Spec 012: STUDENT/EMPLOYEE reports wait for SUPER_ADMIN approval
  // when auto-publish is off. Staff reports (the manager's own) always
  // publish immediately, in both modes.
  const isStudentReporter =
    actor.role === 'STUDENT' || actor.role === 'EMPLOYEE';
  let publicationStatus: 'PUBLISHED' | 'PENDING_APPROVAL' = 'PUBLISHED';
  if (isStudentReporter) {
    const settings = await getPostingSettings();
    if (!settings.autoPublishStudentReports) {
      publicationStatus = 'PENDING_APPROVAL';
    }
  }

  const estimate = estimateItemValue({
    category: input.category,
    brand: input.brand,
    title: input.itemTitle,
    description: input.description,
  });
  const created = await withTransaction(async (session) => {
    const reportNumber = await nextNumber('LF', session);
    const [item] = await LostFoundItem.create(
      [
        {
          reportNumber,
          reportType: input.reportType,
          itemTitle: input.itemTitle,
          description: input.description,
          searchText: buildSearchText(input.itemTitle, input.description),
          privateIdentificationDetails: input.privateIdentificationDetails,
          category: input.category,
          color: input.color,
          colorGroup: canonicalColorGroup(input.color),
          brand: input.brand,
          locationId: input.locationId,
          locationDetails: input.locationDetails,
          occurrenceDate: input.occurrenceDate,
          images,
          reporterId: actor.id,
          status: 'OPEN',
          publicationStatus,
          estimatedValueEGP: estimate.valueEGP,
          valueSource: 'AUTO',
        },
      ],
      { session },
    );

    if (!item) {
      throw new Error('Unable to create the lost and found item');
    }

    await logActivity(
      {
        actorId: actor.id,
        action: 'ITEM_REPORTED',
        entityType: 'LostFoundItem',
        entityId: item._id,
        description: `Reported ${input.reportType.toLowerCase()} item ${reportNumber} — ${input.itemTitle}`,
        descriptionKey: 'itemReported',
        params: { reportType: input.reportType, code: reportNumber, title: input.itemTitle },
        metadata: {
          reportType: input.reportType,
          category: input.category,
          locationId: input.locationId,
          images: images.length,
          publicationStatus,
        },
      },
      session,
    );

    return item;
  });

  invalidateDashboardCache();
  // Spec 012: an item waiting for publication approval must never produce
  // match suggestions — matching is enqueued on approval instead.
  if (publicationStatus === 'PUBLISHED') {
    await enqueueMatching(created._id.toString());
  }

  const includeValue = isStaffRole(actor.role);
  return serializeItem(
    await loadItem(created._id.toString(), true, includeValue),
    true,
    includeValue,
  );
}

export async function listItems(
  actor: ItemActor,
  query: ListItemsQuery,
): Promise<{
  data: SerializedItem[];
  page: number;
  limit: number;
  total: number;
}> {
  const { page, limit } = parsePagination(query);
  const filter: FilterQuery<ILostFoundItem> = {};
  const isStaff = isStaffRole(actor.role);

  if (query.mine) {
    filter.reporterId = new Types.ObjectId(actor.id);
  } else {
    // Spec 012: every non-"mine" list (browse, search, staff registries)
    // shows published items only. The $nin form also keeps legacy
    // documents that predate the field (they are published).
    filter.publicationStatus = { $nin: ['PENDING_APPROVAL', 'REJECTED'] };
  }

  const restrictedBrowse = !isStaff && !query.mine;

  if (restrictedBrowse) {
    if (query.scope === 'archived') {
      throw ApiError.forbidden(
        'Only Lost & Found Managers can view archived items',
        'managerArchivedOnly',
      );
    }
    if (query.status && !BROWSE_ACTIVE_STATUSES.includes(query.status)) {
      throw ApiError.forbidden(
        'Archived and closed items are not available for public browsing',
        'archivedItemsForbidden',
      );
    }
  }

  if (query.scope === 'archived') {
    if (!isStaff && !query.mine) {
      throw ApiError.forbidden(
        'Only Lost & Found Managers can view archived items',
        'managerArchivedOnly',
      );
    }
    if (query.status) {
      filter.status = query.status;
    } else {
      filter.status = { $in: ARCHIVED_ITEM_STATUSES };
    }
  } else if (query.scope === 'active') {
    if (query.status && BROWSE_ACTIVE_STATUSES.includes(query.status)) {
      filter.status = query.status;
    } else {
      filter.status = { $in: BROWSE_ACTIVE_STATUSES };
    }
  } else if (query.status) {
    filter.status = query.status;
  } else if (restrictedBrowse) {
    // Default browsing and scope=all never expose archived/closed statuses
    // to non-staff callers.
    filter.status = { $in: BROWSE_ACTIVE_STATUSES };
  }

  if (query.reportType) filter.reportType = query.reportType;
  if (query.category) filter.category = query.category;
  if (query.locationId) filter.locationId = query.locationId;

  if (query.building) {
    const buildingPattern = new RegExp(escapeRegExp(query.building), 'i');
    const locationIds = await Location.find({
      $or: [{ buildingName: buildingPattern }, { buildingNameAr: buildingPattern }],
    }).distinct('_id');
    filter.locationId = { $in: locationIds };
  }

  if (query.color) {
    // Spec 010: match the canonical color group, so «فضي», «سيلفر» and
    // "Silver" all hit the same items. A query with no usable tokens
    // canonicalizes to null — keep the legacy substring match there.
    const colorGroup = canonicalColorGroup(query.color);
    if (colorGroup) {
      filter.colorGroup = colorGroup;
    } else {
      filter.color = new RegExp(escapeRegExp(query.color), 'i');
    }
  }

  if (query.brand) {
    filter.brand = new RegExp(escapeRegExp(query.brand), 'i');
  }

  if (query.q) {
    const normalizedQuery = normalizeText(query.q);
    const reportNumberPattern = new RegExp(
      `^${escapeRegExp(query.q.trim())}`,
      'i',
    );
    const normalizedPattern = normalizedQuery
      ? new RegExp(escapeRegExp(normalizedQuery), 'i')
      : null;
    const rawPattern = new RegExp(escapeRegExp(query.q), 'i');
    filter.$or = [
      { reportNumber: reportNumberPattern },
      ...(normalizedPattern
        ? [
            { searchText: normalizedPattern },
            { itemTitle: rawPattern },
            { itemTitleAr: rawPattern },
            { description: rawPattern },
            { descriptionAr: rawPattern },
          ]
        : [
            { itemTitle: rawPattern },
            { itemTitleAr: rawPattern },
            { description: rawPattern },
            { descriptionAr: rawPattern },
          ]),
    ];
  }

  if (query.from || query.to) {
    const occurrenceDate: Record<string, Date> = {};
    if (query.from) occurrenceDate.$gte = query.from;
    if (query.to) occurrenceDate.$lt = inclusiveDayEnd(query.to);
    filter.occurrenceDate = occurrenceDate;
  }

  const includeValue = isStaffRole(actor.role);
  const findQuery = LostFoundItem.find(filter).populate(LOCATION_POPULATION);
  if (includeValue) {
    findQuery.select(VALUE_FIELDS_SELECT);
  }

  const [documents, total] = await Promise.all([
    findQuery
      .sort({ occurrenceDate: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<PopulatedItem[]>(),
    LostFoundItem.countDocuments(filter),
  ]);

  return paginate(
    documents.map((document) =>
      includeValue ? serializeItem(document, false, true) : toPublicItem(document),
    ),
    page,
    limit,
    total,
  );
}

/** A date-only upper bound includes the whole selected day. */
function inclusiveDayEnd(value: Date): Date {
  const isMidnight =
    value.getUTCHours() === 0 &&
    value.getUTCMinutes() === 0 &&
    value.getUTCSeconds() === 0 &&
    value.getUTCMilliseconds() === 0;

  if (!isMidnight) return value;

  const next = new Date(value);
  next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

/**
 * Spec 012 visibility gate: an unpublished item exists only for its
 * reporter and for the SUPER_ADMIN (moderation). Everyone else — the
 * Lost & Found Manager included — gets a plain 404, exactly as if the
 * item did not exist.
 */
function assertItemVisible(actor: ItemActor, item: PopulatedItem): void {
  const publicationStatus = item.publicationStatus ?? 'PUBLISHED';
  if (publicationStatus === 'PUBLISHED') return;

  const reporterId = objectIdOf(item.reporterId);
  if (reporterId === actor.id || actor.role === 'SUPER_ADMIN') return;

  throw ApiError.notFound('Lost and found item not found', 'itemNotFound');
}

export async function getItem(
  actor: ItemActor,
  id: string,
): Promise<SerializedItem> {
  const includeValue = isStaffRole(actor.role);
  // DB-16: fetch only the minimal public document first (select:false keeps
  // private details/value out, and no reporter populate is issued).
  const publicItem = await loadItem(id, false, false);
  // Spec 012: unpublished items 404 for everyone but reporter/SUPER_ADMIN.
  assertItemVisible(actor, publicItem);
  const reporterId = objectIdOf(publicItem.reporterId);
  const isReporter = reporterId === actor.id;
  const isPrivileged = isReporter || includeValue;

  if (
    !isPrivileged &&
    (publicItem.status === 'APPROVED_FOR_HANDOVER' ||
      publicItem.status === 'RETURNED' ||
      publicItem.status === 'CLOSED')
  ) {
    const hasClaim = await ClaimRequest.exists({
      itemId: publicItem._id,
      claimantId: new Types.ObjectId(actor.id),
    });
    if (!hasClaim) {
      throw ApiError.forbidden(
        'You do not have access to archived or closed items',
        'itemAccessForbidden',
      );
    }
  }

  if (!isPrivileged) {
    return serializeItem(publicItem, false, false);
  }

  const fullItem = await loadItem(id, true, includeValue);
  return serializeItem(fullItem, true, includeValue);
}

export async function updateItem(
  actor: ItemActor,
  id: string,
  input: UpdateItemInput,
): Promise<SerializedItem> {
  const item = await LostFoundItem.findById(id).select(
    '+privateIdentificationDetails +estimatedValueEGP +valueSource',
  );

  if (!item) {
    throw ApiError.notFound('Lost and found item not found', 'itemNotFound');
  }

  // Spec 012: unpublished items are editable only by their reporter (and
  // visible to the SUPER_ADMIN); everyone else gets a 404.
  if (
    item.publicationStatus !== 'PUBLISHED' &&
    item.reporterId.toString() !== actor.id &&
    actor.role !== 'SUPER_ADMIN'
  ) {
    throw ApiError.notFound('Lost and found item not found', 'itemNotFound');
  }

  // The estimator's whole input set is editable; remember whether this
  // edit changes any of it (spec 008 re-estimation rule, applied below).
  const valueInputChanged =
    (input.itemTitle !== undefined && input.itemTitle !== item.itemTitle) ||
    (input.description !== undefined && input.description !== item.description) ||
    (input.category !== undefined && input.category !== item.category) ||
    ('brand' in input && (input.brand ?? undefined) !== (item.brand ?? undefined));

  const matchingInputChanged =
    (input.itemTitle !== undefined && input.itemTitle !== item.itemTitle) ||
    (input.description !== undefined && input.description !== item.description) ||
    (input.category !== undefined && input.category !== item.category) ||
    ('color' in input && (input.color ?? undefined) !== (item.color ?? undefined)) ||
    ('brand' in input && (input.brand ?? undefined) !== (item.brand ?? undefined)) ||
    (input.locationId !== undefined &&
      input.locationId !== item.locationId.toString()) ||
    (input.occurrenceDate !== undefined &&
      input.occurrenceDate.getTime() !== item.occurrenceDate.getTime());

  const isReporter = item.reporterId.toString() === actor.id;
  const isManager =
    actor.role === 'LOST_FOUND_MANAGER' || actor.role === 'SUPER_ADMIN';

  if (!isReporter && !isManager) {
    throw ApiError.forbidden('You cannot edit this lost and found item', 'itemEditForbidden');
  }

  const fieldChanges = Object.entries(input).filter(
    ([key, value]) => key !== 'status' && value !== undefined,
  );
  const hasFieldChanges = fieldChanges.length > 0;

  if (hasFieldChanges) {
    if (isReporter && !isManager && item.status !== 'OPEN') {
      throw ApiError.forbidden('Only open reports can be edited', 'openReportsEditOnly');
    }

    if (isManager && (item.status === 'RETURNED' || item.status === 'CLOSED')) {
      throw ApiError.conflict(
        `Items with status ${item.status} cannot be edited`,
        'statusCannotBeEdited',
        { status: item.status },
      );
    }
  }

  if (input.status === 'CLOSED') {
    const activeClaims = await ClaimRequest.find({
      itemId: item._id,
      status: { $in: ['PENDING_REVIEW', 'UNDER_VERIFICATION', 'APPROVED'] },
    })
      .select('status')
      .lean();

    if (activeClaims.some((claim) => claim.status === 'APPROVED')) {
      throw ApiError.conflict(
        'Items with an approved claim cannot be closed',
        'cannotCloseItemWithApprovedClaim',
      );
    }
    if (activeClaims.length > 0) {
      throw ApiError.conflict(
        'Items with active claims cannot be closed',
        'cannotCloseItemWithActiveClaims',
      );
    }

    if (isReporter && !isManager) {
      if (item.reportType !== 'LOST') {
        throw ApiError.forbidden(
          'Only the reporter of a LOST report can close it',
          'lostReportCloseOnly',
        );
      }
      assertItemTransition(item.status, 'CLOSED', 'REPORTER');
    } else {
      assertItemTransition(item.status, 'CLOSED', 'LOST_FOUND_MANAGER');
    }

    item.status = 'CLOSED';
  }

  if (input.locationId !== undefined) {
    await requireActiveLocation(input.locationId);
  }

  if (input.itemTitle !== undefined) {
    item.itemTitle = input.itemTitle;
    item.itemTitleAr = undefined;
  }
  if (input.description !== undefined) {
    item.description = input.description;
    item.descriptionAr = undefined;
  }
  if (input.privateIdentificationDetails !== undefined) {
    item.privateIdentificationDetails = input.privateIdentificationDetails;
  }
  if (input.category !== undefined) item.category = input.category;
  if ('color' in input) {
    item.color = input.color;
    item.colorAr = undefined;
    item.colorGroup = canonicalColorGroup(input.color ?? undefined);
  }
  if ('brand' in input) {
    item.brand = input.brand;
    item.brandAr = undefined;
  }
  if (input.locationId !== undefined) item.locationId = new Types.ObjectId(input.locationId);
  if (input.locationDetails !== undefined) {
    item.locationDetails = input.locationDetails;
    item.locationDetailsAr = undefined;
  }
  if (input.occurrenceDate !== undefined) item.occurrenceDate = input.occurrenceDate;

  // Recompute an AUTO estimate when its inputs were edited; a manual
  // ADJUSTED value is never overwritten by the estimator.
  if (valueInputChanged && item.valueSource !== 'ADJUSTED') {
    item.estimatedValueEGP = estimateItemValue({
      category: item.category,
      brand: item.brand,
      title: item.itemTitle,
      description: item.description,
    }).valueEGP;
    item.valueSource = 'AUTO';
  }

  item.searchText = buildSearchText(
    item.itemTitle,
    item.itemTitleAr,
    item.description,
    item.descriptionAr,
  );

  await item.save();

  if (item.status !== 'OPEN') {
    await ItemMatch.deleteMany({
      status: 'SUGGESTED',
      $or: [{ lostItemId: item._id }, { foundItemId: item._id }],
    });
  } else if (
    matchingInputChanged &&
    item.publicationStatus !== 'PENDING_APPROVAL' &&
    item.publicationStatus !== 'REJECTED'
  ) {
    await enqueueMatching(item._id.toString());
  }

  const closed = input.status === 'CLOSED';
  await logActivity({
    actorId: actor.id,
    action: closed ? 'ITEM_CLOSED' : 'ITEM_UPDATED',
    entityType: 'LostFoundItem',
    entityId: item._id,
    description: closed
      ? `Closed lost and found item ${item.reportNumber}`
      : `Updated lost and found item ${item.reportNumber}`,
    descriptionKey: closed ? 'itemClosed' : 'itemUpdated',
    params: { code: item.reportNumber, title: item.itemTitle },
    metadata: {
      status: item.status,
      fields: fieldChanges.map(([key]) => key),
    },
  });

  invalidateDashboardCache();

  return getItem(actor, id);
}

/**
 * Staff manual adjustment of an item's estimated value (spec 008). The
 * route is staff-only; the service assumes the caller enforced the role.
 * The activity-log description stays value-free on purpose: log
 * descriptions feed the AI-insights pipeline, while the value itself is
 * recorded only in params/metadata of the SUPER_ADMIN-only log surface.
 */
export async function adjustItemValue(
  actor: ItemActor,
  id: string,
  input: AdjustItemValueInput,
): Promise<SerializedItem> {
  const item = await LostFoundItem.findById(id).select(VALUE_FIELDS_SELECT);

  if (!item) {
    throw ApiError.notFound('Lost and found item not found', 'itemNotFound');
  }

  const previousValueEGP = item.estimatedValueEGP ?? null;
  const previousSource = item.valueSource ?? null;

  item.estimatedValueEGP = input.valueEGP;
  item.valueSource = 'ADJUSTED';
  item.valueAdjustedBy = new Types.ObjectId(actor.id);
  item.valueAdjustedAt = new Date();
  await item.save();

  await logActivity({
    actorId: actor.id,
    action: 'ITEM_VALUE_ADJUSTED',
    entityType: 'LostFoundItem',
    entityId: item._id,
    description: `Adjusted estimated value for item ${item.reportNumber}`,
    descriptionKey: 'itemValueAdjusted',
    params: { code: item.reportNumber, value: input.valueEGP },
    metadata: {
      previousValueEGP,
      newValueEGP: input.valueEGP,
      previousSource,
    },
  });

  invalidateDashboardCache();

  return getItem(actor, id);
}
