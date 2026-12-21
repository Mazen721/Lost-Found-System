import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { env } from '../../config/env';
import { DEMO_ACCOUNTS, type Role } from '../../config/constants';
import { ApiError } from '../../shared/utils/ApiError';
import { User, type UserDocument } from './user.model';
import type { ChangePasswordInput, LoginInput } from './auth.validation';

const PASSWORD_ROUNDS = 12;

// Precomputed once at module load so a missing account still pays the same
// bcrypt cost as a real password check (prevents timing-based enumeration).
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
  'campuscare-timing-equalization-dummy-password',
  PASSWORD_ROUNDS,
);

export interface SafeUser {
  id: string;
  name: string;
  nameAr?: string;
  email: string;
  role: Role;
  department?: string;
  departmentAr?: string;
  contactPhone?: string;
  isActive: boolean;
  createdAt: Date;
}

export interface AuthResponse {
  token: string;
  user: SafeUser;
}

export function toSafeUser(user: UserDocument): SafeUser {
  return {
    id: user._id.toString(),
    name: user.name,
    nameAr: user.nameAr,
    email: user.email,
    role: user.role,
    department: user.department,
    departmentAr: user.departmentAr,
    contactPhone: user.contactPhone,
    isActive: user.isActive,
    createdAt: user.createdAt,
  };
}

function issueToken(user: UserDocument): string {
  return jwt.sign(
    {
      sub: user._id.toString(),
      role: user.role,
      tv: user.tokenVersion ?? 0,
    },
    env.JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
    },
  );
}

export async function login(input: LoginInput): Promise<AuthResponse> {
  const user = await User.findOne({ email: input.email }).select('+passwordHash');

  if (!user) {
    // Equalize timing with a real bcrypt comparison before rejecting.
    await bcrypt.compare(input.password, DUMMY_PASSWORD_HASH);
    throw ApiError.unauthorized('Invalid email or password', 'invalidCredentials');
  }

  const passwordMatches = await bcrypt.compare(input.password, user.passwordHash);
  if (!passwordMatches) {
    throw ApiError.unauthorized('Invalid email or password', 'invalidCredentials');
  }

  if (!user.isActive) {
    throw ApiError.unauthorized(
      'This account has been deactivated. Contact a university administrator.',
      'accountDeactivated',
    );
  }

  return { token: issueToken(user), user: toSafeUser(user) };
}

export async function demoLogin(role: Role): Promise<AuthResponse> {
  if (env.IS_PRODUCTION || !env.DEMO_MODE) {
    throw ApiError.notFound('Route not found', 'routeNotFound');
  }

  const demoAccount = DEMO_ACCOUNTS[role];
  const user = await User.findOne({ email: demoAccount.email, isActive: true });

  if (!user) {
    throw new ApiError(
      503,
      'DEMO_ACCOUNT_MISSING',
      'The demo account for this role is not available. Run the seed script first.',
      'demoAccountMissing',
    );
  }

  return { token: issueToken(user), user: toSafeUser(user) };
}

export async function getCurrentUser(userId: string): Promise<SafeUser> {
  const user = await User.findById(userId);

  if (!user || !user.isActive) {
    throw ApiError.unauthorized('This account is inactive or no longer exists', 'accountInactive');
  }

  return toSafeUser(user);
}

export async function changePassword(
  userId: string,
  input: ChangePasswordInput,
): Promise<void> {
  const user = await User.findById(userId).select('+passwordHash');

  if (!user || !user.isActive) {
    throw ApiError.unauthorized('This account is inactive or no longer exists', 'accountInactive');
  }

  const currentMatches = await bcrypt.compare(input.currentPassword, user.passwordHash);
  if (!currentMatches) {
    throw ApiError.badRequest('Your current password is incorrect', 'incorrectCurrentPassword');
  }

  const samePassword = await bcrypt.compare(input.newPassword, user.passwordHash);
  if (samePassword) {
    throw ApiError.badRequest(
      'Your new password must be different from your current password',
      'passwordMustBeDifferent',
    );
  }

  user.passwordHash = await bcrypt.hash(input.newPassword, PASSWORD_ROUNDS);
  user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  await user.save();
}

export async function logout(userId: string): Promise<void> {
  await User.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, PASSWORD_ROUNDS);
}
