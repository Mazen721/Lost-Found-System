import { logActivity } from '../../shared/services/activityLog.service';
import { ApiError } from '../../shared/utils/ApiError';
import { paginate, parsePagination } from '../../shared/utils/paginate';
import { hashPassword, toSafeUser, type SafeUser } from '../auth/auth.service';
import { User, type UserDocument } from '../auth/user.model';
import type {
  CreateUserInput,
  ListUsersQuery,
  UpdateUserInput,
} from './user.validation';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function assertEmailAvailable(email: string, excludeId?: string): Promise<void> {
  const existing = await User.findOne({
    email,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  }).select('_id');

  if (existing) {
    throw ApiError.conflict(
      'An account with this email address already exists',
      'emailAlreadyExists',
    );
  }
}

export async function listUsers(query: ListUsersQuery): Promise<{
  data: SafeUser[];
  page: number;
  limit: number;
  total: number;
}> {
  const { page, limit } = parsePagination(query);
  const filter: Record<string, unknown> = {};

  if (query.role) {
    filter.role = query.role;
  }

  if (query.isActive !== undefined) {
    filter.isActive = query.isActive;
  }

  if (query.q) {
    const pattern = new RegExp(escapeRegExp(query.q), 'i');
    filter.$or = [
      { name: pattern },
      { nameAr: pattern },
      { email: pattern },
      { department: pattern },
      { departmentAr: pattern },
    ];
  }

  const [users, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1, name: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    User.countDocuments(filter),
  ]);

  return paginate(users.map(toSafeUser), page, limit, total);
}

export async function getUser(id: string): Promise<SafeUser> {
  const user = await User.findById(id);

  if (!user) {
    throw ApiError.notFound('User not found', 'userNotFound');
  }

  return toSafeUser(user);
}

async function logUserChange(
  actorId: string,
  action: string,
  user: UserDocument,
  metadata: Record<string, unknown>,
): Promise<void> {
  const descriptionKey =
    action === 'USER_CREATED'
      ? 'userCreated'
      : action === 'USER_UPDATED'
        ? 'userUpdated'
        : action === 'USER_ACTIVATED'
          ? 'userActivated'
          : 'userDeactivated';

  await logActivity({
    actorId,
    action,
    entityType: 'User',
    entityId: user._id,
    description: `${action === 'USER_CREATED' ? 'Created' : 'Updated'} ${user.role.toLowerCase()} account ${user.name} (${user.email})`,
    descriptionKey,
    params: { name: user.name, email: user.email, role: user.role },
    metadata,
  });
}

export async function createUser(
  actorId: string,
  input: CreateUserInput,
): Promise<SafeUser> {
  await assertEmailAvailable(input.email);

  const passwordHash = await hashPassword(input.password);
  const user = await User.create({
    name: input.name,
    nameAr: input.nameAr,
    email: input.email,
    passwordHash,
    role: input.role,
    department: input.department,
    departmentAr: input.departmentAr,
    contactPhone: input.contactPhone,
    isActive: true,
  });

  await logUserChange(actorId, 'USER_CREATED', user, {
    role: user.role,
    department: user.department,
    departmentAr: user.departmentAr,
  });

  return toSafeUser(user);
}

export async function updateUser(
  actorId: string,
  id: string,
  input: UpdateUserInput,
): Promise<SafeUser> {
  const user = await User.findById(id);

  if (!user) {
    throw ApiError.notFound('User not found', 'userNotFound');
  }

  const roleChanging = input.role !== undefined && input.role !== user.role;

  if (actorId === id && roleChanging) {
    throw ApiError.conflict(
      'You cannot change the role of your own account',
      'cannotDemoteSelf',
    );
  }

  if (roleChanging && user.role === 'SUPER_ADMIN' && user.isActive) {
    const activeSuperAdmins = await User.countDocuments({
      role: 'SUPER_ADMIN',
      isActive: true,
    });
    if (activeSuperAdmins <= 1) {
      throw ApiError.conflict(
        'The last active Super Admin cannot be demoted',
        'lastSuperAdminRequired',
      );
    }
  }

  if (input.email && input.email !== user.email) {
    await assertEmailAvailable(input.email, id);
    user.email = input.email;
  }

  if (input.name !== undefined) user.name = input.name;
  if (input.nameAr !== undefined) {
    user.nameAr = input.nameAr === null ? undefined : input.nameAr;
  }
  if (input.department !== undefined) {
    user.department = input.department === null ? undefined : input.department;
  }
  if (input.departmentAr !== undefined) {
    user.departmentAr = input.departmentAr === null ? undefined : input.departmentAr;
  }
  if (input.contactPhone !== undefined) {
    user.contactPhone = input.contactPhone === null ? undefined : input.contactPhone;
  }

  if (roleChanging && input.role !== undefined) {
    user.role = input.role;
  }

  await user.save();

  await logUserChange(actorId, 'USER_UPDATED', user, {
    fields: Object.keys(input),
  });

  return toSafeUser(user);
}

export async function updateUserStatus(
  actorId: string,
  id: string,
  isActive: boolean,
): Promise<SafeUser> {
  const user = await User.findById(id);

  if (!user) {
    throw ApiError.notFound('User not found', 'userNotFound');
  }

  if (!isActive && user.isActive) {
    if (actorId === id) {
      throw ApiError.conflict(
        'You cannot deactivate your own account',
        'cannotDeactivateSelf',
      );
    }

    if (user.role === 'SUPER_ADMIN') {
      const activeSuperAdmins = await User.countDocuments({
        role: 'SUPER_ADMIN',
        isActive: true,
      });
      if (activeSuperAdmins <= 1) {
        throw ApiError.conflict(
          'The last active Super Admin cannot be deactivated',
          'lastSuperAdminRequired',
        );
      }
    }
  }

  if (user.isActive !== isActive) {
    user.isActive = isActive;
    await user.save();

    await logUserChange(
      actorId,
      isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
      user,
      { isActive },
    );
  }

  return toSafeUser(user);
}
