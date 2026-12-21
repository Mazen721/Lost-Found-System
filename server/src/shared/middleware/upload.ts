import multer from 'multer';
import { IMAGE_MAX_COUNT, IMAGE_MIME_TYPES } from '../../config/constants';
import { ApiError } from '../utils/ApiError';

const allowedMimeTypes = new Set<string>(IMAGE_MIME_TYPES);

/**
 * Raw phone photos can be up to 25 MB (main-side image rule); the upload service re-encodes and
 * compresses every image to WebP before storing it.
 */
export const UPLOAD_MAX_FILE_BYTES = 25 * 1024 * 1024;

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: UPLOAD_MAX_FILE_BYTES,
    files: IMAGE_MAX_COUNT,
  },
  fileFilter: (_req, file, callback) => {
    if (!allowedMimeTypes.has(file.mimetype)) {
      callback(
        new ApiError(
          415,
          'UPLOAD_INVALID',
          'Only JPEG, PNG and WebP images are allowed. Please choose a different file.',
          'uploadInvalid',
        ),
      );
      return;
    }

    callback(null, true);
  },
});

/**
 * Accepts up to three images in the multipart field `images`. Files stay in
 * memory until the service validates, re-encodes and stores them.
 */
export const uploadRequestImages = imageUpload.array('images', IMAGE_MAX_COUNT);
