import type { Types } from 'mongoose';
import type {
  ItemStatus,
  LostFoundCategory,
  PublicationStatus,
  ReportType,
} from '../../../config/constants';
import type { ImageAsset } from '../../../shared/schemas/image.schema';

export interface PublicItemLocation {
  id: string;
  buildingName: string;
  buildingNameAr?: string;
  floor: string;
  floorAr?: string;
  room: string;
  roomAr?: string;
  locationType?: string;
}

/**
 * Public image reference: storage identifiers (`publicId`) must never be
 * exposed to non-staff clients.
 */
export interface PublicItemImage {
  url: string;
}

/**
 * The exact public surface from MASTER_SPEC section 6.1. No private
 * identification details, reporter id, or reporter contact details.
 */
export interface PublicItem {
  id: string;
  reportNumber: string;
  reportType: ReportType;
  itemTitle: string;
  itemTitleAr?: string;
  description: string;
  descriptionAr?: string;
  category: LostFoundCategory;
  color?: string;
  colorAr?: string;
  brand?: string;
  brandAr?: string;
  location: PublicItemLocation | null;
  locationDetails: string;
  locationDetailsAr?: string;
  occurrenceDate: Date;
  images: PublicItemImage[];
  status: ItemStatus;
  /** Spec 012: always PUBLISHED on public surfaces; the reporter's own
   * views (My Reports) are where PENDING_APPROVAL / REJECTED surface. */
  publicationStatus: PublicationStatus;
}

interface PopulatedLocation {
  _id: Types.ObjectId | string;
  buildingName: string;
  buildingNameAr?: string;
  floor: string;
  floorAr?: string;
  room: string;
  roomAr?: string;
  locationType?: string;
}

export interface ProjectableItem {
  _id: Types.ObjectId | string;
  reportNumber: string;
  reportType: ReportType;
  itemTitle: string;
  itemTitleAr?: string;
  description: string;
  descriptionAr?: string;
  category: LostFoundCategory;
  color?: string;
  colorAr?: string;
  brand?: string;
  brandAr?: string;
  locationId?: Types.ObjectId | string | PopulatedLocation | null;
  locationDetails: string;
  locationDetailsAr?: string;
  occurrenceDate: Date;
  images?: ImageAsset[];
  status: ItemStatus;
  publicationStatus?: PublicationStatus;
  publicationReviewedBy?: Types.ObjectId | string | null;
  publicationReviewedAt?: Date | null;
  estimatedValueEGP?: number | null;
  valueSource?: 'AUTO' | 'ADJUSTED' | null;
  valueAdjustedBy?: Types.ObjectId | string | null;
  valueAdjustedAt?: Date | null;
}

/**
 * Staff-only value fields (spec 008). Exactly four keys, nulls when no
 * estimate is stored. Only staff-gated serializers may attach this to a
 * payload; `toPublicItem` never includes it.
 */
export interface ItemValueFields {
  estimatedValueEGP: number | null;
  valueSource: 'AUTO' | 'ADJUSTED' | null;
  valueAdjustedBy: string | null;
  valueAdjustedAt: Date | null;
}

export function itemValueFields(item: ProjectableItem): ItemValueFields {
  return {
    estimatedValueEGP: item.estimatedValueEGP ?? null,
    valueSource: item.valueSource ?? null,
    valueAdjustedBy: item.valueAdjustedBy
      ? item.valueAdjustedBy.toString()
      : null,
    valueAdjustedAt: item.valueAdjustedAt ?? null,
  };
}

/** Mongoose select fragment opting into the select:false value fields. */
export const VALUE_FIELDS_SELECT =
  '+estimatedValueEGP +valueSource +valueAdjustedBy +valueAdjustedAt';

function isPopulatedLocation(
  value: ProjectableItem['locationId'],
): value is PopulatedLocation {
  return Boolean(
    value &&
      typeof value === 'object' &&
      '_id' in value &&
      'buildingName' in value,
  );
}

/**
 * Maps a Lost & Found item document to the public projection. The input may
 * contain private fields; they are deliberately never copied to the result.
 */
export function toPublicItem(item: ProjectableItem): PublicItem {
  const location = isPopulatedLocation(item.locationId)
    ? {
        id: item.locationId._id.toString(),
        buildingName: item.locationId.buildingName,
        buildingNameAr: item.locationId.buildingNameAr,
        floor: item.locationId.floor,
        floorAr: item.locationId.floorAr,
        room: item.locationId.room,
        roomAr: item.locationId.roomAr,
        locationType: item.locationId.locationType,
      }
    : null;

  return {
    id: item._id.toString(),
    reportNumber: item.reportNumber,
    reportType: item.reportType,
    itemTitle: item.itemTitle,
    itemTitleAr: item.itemTitleAr,
    description: item.description,
    descriptionAr: item.descriptionAr,
    category: item.category,
    color: item.color,
    colorAr: item.colorAr,
    brand: item.brand,
    brandAr: item.brandAr,
    location,
    locationDetails: item.locationDetails,
    locationDetailsAr: item.locationDetailsAr,
    occurrenceDate: item.occurrenceDate,
    images: (item.images ?? []).map((image) => ({
      url: image.url,
    })),
    status: item.status,
    // Legacy documents predating spec 012 have no field — they are
    // published by definition.
    publicationStatus: item.publicationStatus ?? 'PUBLISHED',
  };
}
