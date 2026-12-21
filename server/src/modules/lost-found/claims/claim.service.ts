import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  Types,
  type ClientSession,
  type FilterQuery,
  type HydratedDocument,
} from 'mongoose';
import type { ClaimStatus, ItemStatus, Role } from '../../../config/constants';
import { env } from '../../../config/env';
import { nextNumber } from '../../../shared/services/counter.service';
import { logActivity } from '../../../shared/services/activityLog.service';
import { notify } from '../../../shared/services/notification.service';
import {
  getSignedEvidenceUrl,
  resolvePrivateUploadPath,
} from '../../../shared/services/upload.service';
import { Notification } from '../../../shared/models/Notification.model';
import type { ImageAsset } from '../../../shared/schemas/image.schema';
import { assertClaimTransition } from '../../../shared/state-machines/claim.sm';
import { assertItemTransition } from '../../../shared/state-machines/item.sm';
import { ApiError } from '../../../shared/utils/ApiError';
import { paginate, parsePagination } from '../../../shared/utils/paginate';
import { withTransactionRetry } from '../../../shared/utils/withTransactionRetry';
import { invalidateDashboardCache } from '../../dashboard/dashboard.service';
import { User } from '../../auth/user.model';
import {
  LostFoundItem,
  type ILostFoundItem,
} from '../items/lostFoundItem.model';
import { ItemMatch } from '../matches/itemMatch.model';
import {
  itemValueFields,
  toPublicItem,
  VALUE_FIELDS_SELECT,
  type ItemValueFields,
  type ProjectableItem,
  type PublicItem,
} from '../items/item.projection';
import { ClaimRequest, type IClaimRequest } from './claimRequest.model';
import type {
  CreateClaimInput,
  HandoverClaimInput,
  ListClaimsQuery,
  ReviewClaimInput,
} from './claim.validation';

export interface ClaimActor {
  id: string;
  role: Role;
}

type ClaimDocument = HydratedDocument<IClaimRequest>;
type ItemDocument = HydratedDocument<ILostFoundItem>;

interface PopulatedPerson {
  _id: Types.ObjectId;
  name: string;
  nameAr?: string;
  email?: string;
  department?: string;
  departmentAr?: string;
  role?: Role;
}

interface PopulatedHandover {
  receivedByName?: string;
  receivedByNameAr?: string;
  handedOverBy?: Types.ObjectId | PopulatedPerson | null;
  notes?: string;
  notesAr?: string;
  handedOverAt?: Date;
}

interface PopulatedClaim {
  _id: Types.ObjectId;
  claimNumber: string;
  itemId?: (ProjectableItem & { privateIdentificationDetails?: string }) | null;
  linkedLostItemId?: ProjectableItem | null;
  claimantId?: Types.ObjectId | PopulatedPerson | null;
  claimDescription: string;
  claimDescriptionAr?: string;
  identifyingDetailsProvided: string;
  supportingEvidence?: ImageAsset[];
  status: ClaimStatus;
  verificationNotes?: string;
  verificationNotesAr?: string;
  rejectionReason?: string;
  rejectionReasonAr?: string;
  reviewedBy?: Types.ObjectId | PopulatedPerson | null;
  reviewedAt?: Date;
  handover?: PopulatedHandover;
  createdAt: Date;
  updatedAt: Date;
}

export interface ClaimItem extends PublicItem, Partial<ItemValueFields> {
  privateIdentificationDetails?: string;
}

export interface SerializedClaim {
  id: string;
  claimNumber: string;
  status: ClaimStatus;
  item: ClaimItem | null;
  linkedLostItem: ClaimItem | null;
  claimant: {
    id: string;
    name: string;
    nameAr?: string;
    email?: string;
    department?: string;
    departmentAr?: string;
    role?: Role;
  } | null;
  claimDescription: string;
  claimDescriptionAr?: string;
  identifyingDetailsProvided: string;
  supportingEvidence: Array<{ url: string }>;
  verificationNotes?: string;
  verificationNotesAr?: string;
  rejectionReason?: string;
  rejectionReasonAr?: string;
  reviewedBy: { id: string; name: string; nameAr?: string; role?: Role } | null;
  reviewedAt?: Date;
  handover?: {
    receivedByName?: string;
    receivedByNameAr?: string;
    handedOverBy: { id: string; name: string; nameAr?: string } | null;
    notes?: string;
    notesAr?: string;
    handedOverAt?: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const CLAIMABLE_ITEM_STATUSES: readonly ItemStatus[] = [
  'OPEN',
  'MATCH_CONFIRMED',
  'CLAIM_UNDER_REVIEW',
];

const ACTIVE_CLAIM_STATUSES: readonly ClaimStatus[] = [
  'PENDING_REVIEW',
  'UNDER_VERIFICATION',
  'APPROVED',
];

const LINKABLE_LOST_STATUSES: readonly ItemStatus[] = ['OPEN', 'MATCH_CONFIRMED'];

export const EVIDENCE_URL_TTL_SECONDS = 15 * 60;
const EVIDENCE_URL_PREFIX = '/api/v1/lost-found/claims';
const LOCAL_PRIVATE_PREFIX = 'local-private:';

const PUBLIC_ITEM_SELECT =
  'reportNumber reportType itemTitle itemTitleAr description descriptionAr category color colorAr brand brandAr locationDetails locationDetailsAr occurrenceDate images status locationId';

const LIST_PUBLIC_ITEM_SELECT =
  'reportNumber reportType itemTitle itemTitleAr category color colorAr brand brandAr locationDetails locationDetailsAr occurrenceDate images status locationId';

// Staff-only (spec 008): the value fields are select:false on the item
// model, so they are fetched only under the manager populate — never add
// them to PUBLIC_ITEM_SELECT, which student claim views also use.
const MANAGER_ITEM_SELECT = `${PUBLIC_ITEM_SELECT} +privateIdentificationDetails ${VALUE_FIELDS_SELECT}`;
const LIST_MANAGER_ITEM_SELECT = `${LIST_PUBLIC_ITEM_SELECT} +privateIdentificationDetails ${VALUE_FIELDS_SELECT}`;

const LOCATION_POPULATE = {
  path: 'locationId',
  select: 'buildingName buildingNameAr floor floorAr room roomAr locationType',
};

function itemPopulate(path: string, includeManagerFields = false, compact = false) {
  const select = compact
    ? includeManagerFields
      ? LIST_MANAGER_ITEM_SELECT
      : LIST_PUBLIC_ITEM_SELECT
    : includeManagerFields
      ? MANAGER_ITEM_SELECT
      : PUBLIC_ITEM_SELECT;
  return {
    path,
    select,
    populate: LOCATION_POPULATE,
  };
}

function activeClaimKeyFor(itemId: Types.ObjectId | string, claimantId: Types.ObjectId | string): string {
  return `${itemId.toString()}:${claimantId.toString()}`;
}

function isActiveClaimDuplicate(error: unknown): boolean {
  const candidate = error as {
    code?: number;
    keyPattern?: Record<string, unknown>;
    keyValue?: Record<string, unknown>;
    message?: string;
  } | null;
  return Boolean(
    candidate &&
      candidate.code === 11_000 &&
      (candidate.keyPattern?.activeClaimKey ||
        candidate.keyValue?.activeClaimKey ||
        candidate.message?.includes('activeClaimKey') ||
        // Main's partial unique index (itemId, claimantId) on active claims.
        candidate.message?.includes('item_claimant_active_unique') ||
        (candidate.keyPattern?.itemId && candidate.keyPattern?.claimantId)),
  );
}

function signLocalEvidenceUrl(claimId: string, index: number): string {
  const exp = Math.floor(Date.now() / 1000) + EVIDENCE_URL_TTL_SECONDS;
  const signature = createHmac('sha256', env.JWT_SECRET)
    .update(`${claimId}:${index}:${exp}`)
    .digest('hex');
  return `${EVIDENCE_URL_PREFIX}/${claimId}/evidence/${index}?exp=${exp}&sig=${signature}`;
}

/**
 * Verifies a short-lived HMAC-SHA256 evidence URL signature using
 * timingSafeEqual. Missing, malformed, expired or forged signatures fail.
 */
export function verifyEvidenceAccessSignature(
  claimId: string,
  index: number | string,
  expRaw: string | undefined,
  sigRaw: string | undefined,
): boolean {
  if (!expRaw || !sigRaw || !/^\d+$/.test(String(index))) return false;
  if (!/^\d+$/.test(expRaw)) return false;

  const normalizedIndex = String(Number(index));
  const exp = Number(expRaw);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(exp) || exp <= nowSeconds) return false;

  const expected = createHmac('sha256', env.JWT_SECRET)
    .update(`${claimId}:${normalizedIndex}:${exp}`)
    .digest('hex');
  const provided = sigRaw.trim().toLowerCase();
  if (provided.length !== expected.length) return false;

  try {
    return timingSafeEqual(
      Buffer.from(provided, 'utf8'),
      Buffer.from(expected, 'utf8'),
    );
  } catch {
    return false;
  }
}

function serializeSupportingEvidence(
  claimId: string,
  assets: ImageAsset[] | undefined,
): Array<{ url: string }> {
  return (assets ?? []).map((asset, index) => {
    const publicId = asset.publicId ?? '';
    if (publicId.startsWith(LOCAL_PRIVATE_PREFIX)) {
      return { url: signLocalEvidenceUrl(claimId, index) };
    }
    if (!publicId.startsWith('local:') && env.CLOUDINARY_CONFIGURED) {
      return { url: getSignedEvidenceUrl(asset) };
    }
    return { url: asset.url };
  });
}

const CLAIMANT_POPULATE = {
  path: 'claimantId',
  select: 'name nameAr email department departmentAr role',
};

const REVIEWER_POPULATE = {
  path: 'reviewedBy',
  select: 'name nameAr role',
};

const HANDOVER_POPULATE = {
  path: 'handover.handedOverBy',
  select: 'name nameAr',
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

function isPopulatedPerson(value: unknown): value is PopulatedPerson {
  return (
    typeof value === 'object' &&
    value !== null &&
    '_id' in value &&
    'name' in value
  );
}

function personIdOf(
  value: Types.ObjectId | PopulatedPerson | null | undefined,
): string | undefined {
  if (!value) return undefined;
  if (value instanceof Types.ObjectId) return value.toString();
  return value._id.toString();
}

function isClaimableItemStatus(status: ItemStatus): boolean {
  return CLAIMABLE_ITEM_STATUSES.includes(status);
}

function isLinkableLostStatus(status: ItemStatus): boolean {
  return LINKABLE_LOST_STATUSES.includes(status);
}

async function loadClaimDocument(
  id: string,
  session?: ClientSession,
): Promise<ClaimDocument> {
  const query = ClaimRequest.findById(id);

  if (session) {
    query.session(session);
  }

  const claim = await query;

  if (!claim) {
    throw ApiError.notFound('Claim request not found', 'claimNotFound');
  }

  return claim;
}

async function loadClaimableFoundItem(
  itemId: string,
  session?: ClientSession,
): Promise<ItemDocument> {
  const query = LostFoundItem.findById(itemId);

  if (session) {
    query.session(session);
  }

  const item = await query;

  if (!item) {
    throw ApiError.notFound('Found item not found', 'itemNotFound');
  }

  // Spec 012: an unpublished item cannot be claimed — it is invisible,
  // so it answers exactly like a missing one.
  if (
    item.publicationStatus === 'PENDING_APPROVAL' ||
    item.publicationStatus === 'REJECTED'
  ) {
    throw ApiError.notFound('Found item not found', 'itemNotFound');
  }

  if (item.reportType !== 'FOUND') {
    throw ApiError.badRequest('Claims can only be submitted for found items', 'foundItemsOnlyClaimable');
  }

  if (!isClaimableItemStatus(item.status)) {
    throw ApiError.conflict(
      `Claims cannot be submitted while the item is ${item.status}`,
      'itemStatusNotClaimable',
      { status: item.status },
    );
  }

  return item;
}

async function markItemReturned(
  item: ItemDocument | null,
  actorRole: 'LOST_FOUND_MANAGER' | 'SYSTEM',
  session: ClientSession,
): Promise<void> {
  if (!item || item.status === 'RETURNED') return;

  assertItemTransition(item.status, 'RETURNED', actorRole);
  item.status = 'RETURNED';
  await item.save({ session });
}

async function autoRejectCompetingClaims(
  claim: ClaimDocument,
  actorId: string,
  session: ClientSession,
): Promise<number> {
  const competingClaims = await ClaimRequest.find({
    _id: { $ne: claim._id },
    itemId: claim.itemId,
    status: { $in: ['PENDING_REVIEW', 'UNDER_VERIFICATION'] },
  })
    .select('_id claimNumber claimantId status')
    .session(session)
    .lean();

  if (competingClaims.length === 0) {
    return 0;
  }

  const now = new Date();
  const reviewer = new Types.ObjectId(actorId);

  for (const competing of competingClaims) {
    assertClaimTransition(competing.status as ClaimStatus, 'REJECTED', 'SYSTEM');
  }

  await ClaimRequest.updateMany(
    { _id: { $in: competingClaims.map((entry) => entry._id) } },
    {
      $set: {
        status: 'REJECTED',
        rejectionReason:
          'Another claim for this item was approved after verification.',
        reviewedBy: reviewer,
        reviewedAt: now,
      },
      $unset: { activeClaimKey: 1, approvedItemKey: 1 },
    },
    { session },
  );

  await Notification.insertMany(
    competingClaims.map((competing) => ({
      userId: competing.claimantId,
      type: 'CLAIM_REJECTED',
      title: 'Claim not approved',
      message: `Your claim ${competing.claimNumber} was rejected because another claim for the item was approved.`,
      titleKey: 'claimNotApproved',
      messageKey: 'claimNotApprovedMsg',
      params: { code: competing.claimNumber },
      relatedEntityType: 'ClaimRequest',
      relatedEntityId: competing._id,
      linkUrl: `/lost-found/claims/${competing._id.toString()}`,
      isRead: false,
    })),
    { session },
  );

  return competingClaims.length;
}

async function releaseItemIfUnclaimed(
  item: ItemDocument | null,
  session: ClientSession,
): Promise<boolean> {
  if (!item || item.status !== 'CLAIM_UNDER_REVIEW') return false;

  const activeClaims = await ClaimRequest.countDocuments({
    itemId: item._id,
    status: { $in: ['PENDING_REVIEW', 'UNDER_VERIFICATION', 'APPROVED'] },
  }).session(session);

  if (activeClaims > 0) return false;

  assertItemTransition(item.status, 'OPEN', 'SYSTEM');
  item.status = 'OPEN';
  await item.save({ session });
  return true;
}

async function reopenLinkedLostItems(
  foundItem: ItemDocument,
  linkedLostItemId: Types.ObjectId | undefined,
  session: ClientSession,
): Promise<void> {
  const lostIds = new Set<string>();
  if (linkedLostItemId) {
    lostIds.add(linkedLostItemId.toString());
  }

  const confirmedMatches = await ItemMatch.find({
    status: 'CONFIRMED',
    foundItemId: foundItem._id,
  })
    .select('lostItemId')
    .session(session)
    .lean();
  for (const match of confirmedMatches) {
    if (match.lostItemId) {
      lostIds.add(match.lostItemId.toString());
    }
  }

  if (lostIds.size === 0) return;

  const lostItems = await LostFoundItem.find({
    _id: { $in: [...lostIds] },
    reportType: 'LOST',
    status: 'MATCH_CONFIRMED',
  }).session(session);

  for (const lostItem of lostItems) {
    assertItemTransition(lostItem.status, 'OPEN', 'SYSTEM');
    lostItem.status = 'OPEN';
    await lostItem.save({ session });
  }
}

function serializeClaimItem(
  item: ProjectableItem & { privateIdentificationDetails?: string },
  includePrivate: boolean,
  includeValue = false,
): ClaimItem {
  const publicItem = toPublicItem(item);
  // Value fields gate on the staff flag alone — never on the presence of
  // private details (spec 008, Goldfish P1).
  const valueFields = includeValue ? itemValueFields(item) : {};

  if (!includePrivate || !item.privateIdentificationDetails) {
    return { ...publicItem, ...valueFields };
  }

  return {
    ...publicItem,
    ...valueFields,
    privateIdentificationDetails: item.privateIdentificationDetails,
  };
}

function serializeClaim(
  doc: PopulatedClaim,
  includeManagerFields: boolean,
): SerializedClaim {
  const claimant = isPopulatedPerson(doc.claimantId)
    ? {
        id: doc.claimantId._id.toString(),
        name: doc.claimantId.name,
        nameAr: doc.claimantId.nameAr,
        email: doc.claimantId.email,
        department: doc.claimantId.department,
        departmentAr: doc.claimantId.departmentAr,
        role: doc.claimantId.role,
      }
    : null;

  const reviewer = isPopulatedPerson(doc.reviewedBy)
    ? {
        id: doc.reviewedBy._id.toString(),
        name: doc.reviewedBy.name,
        nameAr: doc.reviewedBy.nameAr,
        role: doc.reviewedBy.role,
      }
    : null;

  const handover = doc.handover
    ? {
        receivedByName: doc.handover.receivedByName,
        receivedByNameAr: doc.handover.receivedByNameAr,
        handedOverBy: isPopulatedPerson(doc.handover.handedOverBy)
          ? {
              id: doc.handover.handedOverBy._id.toString(),
              name: doc.handover.handedOverBy.name,
              nameAr: doc.handover.handedOverBy.nameAr,
            }
          : null,
        notes: doc.handover.notes,
        notesAr: doc.handover.notesAr,
        handedOverAt: doc.handover.handedOverAt,
      }
    : undefined;

  return {
    id: doc._id.toString(),
    claimNumber: doc.claimNumber,
    status: doc.status,
    item: isProjectableItem(doc.itemId)
      ? serializeClaimItem(doc.itemId, includeManagerFields, includeManagerFields)
      : null,
    linkedLostItem: isProjectableItem(doc.linkedLostItemId)
      ? serializeClaimItem(doc.linkedLostItemId, false, includeManagerFields)
      : null,
    claimant,
    claimDescription: doc.claimDescription,
    claimDescriptionAr: doc.claimDescriptionAr,
    identifyingDetailsProvided: doc.identifyingDetailsProvided,
    supportingEvidence: serializeSupportingEvidence(
      doc._id.toString(),
      doc.supportingEvidence,
    ),
    ...(includeManagerFields
      ? {
          verificationNotes: doc.verificationNotes,
          verificationNotesAr: doc.verificationNotesAr,
        }
      : {}),
    rejectionReason: doc.rejectionReason,
    rejectionReasonAr: doc.rejectionReasonAr,
    reviewedBy: reviewer,
    reviewedAt: doc.reviewedAt,
    handover,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function assertClaimModuleRole(actor: ClaimActor): void {
  if (
    actor.role !== 'LOST_FOUND_MANAGER' &&
    actor.role !== 'SUPER_ADMIN' &&
    actor.role !== 'STUDENT' &&
    actor.role !== 'EMPLOYEE'
  ) {
    throw ApiError.forbidden('You do not have access to claim requests', 'claimsAccessForbidden');
  }
}

async function loadClaimById(
  id: string,
  actor: ClaimActor,
  session?: ClientSession,
): Promise<SerializedClaim> {
  assertClaimModuleRole(actor);
  const includeManagerFields =
    actor.role === 'LOST_FOUND_MANAGER' || actor.role === 'SUPER_ADMIN';

  const query = ClaimRequest.findById(id)
    .populate(itemPopulate('itemId', includeManagerFields))
    .populate(itemPopulate('linkedLostItemId', includeManagerFields))
    .populate(CLAIMANT_POPULATE)
    .populate(REVIEWER_POPULATE)
    .populate(HANDOVER_POPULATE);

  if (session) {
    query.session(session);
  }

  const doc = await query.lean<PopulatedClaim | null>();

  if (!doc) {
    throw ApiError.notFound('Claim request not found', 'claimNotFound');
  }

  if (!includeManagerFields && personIdOf(doc.claimantId) !== actor.id) {
    throw ApiError.forbidden('You do not have access to this claim', 'claimAccessForbidden');
  }

  return serializeClaim(doc, includeManagerFields);
}

export async function getClaimEvidenceDelivery(
  claimId: string,
  rawIndex: string | number,
  actor?: ClaimActor,
): Promise<{ filePath: string; contentType: string }> {
  if (!Types.ObjectId.isValid(claimId)) {
    throw ApiError.notFound('Evidence not found', 'evidenceNotFound');
  }

  const indexNumber =
    typeof rawIndex === 'number' ? rawIndex : Number(rawIndex);
  if (!Number.isInteger(indexNumber) || indexNumber < 0) {
    throw ApiError.notFound('Evidence not found', 'evidenceNotFound');
  }

  const claim = await ClaimRequest.findById(claimId)
    .select('claimantId supportingEvidence')
    .lean();

  if (!claim) {
    throw ApiError.notFound('Claim request not found', 'claimNotFound');
  }

  if (actor) {
    const isStaff =
      actor.role === 'LOST_FOUND_MANAGER' || actor.role === 'SUPER_ADMIN';
    if (!isStaff && claim.claimantId.toString() !== actor.id) {
      throw ApiError.forbidden(
        'You do not have access to this claim evidence',
        'claimAccessForbidden',
      );
    }
  }

  const asset = claim.supportingEvidence?.[indexNumber];
  if (!asset) {
    throw ApiError.notFound('Evidence not found', 'evidenceNotFound');
  }

  const filePath = resolvePrivateUploadPath(asset.publicId);
  if (!filePath) {
    throw ApiError.notFound('Evidence not found', 'evidenceNotFound');
  }

  const contentType = filePath.toLowerCase().endsWith('.png')
    ? 'image/png'
    : filePath.toLowerCase().endsWith('.jpg') || filePath.toLowerCase().endsWith('.jpeg')
      ? 'image/jpeg'
      : 'image/webp';

  return { filePath, contentType };
}

export async function createClaim(
  actor: ClaimActor,
  input: CreateClaimInput,
  images: ImageAsset[],
): Promise<SerializedClaim> {
  if (actor.role !== 'STUDENT' && actor.role !== 'EMPLOYEE') {
    throw ApiError.forbidden(
      'Only students and employees can submit claims',
      'claimsStudentsEmployeesOnly',
    );
  }

  const actorObjectId = new Types.ObjectId(actor.id);

  try {
    const result = await withTransactionRetry(async (session) => {
      const item = await loadClaimableFoundItem(input.itemId, session);

      if (item.reporterId.toString() === actor.id) {
        throw ApiError.forbidden(
          'You cannot submit a claim for a found item you reported yourself',
          'ownFoundReportClaimForbidden',
        );
      }

      const existingClaim = await ClaimRequest.findOne({
        itemId: item._id,
        claimantId: actorObjectId,
        status: { $in: [...ACTIVE_CLAIM_STATUSES] },
      })
        .select('_id')
        .session(session)
        .lean();

      if (existingClaim) {
        throw ApiError.conflict(
          'You already have an active claim for this item',
          'claimAlreadyActive',
        );
      }

      let linkedLostItemId: Types.ObjectId | undefined;

      if (input.linkedLostItemId) {
        const linkedLost = await LostFoundItem.findById(
          input.linkedLostItemId,
        ).session(session);
        const isOwnLostReport =
          linkedLost &&
          linkedLost.reportType === 'LOST' &&
          linkedLost.publicationStatus !== 'PENDING_APPROVAL' &&
          linkedLost.publicationStatus !== 'REJECTED' &&
          linkedLost.reporterId.toString() === actor.id;

        if (!linkedLost || !isOwnLostReport) {
          throw ApiError.badRequest(
            'Linked lost report must be one of your own lost reports',
            'linkedLostMustBeOwn',
          );
        }

        if (!isLinkableLostStatus(linkedLost.status)) {
          throw ApiError.conflict(
            'The linked lost report is no longer open',
            'linkedLostNotOpen',
          );
        }

        linkedLostItemId = linkedLost._id;
      }

      const claimNumber = await nextNumber('CLM', session);

      let claim: ClaimDocument | undefined;
      try {
        const created = await ClaimRequest.create(
          [
            {
              claimNumber,
              itemId: item._id,
              linkedLostItemId,
              claimantId: actorObjectId,
              claimDescription: input.claimDescription,
              identifyingDetailsProvided: input.identifyingDetailsProvided,
              supportingEvidence: images,
              status: 'PENDING_REVIEW',
              activeClaimKey: activeClaimKeyFor(item._id, actorObjectId),
            },
          ],
          { session },
        );
        claim = created[0];
      } catch (error) {
        if (isActiveClaimDuplicate(error)) {
          throw ApiError.conflict(
            'You already have an active claim for this item',
            'claimAlreadyActive',
          );
        }
        throw error;
      }

      if (!claim) {
        throw new Error('Unable to create the claim request');
      }

      if (item.status !== 'CLAIM_UNDER_REVIEW') {
        assertItemTransition(item.status, 'CLAIM_UNDER_REVIEW', 'SYSTEM');
        item.status = 'CLAIM_UNDER_REVIEW';
        await item.save({ session });

        await ItemMatch.deleteMany(
          {
            status: 'SUGGESTED',
            $or: [{ lostItemId: item._id }, { foundItemId: item._id }],
          },
          { session },
        );
      }

      const managers = await User.find({
        role: { $in: ['LOST_FOUND_MANAGER', 'SUPER_ADMIN'] },
        isActive: true,
      })
        .select('_id')
        .session(session);

      await notify(
        managers.map((manager) => manager._id),
        {
          type: 'CLAIM_SUBMITTED',
          title: 'New claim submitted',
          message: `Claim ${claimNumber} was submitted for found item ${item.reportNumber}.`,
          titleKey: 'claimSubmitted',
          messageKey: 'claimSubmittedMsg',
          params: { code: claimNumber, itemCode: item.reportNumber },
          relatedEntityType: 'ClaimRequest',
          relatedEntityId: claim._id,
          linkUrl: `/lost-found/claims/${claim._id.toString()}`,
        },
        session,
      );

      await logActivity(
        {
          actorId: actor.id,
          action: 'CLAIM_SUBMITTED',
          entityType: 'ClaimRequest',
          entityId: claim._id,
          description: `Submitted claim ${claimNumber} for ${item.reportNumber}`,
          descriptionKey: 'claimSubmitted',
          params: { code: claimNumber, itemCode: item.reportNumber },
          metadata: {
            itemId: item._id.toString(),
            linkedLostItemId: linkedLostItemId?.toString(),
            images: images.length,
          },
        },
        session,
      );

      return loadClaimById(claim._id.toString(), actor, session);
    });

    invalidateDashboardCache();
    return result;
  } catch (error) {
    if (isActiveClaimDuplicate(error)) {
      throw ApiError.conflict(
        'You already have an active claim for this item',
        'claimAlreadyActive',
      );
    }
    throw error;
  }
}

export async function listClaims(
  actor: ClaimActor,
  query: ListClaimsQuery,
): Promise<{
  data: SerializedClaim[];
  page: number;
  limit: number;
  total: number;
}> {
  assertClaimModuleRole(actor);
  const { page, limit } = parsePagination(query);
  const filter: FilterQuery<IClaimRequest> = {};
  const includeManagerFields =
    actor.role === 'LOST_FOUND_MANAGER' || actor.role === 'SUPER_ADMIN';

  if (!includeManagerFields) {
    filter.claimantId = new Types.ObjectId(actor.id);
  }

  if (query.status) {
    filter.status = query.status;
  }

  if (query.itemId) {
    filter.itemId = new Types.ObjectId(query.itemId);
  }

  const [documents, total] = await Promise.all([
    ClaimRequest.find(filter)
      .populate(itemPopulate('itemId', includeManagerFields, true))
      .populate(itemPopulate('linkedLostItemId', includeManagerFields, true))
      .populate(CLAIMANT_POPULATE)
      .populate(REVIEWER_POPULATE)
      .populate(HANDOVER_POPULATE)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<PopulatedClaim[]>(),
    ClaimRequest.countDocuments(filter),
  ]);

  return paginate(
    documents.map((doc) => serializeClaim(doc, includeManagerFields)),
    page,
    limit,
    total,
  );
}

export async function getClaim(
  actor: ClaimActor,
  id: string,
): Promise<SerializedClaim> {
  return loadClaimById(id, actor);
}

async function startVerification(
  actor: ClaimActor,
  id: string,
  input: ReviewClaimInput,
): Promise<SerializedClaim> {
  const result = await withTransactionRetry(async (session) => {
    const claim = await loadClaimDocument(id, session);

    assertClaimTransition(
      claim.status,
      'UNDER_VERIFICATION',
      'LOST_FOUND_MANAGER',
    );

    const reviewedAt = new Date();
    const updated = await ClaimRequest.findOneAndUpdate(
      { _id: claim._id, status: 'PENDING_REVIEW' },
      {
        $set: {
          status: 'UNDER_VERIFICATION',
          ...(input.notes ? { verificationNotes: input.notes } : {}),
          reviewedBy: new Types.ObjectId(actor.id),
          reviewedAt,
        },
      },
      { new: true, session },
    );

    if (!updated) {
      throw ApiError.conflict(
        'Claim status changed before the review could be saved',
        'claimStatusChanged',
      );
    }

    await logActivity(
      {
        actorId: actor.id,
        action: 'CLAIM_VERIFICATION_STARTED',
        entityType: 'ClaimRequest',
        entityId: claim._id,
        description: `Started verification for claim ${claim.claimNumber}`,
        descriptionKey: 'claimVerificationStarted',
        params: { code: claim.claimNumber },
      },
      session,
    );

    return loadClaimById(id, actor, session);
  });

  invalidateDashboardCache();
  return result;
}

async function approveClaim(
  actor: ClaimActor,
  id: string,
  input: ReviewClaimInput,
): Promise<SerializedClaim> {
  const result = await withTransactionRetry(async (session) => {
    const claim = await loadClaimDocument(id, session);

    assertClaimTransition(claim.status, 'APPROVED', 'LOST_FOUND_MANAGER');

    const item = await LostFoundItem.findById(claim.itemId).session(session);

    if (!item) {
      throw ApiError.notFound('Found item not found', 'itemNotFound');
    }

    assertItemTransition(
      item.status,
      'APPROVED_FOR_HANDOVER',
      'LOST_FOUND_MANAGER',
    );

    item.status = 'APPROVED_FOR_HANDOVER';
    await item.save({ session });

    claim.status = 'APPROVED';
    claim.approvedItemKey = claim.itemId.toString();
    if (input.notes) claim.verificationNotes = input.notes;
    claim.reviewedBy = new Types.ObjectId(actor.id);
    claim.reviewedAt = new Date();
    try {
      await claim.save({ session });
    } catch (error) {
      if (
        (error as { code?: number }).code === 11_000 &&
        ((error as { keyPattern?: Record<string, unknown> }).keyPattern?.approvedItemKey ||
          (error as { keyValue?: Record<string, unknown> }).keyValue?.approvedItemKey ||
          (error as { message?: string }).message?.includes('approvedItemKey'))
      ) {
        throw ApiError.conflict(
          'This item already has an approved claim',
          'itemAlreadyApproved',
        );
      }
      throw error;
    }

    const autoRejectedClaims = await autoRejectCompetingClaims(
      claim,
      actor.id,
      session,
    );

    await notify(
      [claim.claimantId],
      {
        type: 'CLAIM_APPROVED',
        title: 'Claim approved',
        message: `Your claim ${claim.claimNumber} was approved. Contact the Lost & Found Office to arrange the handover.`,
        titleKey: 'claimApproved',
        messageKey: 'claimApprovedMsg',
        params: { code: claim.claimNumber },
        relatedEntityType: 'ClaimRequest',
        relatedEntityId: claim._id,
        linkUrl: `/lost-found/claims/${claim._id.toString()}`,
      },
      session,
    );

    await logActivity(
      {
        actorId: actor.id,
        action: 'CLAIM_APPROVED',
        entityType: 'ClaimRequest',
        entityId: claim._id,
        description: `Approved claim ${claim.claimNumber} for ${item.reportNumber}`,
        descriptionKey: 'claimApproved',
        params: { code: claim.claimNumber, itemCode: item.reportNumber },
        metadata: {
          itemId: item._id.toString(),
          autoRejectedClaims,
        },
      },
      session,
    );

    return loadClaimById(id, actor, session);
  });

  invalidateDashboardCache();
  return result;
}

async function rejectClaim(
  actor: ClaimActor,
  id: string,
  input: ReviewClaimInput,
): Promise<SerializedClaim> {
  const reason = input.rejectionReason?.trim() || input.notes?.trim();

  if (!reason) {
    throw ApiError.badRequest('A rejection reason is required', 'rejectionReasonRequired');
  }

  const result = await withTransactionRetry(async (session) => {
    const claim = await loadClaimDocument(id, session);

    assertClaimTransition(claim.status, 'REJECTED', 'LOST_FOUND_MANAGER');

    claim.status = 'REJECTED';
    claim.rejectionReason = reason;
    if (input.rejectionReason && input.notes) {
      claim.verificationNotes = input.notes;
    }
    claim.reviewedBy = new Types.ObjectId(actor.id);
    claim.reviewedAt = new Date();
    await claim.save({ session });
    await ClaimRequest.updateOne(
      { _id: claim._id },
      { $unset: { activeClaimKey: 1, approvedItemKey: 1 } },
      { session },
    );

    const item = await LostFoundItem.findById(claim.itemId).session(session);
    const released = await releaseItemIfUnclaimed(item, session);
    if (released && item) {
      await reopenLinkedLostItems(item, claim.linkedLostItemId, session);
    }

    await notify(
      [claim.claimantId],
      {
        type: 'CLAIM_REJECTED',
        title: 'Claim rejected',
        message: `Your claim ${claim.claimNumber} was rejected: ${reason}`,
        titleKey: 'claimRejected',
        messageKey: 'claimRejectedMsg',
        params: { code: claim.claimNumber, reason },
        relatedEntityType: 'ClaimRequest',
        relatedEntityId: claim._id,
        linkUrl: `/lost-found/claims/${claim._id.toString()}`,
      },
      session,
    );

    await logActivity(
      {
        actorId: actor.id,
        action: 'CLAIM_REJECTED',
        entityType: 'ClaimRequest',
        entityId: claim._id,
        description: `Rejected claim ${claim.claimNumber}: ${reason}`,
        descriptionKey: 'claimRejected',
        params: { code: claim.claimNumber, reason },
        metadata: { itemId: claim.itemId.toString(), rejectionReason: reason },
      },
      session,
    );

    return loadClaimById(id, actor, session);
  });

  invalidateDashboardCache();
  return result;
}

export async function reviewClaim(
  actor: ClaimActor,
  id: string,
  input: ReviewClaimInput,
): Promise<SerializedClaim> {
  switch (input.action) {
    case 'START_VERIFICATION':
      return startVerification(actor, id, input);
    case 'APPROVE':
      return approveClaim(actor, id, input);
    case 'REJECT':
      return rejectClaim(actor, id, input);
    default:
      throw ApiError.badRequest('Unsupported claim review action', 'unsupportedClaimAction');
  }
}

export async function recordHandover(
  actor: ClaimActor,
  id: string,
  input: HandoverClaimInput,
): Promise<SerializedClaim> {
  const result = await withTransactionRetry(async (session) => {
    const claim = await loadClaimDocument(id, session);

    if (claim.status !== 'APPROVED') {
      throw ApiError.conflict('Only approved claims can be handed over', 'approvedClaimsOnlyHandover');
    }

    assertClaimTransition(claim.status, 'COMPLETED', 'LOST_FOUND_MANAGER');

    claim.status = 'COMPLETED';
    claim.handover = {
      receivedByName: input.receivedByName,
      handedOverBy: new Types.ObjectId(actor.id),
      notes: input.notes,
      handedOverAt: new Date(),
    };
    await claim.save({ session });
    await ClaimRequest.updateOne(
      { _id: claim._id },
      { $unset: { activeClaimKey: 1, approvedItemKey: 1 } },
      { session },
    );

    const foundItem = await LostFoundItem.findById(claim.itemId).session(session);
    await markItemReturned(foundItem, 'LOST_FOUND_MANAGER', session);

    if (claim.linkedLostItemId) {
      const lostItem = await LostFoundItem.findById(
        claim.linkedLostItemId,
      ).session(session);

      if (lostItem && lostItem.status !== 'CLOSED') {
        await markItemReturned(lostItem, 'SYSTEM', session);
      }
    }

    await notify(
      [claim.claimantId],
      {
        type: 'HANDOVER_COMPLETED',
        title: 'Item handover recorded',
        message: `Claim ${claim.claimNumber} was completed. The item was handed to ${input.receivedByName}.`,
        titleKey: 'handoverCompleted',
        messageKey: 'handoverCompletedMsg',
        params: { code: claim.claimNumber, name: input.receivedByName },
        relatedEntityType: 'ClaimRequest',
        relatedEntityId: claim._id,
        linkUrl: `/lost-found/claims/${claim._id.toString()}`,
      },
      session,
    );

    await logActivity(
      {
        actorId: actor.id,
        action: 'HANDOVER_COMPLETED',
        entityType: 'ClaimRequest',
        entityId: claim._id,
        description: `Recorded handover for claim ${claim.claimNumber} to ${input.receivedByName}`,
        descriptionKey: 'handoverCompleted',
        params: { code: claim.claimNumber, name: input.receivedByName },
        metadata: {
          itemId: claim.itemId.toString(),
          linkedLostItemId: claim.linkedLostItemId?.toString(),
          notes: input.notes,
        },
      },
      session,
    );

    return loadClaimById(id, actor, session);
  });

  invalidateDashboardCache();
  return result;
}
