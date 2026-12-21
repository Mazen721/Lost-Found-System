import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { v2 as cloudinary, type UploadApiOptions, type UploadApiResponse } from 'cloudinary';
import sharp from 'sharp';
import { env } from '../../config/env';
import type { ImageAsset } from '../schemas/image.schema';
import { ApiError } from '../utils/ApiError';

const UPLOAD_TIMEOUT_MS = 15_000;
const MAX_IMAGE_DIMENSION = 10_000;
const MAX_IMAGE_PIXELS = MAX_IMAGE_DIMENSION * MAX_IMAGE_DIMENSION;
const ALLOWED_IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp']);
const RESIZED_MAX_DIMENSION = 1600;
const WEBP_QUALITY = 80;

const DEFAULT_UPLOADS_ROOT = path.resolve(__dirname, '../../../uploads');
const UPLOADS_ROOT = env.UPLOAD_DIR ? path.resolve(env.UPLOAD_DIR) : DEFAULT_UPLOADS_ROOT;

/**
 * Public item photos. `app.ts` serves this directory at `/uploads` in local
 * development mode.
 */
export const LOCAL_UPLOADS_DIR = path.join(UPLOADS_ROOT, 'items');

/**
 * Private claim evidence. Kept outside the public `/uploads` static root.
 */
export const LOCAL_PRIVATE_UPLOADS_DIR = path.join(UPLOADS_ROOT, 'claims-private');

const LOCAL_PUBLIC_PREFIX = 'local:';
const LOCAL_PRIVATE_PREFIX = 'local-private:';
const PRIVATE_EVIDENCE_ROUTE_PREFIX = '/api/v1/lost-found/claims/evidence/';

export type UploadVisibility = 'public' | 'private';

export interface UploadImagesOptions {
  visibility?: UploadVisibility;
  /**
   * @deprecated Ignored. Public URLs are built from PUBLIC_API_URL so the
   * request Host header can never influence stored asset URLs.
   */
  baseUrl?: string;
}

let cloudinaryConfigured = false;

function configureCloudinary(): void {
  if (cloudinaryConfigured || !env.CLOUDINARY_CONFIGURED) {
    return;
  }

  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
  cloudinaryConfigured = true;
}

function usesCloudinary(): boolean {
  if (env.STORAGE_DRIVER === 'local') {
    return false;
  }
  return env.CLOUDINARY_CONFIGURED;
}

function assertLocalStorageAllowed(): void {
  if (env.IS_PRODUCTION && !(env.STORAGE_DRIVER === 'local' && env.UPLOAD_DIR)) {
    throw new ApiError(
      503,
      'UPLOAD_UNAVAILABLE',
      'Image uploads are not configured on this server yet. Please try again later.',
      'uploadUnavailable',
    );
  }
}

function publicOrigin(): string {
  const configured = env.PUBLIC_API_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  return `http://localhost:${env.PORT}`;
}

function invalidUploadError(
  message = 'Only JPEG, PNG and WebP images are allowed. Please choose a different file.',
): ApiError {
  return new ApiError(415, 'UPLOAD_INVALID', message, 'uploadInvalid');
}

async function processImage(file: Express.Multer.File): Promise<Buffer> {
  if (!file.buffer || file.buffer.length === 0) {
    throw invalidUploadError('The uploaded file is empty. Please choose a different image.');
  }

  try {
    const metadata = await sharp(file.buffer, {
      limitInputPixels: MAX_IMAGE_PIXELS,
    }).metadata();

    if (!metadata.format || !ALLOWED_IMAGE_FORMATS.has(metadata.format)) {
      throw invalidUploadError();
    }

    if (!metadata.width || !metadata.height) {
      throw invalidUploadError('The uploaded file is not a valid image.');
    }

    if (metadata.width > MAX_IMAGE_DIMENSION || metadata.height > MAX_IMAGE_DIMENSION) {
      throw new ApiError(
        400,
        'UPLOAD_INVALID',
        'Image dimensions must not exceed 10000×10000 pixels.',
        'uploadInvalid',
      );
    }

    return await sharp(file.buffer, {
      limitInputPixels: MAX_IMAGE_PIXELS,
    })
      .rotate()
      .resize({
        width: RESIZED_MAX_DIMENSION,
        height: RESIZED_MAX_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw invalidUploadError('The uploaded file is not a valid JPEG, PNG or WebP image.');
  }
}

function withUploadTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new ApiError(
          503,
          'UPLOAD_UNAVAILABLE',
          'Image upload timed out. Please try again.',
          'uploadUnavailable',
        ),
      );
    }, timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function uploadToCloudinary(
  buffer: Buffer,
  visibility: UploadVisibility,
): Promise<ImageAsset> {
  configureCloudinary();

  const options: UploadApiOptions =
    visibility === 'private'
      ? {
          folder: 'campuscare/claims',
          resource_type: 'image',
          type: 'authenticated',
        }
      : {
          folder: 'campuscare/items',
          resource_type: 'image',
        };

  const uploadPromise = new Promise<UploadApiResponse>((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(options, (error, uploaded) => {
      if (error || !uploaded) {
        reject(error ?? new Error('Cloudinary returned an empty upload result'));
        return;
      }
      resolve(uploaded);
    });

    uploadStream.on('error', (error) => reject(error));
    uploadStream.end(buffer);
  });

  const result = await withUploadTimeout(uploadPromise, UPLOAD_TIMEOUT_MS);

  return { url: result.secure_url, publicId: result.public_id };
}

async function uploadToLocalDisk(
  buffer: Buffer,
  visibility: UploadVisibility,
): Promise<ImageAsset> {
  assertLocalStorageAllowed();

  const filename = `${randomUUID()}.webp`;

  if (visibility === 'private') {
    await mkdir(LOCAL_PRIVATE_UPLOADS_DIR, { recursive: true });
    await writeFile(path.join(LOCAL_PRIVATE_UPLOADS_DIR, filename), buffer);

    return {
      url: `${PRIVATE_EVIDENCE_ROUTE_PREFIX}${filename}`,
      publicId: `${LOCAL_PRIVATE_PREFIX}${filename}`,
    };
  }

  await mkdir(LOCAL_UPLOADS_DIR, { recursive: true });
  await writeFile(path.join(LOCAL_UPLOADS_DIR, filename), buffer);

  return {
    url: `${publicOrigin()}/uploads/${filename}`,
    publicId: `${LOCAL_PUBLIC_PREFIX}${filename}`,
  };
}

function resolveUploadOptions(
  optionsOrBaseUrl?: UploadImagesOptions | string,
): Required<Pick<UploadImagesOptions, 'visibility'>> {
  if (typeof optionsOrBaseUrl === 'string') {
    return {
      visibility: optionsOrBaseUrl === 'private' ? 'private' : 'public',
    };
  }

  return { visibility: optionsOrBaseUrl?.visibility ?? 'public' };
}

/**
 * Uploads request/claim/report images. Every image is decoded, dimension
 * checked, auto-rotated and re-encoded to metadata-free WebP before storage.
 */
export async function uploadImages(
  files: Express.Multer.File[],
  optionsOrBaseUrl?: UploadImagesOptions | string,
): Promise<ImageAsset[]> {
  if (files.length === 0) {
    return [];
  }

  const { visibility } = resolveUploadOptions(optionsOrBaseUrl);
  const uploaded: ImageAsset[] = [];

  try {
    for (const file of files) {
      const processed = await processImage(file);
      const asset = usesCloudinary()
        ? await uploadToCloudinary(processed, visibility)
        : await uploadToLocalDisk(processed, visibility);
      uploaded.push(asset);
    }
    return uploaded;
  } catch (error) {
    await deleteImages(uploaded);
    throw error;
  }
}

function isSafeFilename(filename: string): boolean {
  return (
    filename.length > 0 &&
    filename !== '.' &&
    !filename.includes('..') &&
    !filename.includes('/') &&
    !filename.includes('\\') &&
    !filename.includes('\0')
  );
}

/**
 * Resolves a private local evidence asset to an absolute filesystem path.
 * Returns null for unknown or unsafe public ids.
 */
export function resolvePrivateUploadPath(publicId: string): string | null {
  if (typeof publicId !== 'string' || publicId.length === 0) {
    return null;
  }

  let filename = publicId;
  if (filename.startsWith(LOCAL_PRIVATE_PREFIX)) {
    filename = filename.slice(LOCAL_PRIVATE_PREFIX.length);
  } else if (filename.startsWith(LOCAL_PUBLIC_PREFIX)) {
    return null;
  }

  if (!isSafeFilename(filename)) {
    return null;
  }

  return path.join(LOCAL_PRIVATE_UPLOADS_DIR, filename);
}

function resolvePublicUploadPath(publicId: string): string | null {
  if (!publicId.startsWith(LOCAL_PUBLIC_PREFIX)) {
    return null;
  }

  const filename = publicId.slice(LOCAL_PUBLIC_PREFIX.length);
  if (!isSafeFilename(filename)) {
    return null;
  }

  return path.join(LOCAL_UPLOADS_DIR, filename);
}

/**
 * Returns a browser-usable URL for a private evidence asset: an authenticated,
 * signed Cloudinary URL or the authenticated API evidence route for local
 * storage. Callers must still authorize the claimant/staff member first.
 */
export function getSignedEvidenceUrl(asset: ImageAsset): string {
  const publicId = asset.publicId ?? '';

  if (publicId.startsWith(LOCAL_PRIVATE_PREFIX)) {
    const filename = publicId.slice(LOCAL_PRIVATE_PREFIX.length);
    return `${PRIVATE_EVIDENCE_ROUTE_PREFIX}${encodeURIComponent(filename)}`;
  }

  if (publicId.startsWith(LOCAL_PUBLIC_PREFIX) || !env.CLOUDINARY_CONFIGURED) {
    return asset.url;
  }

  configureCloudinary();
  return cloudinary.url(publicId, {
    type: 'authenticated',
    sign_url: true,
    secure: true,
    expires_at: Math.floor(Date.now() / 1000) + 15 * 60,
  });
}

/**
 * Removes uploaded assets (for rollback when a create operation fails). Each
 * deletion is best-effort; errors are logged and never propagated.
 */
export async function deleteImages(assets: ImageAsset[]): Promise<void> {
  if (assets.length === 0) {
    return;
  }

  await Promise.all(
    assets.map(async (asset) => {
      try {
        const publicId = asset.publicId;
        if (!publicId) {
          return;
        }

        if (publicId.startsWith(LOCAL_PRIVATE_PREFIX)) {
          const filePath = resolvePrivateUploadPath(publicId);
          if (filePath) {
            await unlink(filePath);
          }
          return;
        }

        if (publicId.startsWith(LOCAL_PUBLIC_PREFIX)) {
          const filePath = resolvePublicUploadPath(publicId);
          if (filePath) {
            await unlink(filePath);
          }
          return;
        }

        if (!env.CLOUDINARY_CONFIGURED) {
          return;
        }

        configureCloudinary();
        const type = publicId.startsWith('campuscare/claims/') ? 'authenticated' : 'upload';
        await cloudinary.uploader.destroy(publicId, {
          resource_type: 'image',
          type,
        });
      } catch (error) {
        console.warn('[campuscare] failed to delete uploaded image', asset.publicId, error);
      }
    }),
  );
}
