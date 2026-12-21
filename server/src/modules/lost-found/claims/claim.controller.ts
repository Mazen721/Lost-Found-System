import { stat } from 'node:fs/promises';
import type { Request, RequestHandler, Response } from 'express';
import { authenticate } from '../../../shared/middleware/authenticate';
import { deleteImages, uploadImages } from '../../../shared/services/upload.service';
import { ApiError } from '../../../shared/utils/ApiError';
import { asyncHandler } from '../../../shared/utils/asyncHandler';
import {
  createClaim as createClaimService,
  getClaim as getClaimService,
  getClaimEvidenceDelivery,
  listClaims as listClaimsService,
  recordHandover as recordHandoverService,
  reviewClaim as reviewClaimService,
  verifyEvidenceAccessSignature,
} from './claim.service';
import type { ClaimActor } from './claim.service';
import type {
  CreateClaimInput,
  HandoverClaimInput,
  ListClaimsQuery,
  ReviewClaimInput,
} from './claim.validation';

function requireActor(req: Request): ClaimActor {
  if (!req.user) {
    throw ApiError.unauthorized();
  }

  return { id: req.user._id.toString(), role: req.user.role };
}

function uploadedFiles(req: Request): Express.Multer.File[] {
  return Array.isArray(req.files) ? req.files : [];
}

export const createClaim = asyncHandler(async (req: Request, res: Response) => {
  const actor = requireActor(req);
  const images = await uploadImages(uploadedFiles(req), { visibility: 'private' });
  try {
    const claim = await createClaimService(
      actor,
      req.body as CreateClaimInput,
      images,
    );
    res.status(201).json({ claim });
  } catch (error) {
    await deleteImages(images);
    throw error;
  }
});

export const listClaims = asyncHandler(async (req: Request, res: Response) => {
  const actor = requireActor(req);
  const result = await listClaimsService(
    actor,
    req.query as unknown as ListClaimsQuery,
  );
  res.status(200).json(result);
});

export const getClaim = asyncHandler(async (req: Request, res: Response) => {
  const actor = requireActor(req);
  const { id } = req.params as { id: string };
  const claim = await getClaimService(actor, id);
  res.status(200).json({ claim });
});

export const reviewClaim = asyncHandler(async (req: Request, res: Response) => {
  const actor = requireActor(req);
  const { id } = req.params as { id: string };
  const claim = await reviewClaimService(
    actor,
    id,
    req.body as ReviewClaimInput,
  );
  res.status(200).json({ claim });
});

export const recordHandover = asyncHandler(
  async (req: Request, res: Response) => {
    const actor = requireActor(req);
    const { id } = req.params as { id: string };
    const claim = await recordHandoverService(
      actor,
      id,
      req.body as HandoverClaimInput,
    );
    res.status(200).json({ claim });
  },
);

/**
 * Public evidence guard: a valid unexpired HMAC signature is sufficient
 * (browser <img> requests cannot attach Authorization headers). Otherwise a
 * valid Bearer token is required; ownership/staff checks happen in the service.
 */
export const evidenceAccess: RequestHandler = asyncHandler(
  async (req, res, next) => {
    const { id, index } = req.params as { id: string; index: string };
    const exp = typeof req.query.exp === 'string' ? req.query.exp : undefined;
    const sig = typeof req.query.sig === 'string' ? req.query.sig : undefined;

    if (verifyEvidenceAccessSignature(id, index, exp, sig)) {
      next();
      return;
    }

    if (!req.header('authorization')) {
      throw ApiError.forbidden('Evidence access denied', 'evidenceAccessDenied');
    }

    await new Promise<void>((resolve, reject) => {
      authenticate(req, res, (error?: unknown) => {
        if (error) reject(error);
        else resolve();
      });
    }).catch(() => {
      throw ApiError.forbidden('Evidence access denied', 'evidenceAccessDenied');
    });

    next();
  },
);

export const getClaimEvidence = asyncHandler(
  async (req: Request, res: Response) => {
    const { id, index } = req.params as { id: string; index: string };
    const actor: ClaimActor | undefined = req.user
      ? { id: req.user._id.toString(), role: req.user.role }
      : undefined;

    const { filePath, contentType } = await getClaimEvidenceDelivery(
      id,
      index,
      actor,
    );

    try {
      await stat(filePath);
    } catch {
      throw ApiError.notFound('Evidence not found', 'evidenceNotFound');
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    await new Promise<void>((resolve, reject) => {
      res.sendFile(
        filePath,
        // filePath is resolved inside the private uploads dir from a
        // validated filename; 'allow' keeps evidence working when the
        // configured UPLOAD_DIR itself contains a dot segment.
        { dotfiles: 'allow' },
        (error?: Error & { status?: number }) => {
          if (!error) {
            resolve();
            return;
          }
          if (error.status === 404 || (error as NodeJS.ErrnoException).code === 'ENOENT') {
            reject(ApiError.notFound('Evidence not found', 'evidenceNotFound'));
            return;
          }
          reject(error);
        },
      );
    });
  },
);
