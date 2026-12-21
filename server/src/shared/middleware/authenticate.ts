import type { Request } from 'express';
import type { HydratedDocument } from 'mongoose';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { env } from '../../config/env';
import { User, type IUser } from '../../modules/auth/user.model';
import { ApiError } from '../utils/ApiError';
import { asyncHandler } from '../utils/asyncHandler';

function extractBearerToken(req: Request): string | null {
  const header = req.header('authorization');
  if (!header) return null;

  const [scheme, token] = header.split(' ');
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) return null;

  return token.trim() || null;
}

export const authenticate = asyncHandler(async (req, _res, next) => {
  const token = extractBearerToken(req);

  if (!token) {
    throw ApiError.unauthorized();
  }

  let payload: JwtPayload;
  try {
    const verified = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
    if (typeof verified === 'string') {
      throw new Error('Unexpected JWT payload');
    }
    payload = verified;
  } catch {
    throw ApiError.unauthorized('Your session is invalid or has expired', 'sessionExpired');
  }

  if (!payload.sub || typeof payload.sub !== 'string') {
    throw ApiError.unauthorized('Your session is invalid or has expired', 'sessionExpired');
  }

  const user = await User.findById(payload.sub)
    .select('role isActive tokenVersion')
    .lean();

  if (!user || !user.isActive) {
    throw ApiError.unauthorized('This account is inactive or no longer exists', 'accountInactive');
  }

  const tokenVersion = (payload.tv ?? 0) as number;
  if (tokenVersion !== (user.tokenVersion ?? 0)) {
    throw ApiError.unauthorized('Your session is invalid or has expired', 'sessionExpired');
  }

  req.user = user as unknown as HydratedDocument<IUser>;
  next();
});
