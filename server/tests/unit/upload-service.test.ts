import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

type UploadService = typeof import('../../src/shared/services/upload.service');
type ApiErrorClass = typeof import('../../src/shared/utils/ApiError').ApiError;

let uploadService: UploadService;
let ApiError: ApiErrorClass;
let tempRoot: string;

function multerFile(buffer: Buffer, mimetype = 'image/jpeg'): Express.Multer.File {
  return {
    fieldname: 'images',
    originalname: 'photo.jpg',
    encoding: '7bit',
    mimetype,
    size: buffer.length,
    buffer,
    destination: '',
    filename: '',
    path: '',
    stream: undefined as unknown as Express.Multer.File['stream'],
  };
}

async function sampleImage(
  width = 800,
  height = 600,
  format: 'jpeg' | 'png' | 'webp' = 'jpeg',
): Promise<Buffer> {
  const pipeline = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 40, g: 120, b: 200 },
    },
  });

  if (format === 'jpeg') {
    return pipeline
      .jpeg()
      .withExif({
        IFD0: {
          ImageDescription: 'Sensitive GPS 31.2001,29.9187',
          Copyright: 'Private Owner',
        },
      })
      .toBuffer();
  }

  if (format === 'png') {
    return pipeline.png().toBuffer();
  }

  return pipeline.webp().toBuffer();
}

const ENV_KEYS = [
  'NODE_ENV',
  'MONGODB_URI',
  'JWT_SECRET',
  'STORAGE_DRIVER',
  'UPLOAD_DIR',
  'PUBLIC_API_URL',
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
] as const;

const originalEnv = new Map<string, string | undefined>();

beforeAll(async () => {
  for (const key of ENV_KEYS) {
    originalEnv.set(key, process.env[key]);
  }

  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'campuscare-upload-test-'));

  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = 'mongodb://localhost:27017/campuscare-upload-unit';
  process.env.JWT_SECRET = 'upload-test-secret-with-32-plus-characters';
  process.env.STORAGE_DRIVER = 'local';
  process.env.UPLOAD_DIR = tempRoot;
  process.env.PUBLIC_API_URL = 'https://api.campuscare.test';
  process.env.CLOUDINARY_CLOUD_NAME = '';
  process.env.CLOUDINARY_API_KEY = '';
  process.env.CLOUDINARY_API_SECRET = '';

  uploadService = await import('../../src/shared/services/upload.service');
  ({ ApiError } = await import('../../src/shared/utils/ApiError'));
});

afterAll(async () => {
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true });
  }
  for (const [key, value] of originalEnv) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe('upload service hardening', () => {
  it('re-encodes images to webp, strips EXIF, downscales, and ignores the request base URL', async () => {
    const input = await sampleImage(2400, 1800, 'jpeg');
    const assets = await uploadService.uploadImages(
      [multerFile(input)],
      'https://evil-host.example',
    );
    const asset = assets[0]!;

    expect(asset.publicId).toMatch(/^local:/);
    expect(asset.url).toMatch(/^https:\/\/api\.campuscare\.test\/uploads\//);
    expect(asset.url).not.toContain('evil-host');

    const filename = asset.publicId.slice('local:'.length);
    const storedPath = path.join(uploadService.LOCAL_UPLOADS_DIR, filename);
    const storedBuffer = await readFile(storedPath);
    const metadata = await sharp(storedBuffer).metadata();

    expect(metadata.format).toBe('webp');
    expect(metadata.width).toBeLessThanOrEqual(1600);
    expect(metadata.height).toBeLessThanOrEqual(1600);
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();

    await uploadService.deleteImages([asset]);
    await expect(stat(storedPath)).rejects.toThrow();
  });

  it('rejects non-image and oversized-dimension payloads', async () => {
    await expect(
      uploadService.uploadImages([multerFile(Buffer.from('not an image at all'), 'image/jpeg')]),
    ).rejects.toMatchObject({ statusCode: 415, code: 'UPLOAD_INVALID' });

    const wide = await sampleImage(10001, 10, 'png');
    await expect(
      uploadService.uploadImages([multerFile(wide, 'image/png')]),
    ).rejects.toMatchObject({ statusCode: 400, code: 'UPLOAD_INVALID' });
  });

  it('stores private claim evidence outside the public uploads directory and resolves it safely', async () => {
    const input = await sampleImage(600, 400, 'png');
    const privateAssets = await uploadService.uploadImages(
      [multerFile(input, 'image/png')],
      { visibility: 'private' },
    );
    const asset = privateAssets[0]!;

    expect(asset.publicId).toMatch(/^local-private:/);
    expect(asset.url).not.toContain('/uploads/');

    const resolved = uploadService.resolvePrivateUploadPath(asset.publicId);
    expect(resolved).toBeTruthy();
    expect(resolved!.startsWith(uploadService.LOCAL_PRIVATE_UPLOADS_DIR)).toBe(true);
    expect(resolved!.startsWith(uploadService.LOCAL_UPLOADS_DIR)).toBe(false);
    await expect(stat(resolved!)).resolves.toBeTruthy();

    expect(uploadService.resolvePrivateUploadPath('../secret.webp')).toBeNull();
    expect(uploadService.resolvePrivateUploadPath('local:something.webp')).toBeNull();
    expect(uploadService.resolvePrivateUploadPath('folder/file.webp')).toBeNull();
    expect(uploadService.getSignedEvidenceUrl(asset)).toContain('/api/v1/lost-found/claims/evidence/');

    await uploadService.deleteImages([asset]);
    await expect(stat(resolved!)).rejects.toThrow();
  });

  it('deleteImages swallows individual deletion errors with a warning', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      await expect(
        uploadService.deleteImages([
          { url: 'https://example.test/a.webp', publicId: 'local:missing-file.webp' },
        ]),
      ).resolves.toBeUndefined();
      expect(warning).toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it('exposes the ApiError contract used by upload rejections', () => {
    expect(ApiError).toBeDefined();
  });
});
