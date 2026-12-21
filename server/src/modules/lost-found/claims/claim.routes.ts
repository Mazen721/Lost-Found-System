import { Router } from 'express';
import { authenticate } from '../../../shared/middleware/authenticate';
import { authorizeRoles } from '../../../shared/middleware/authorizeRoles';
import { uploadLimiter } from '../../../shared/middleware/rateLimit';
import { uploadRequestImages } from '../../../shared/middleware/upload';
import { validate } from '../../../shared/middleware/validate';
import {
  createClaim,
  evidenceAccess,
  getClaim,
  getClaimEvidence,
  listClaims,
  recordHandover,
  reviewClaim,
} from './claim.controller';
import {
  claimIdSchema,
  createClaimSchema,
  handoverClaimSchema,
  listClaimsQuerySchema,
  reviewClaimSchema,
} from './claim.validation';

export const claimRouter = Router();

// Private evidence: browser <img> requests use the short-lived HMAC URL or
// fall back to a Bearer token, so this route must precede authenticate.
claimRouter.get('/:id/evidence/:index', evidenceAccess, getClaimEvidence);

claimRouter.use(authenticate);
claimRouter.use(authorizeRoles('STUDENT', 'EMPLOYEE', 'LOST_FOUND_MANAGER', 'SUPER_ADMIN'));

claimRouter.post(
  '/',
  authorizeRoles('STUDENT', 'EMPLOYEE'),
  uploadLimiter,
  uploadRequestImages,
  validate(createClaimSchema),
  createClaim,
);

claimRouter.get('/', validate(listClaimsQuerySchema, 'query'), listClaims);

claimRouter.get('/:id', validate(claimIdSchema, 'params'), getClaim);

claimRouter.patch(
  '/:id/review',
  authorizeRoles('LOST_FOUND_MANAGER', 'SUPER_ADMIN'),
  validate(claimIdSchema, 'params'),
  validate(reviewClaimSchema),
  reviewClaim,
);

claimRouter.post(
  '/:id/handover',
  authorizeRoles('LOST_FOUND_MANAGER', 'SUPER_ADMIN'),
  validate(claimIdSchema, 'params'),
  validate(handoverClaimSchema),
  recordHandover,
);
