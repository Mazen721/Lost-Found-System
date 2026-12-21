import { z } from 'zod';
import { LOCATION_TYPES } from '../../config/constants';

const createOptionalText = (max: number, label?: string) =>
  z
    .union([
      z
        .string()
        .trim()
        .max(max, label ? `${label} must be ${max} characters or fewer` : undefined),
      z.null(),
    ])
    .optional()
    .transform((value) =>
      value === undefined || value === null || value === '' ? undefined : value,
    );

const updateOptionalText = (max: number, label?: string) =>
  z
    .union([
      z
        .string()
        .trim()
        .max(max, label ? `${label} must be ${max} characters or fewer` : undefined),
      z.null(),
    ])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined;
      if (value === null || value === '') return null;
      return value;
    });

const requiredFields = {
  buildingName: z.string().trim().min(1, 'Building name is required').max(120),
  buildingNameAr: z.string().trim().min(1, 'Building name (Arabic) is required').max(120),
  floor: z.string().trim().min(1, 'Floor is required').max(40),
  room: z.string().trim().min(1, 'Room is required').max(40),
  locationType: z.enum(LOCATION_TYPES),
};

export const createLocationSchema = z.object({
  ...requiredFields,
  floorAr: createOptionalText(40, 'Floor (Arabic)'),
  roomAr: createOptionalText(40, 'Room (Arabic)'),
  description: createOptionalText(500, 'Description'),
  descriptionAr: createOptionalText(500, 'Description (Arabic)'),
});

export const updateLocationSchema = z
  .object({
    buildingName: requiredFields.buildingName,
    buildingNameAr: requiredFields.buildingNameAr,
    floor: requiredFields.floor,
    room: requiredFields.room,
    locationType: requiredFields.locationType,
    floorAr: updateOptionalText(40, 'Floor (Arabic)'),
    roomAr: updateOptionalText(40, 'Room (Arabic)'),
    description: updateOptionalText(500, 'Description'),
    descriptionAr: updateOptionalText(500, 'Description (Arabic)'),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export const updateLocationStatusSchema = z.preprocess(
  (value) => (value === undefined || value === null ? {} : value),
  z.object({
    isActive: z.boolean().optional().default(true),
  }),
);

export const locationIdSchema = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i, 'Location id is not valid'),
});

const booleanQuery = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => (value === undefined ? undefined : value === 'true'));

export const listLocationsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  includeInactive: booleanQuery,
  isActive: booleanQuery,
  page: z.coerce.number().int().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type CreateLocationInput = z.infer<typeof createLocationSchema>;
export type UpdateLocationInput = z.infer<typeof updateLocationSchema>;
export type UpdateLocationStatusInput = z.infer<typeof updateLocationStatusSchema>;
export type ListLocationsQuery = z.infer<typeof listLocationsQuerySchema>;
