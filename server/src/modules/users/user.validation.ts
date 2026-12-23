import { z } from 'zod';
import { ROLES } from '../../config/constants';
import { ENGLISH_NAME_MESSAGE, ENGLISH_NAME_RE } from '../../shared/utils/englishName';

const email = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email address')
  .max(254);

const name = z
  .string()
  .trim()
  .min(2, 'Name is required')
  .max(120)
  .regex(ENGLISH_NAME_RE, ENGLISH_NAME_MESSAGE);

// Arabic person names are no longer accepted (names standardized in
// English); empty/null stays allowed so legacy values can be cleared.
const noArabicName = <T extends z.ZodTypeAny>(schema: T) =>
  schema.refine((value) => value === undefined || value === null || value === '', {
    message: ENGLISH_NAME_MESSAGE,
  });

const password = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(72, 'Password must be 72 characters or fewer')
  .regex(/[A-Za-z]/, 'Password must include at least one letter')
  .regex(/[0-9]/, 'Password must include at least one digit');

const optionalText = (max: number) =>
  z
    .union([z.string().trim().max(max), z.null()])
    .optional()
    .transform((value) =>
      value === undefined || value === null || value === '' ? undefined : value,
    );

const clearableText = (max: number) =>
  z
    .union([z.string().trim().max(max), z.null()])
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined;
      if (value === null || value === '') return null;
      return value;
    });

export const createUserSchema = z.object({
  name,
  nameAr: noArabicName(optionalText(120)),
  email,
  password,
  role: z.enum(ROLES),
  department: optionalText(120),
  departmentAr: optionalText(120),
  contactPhone: optionalText(40),
});

export const updateUserSchema = z
  .object({
    name,
    nameAr: noArabicName(clearableText(120)),
    email,
    role: z.enum(ROLES),
    department: clearableText(120),
    departmentAr: clearableText(120),
    contactPhone: clearableText(40),
    })
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export const updateUserStatusSchema = z.object({
  isActive: z.boolean(),
});

export const userIdSchema = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i, 'User id is not valid'),
});

const booleanQuery = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => (value === undefined ? undefined : value === 'true'));

export const listUsersQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  role: z.enum(ROLES).optional(),
  isActive: booleanQuery,
  page: z.coerce.number().int().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type UpdateUserStatusInput = z.infer<typeof updateUserStatusSchema>;
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;
