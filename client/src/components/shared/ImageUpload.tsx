import { ImagePlus, Loader2, X } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_DIMENSION = 1600;
const INITIAL_QUALITY = 0.82;
const TARGET_BYTES = 400 * 1024;
const MIN_QUALITY = 0.56;

function loadImageElement(file: File): Promise<{ image: HTMLImageElement; cleanup: () => void }> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ image, cleanup: () => URL.revokeObjectURL(url) });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Unable to decode image'));
    };
    image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Unable to encode image'));
        }
      },
      type,
      quality,
    );
  });
}

async function compressImageFile(file: File): Promise<File> {
  const { image, cleanup } = await loadImageElement(file);
  try {
    const scale = Math.min(1, MAX_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Canvas is not supported');
    }
    context.drawImage(image, 0, 0, width, height);

    let quality = INITIAL_QUALITY;
    let blob = await canvasToBlob(canvas, 'image/webp', quality);
    if (blob.type !== 'image/webp') {
      blob = await canvasToBlob(canvas, 'image/jpeg', quality);
    }
    while (blob.size > TARGET_BYTES && quality > MIN_QUALITY) {
      quality = Math.max(MIN_QUALITY, quality - 0.08);
      const nextBlob = await canvasToBlob(
        canvas,
        blob.type === 'image/webp' ? 'image/webp' : 'image/jpeg',
        quality,
      );
      if (nextBlob.size >= blob.size) break;
      blob = nextBlob;
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
    const extension = blob.type === 'image/png' ? 'png' : blob.type === 'image/jpeg' ? 'jpg' : 'webp';
    const compressed = new File([blob], `${baseName}.${extension}`, {
      type: blob.type,
      lastModified: Date.now(),
    });

    if (compressed.size >= file.size && scale >= 1) {
      return file;
    }
    return compressed;
  } finally {
    cleanup();
  }
}

interface ImageUploadProps {
  files: File[];
  onChange: (files: File[]) => void;
  maxFiles?: number;
  disabled?: boolean;
  error?: string;
}

interface PreviewItem {
  file: File;
  url: string;
}

export function ImageUpload({
  files,
  onChange,
  maxFiles = 3,
  disabled = false,
  error,
}: ImageUploadProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [previews, setPreviews] = useState<PreviewItem[]>([]);

  useEffect(() => {
    const nextPreviews = files.map((file) => ({
      file,
      url: URL.createObjectURL(file),
    }));
    setPreviews(nextPreviews);
    return () => {
      nextPreviews.forEach((preview) => URL.revokeObjectURL(preview.url));
    };
  }, [files]);

  const addFiles = async (incoming: FileList | File[]) => {
    const candidates = Array.from(incoming);
    const accepted: File[] = [];
    let message: string | null = null;

    for (const file of candidates) {
      if (files.length + accepted.length >= maxFiles) {
        message = t('serverErrors.uploadMaxFiles', { max: maxFiles });
        break;
      }
      if (!ACCEPTED_TYPES.includes(file.type)) {
        message = t('serverErrors.uploadInvalid');
        continue;
      }
      if (file.size > MAX_SOURCE_BYTES) {
        message = t('serverErrors.uploadTooLarge');
        continue;
      }

      try {
        const compressed = await compressImageFile(file);
        if (compressed.size > MAX_BYTES) {
          message = t('serverErrors.uploadTooLarge');
          continue;
        }
        accepted.push(compressed);
      } catch {
        message = t('serverErrors.uploadInvalid');
      }
    }

    if (accepted.length > 0) {
      onChange([...files, ...accepted]);
    }
    setLocalError(message);
    if (inputRef.current) inputRef.current.value = '';
  };

  const processFiles = (incoming: FileList | File[]) => {
    if (disabled || processing) return;
    setProcessing(true);
    setLocalError(null);
    void addFiles(incoming).finally(() => setProcessing(false));
  };

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) processFiles(event.target.files);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    processFiles(event.dataTransfer.files);
  };

  const removeFile = (index: number) => {
    onChange(files.filter((_, fileIndex) => fileIndex !== index));
    setLocalError(null);
  };

  const displayError = error ?? localError;

  return (
    <div className="space-y-3">
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={ACCEPTED_TYPES.join(',')}
        multiple
        className="sr-only"
        onChange={handleInputChange}
        disabled={disabled || processing}
      />

      <div
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={cn(
          'rounded-lg border border-dashed border-input bg-muted/20 px-4 py-5 text-center transition-colors',
          dragging && 'border-primary bg-primary/5',
          (disabled || processing) && 'opacity-60',
        )}
      >
        <div className="mx-auto flex max-w-sm flex-col items-center gap-2">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-card text-primary shadow-sm">
            {processing ? (
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            ) : (
              <ImagePlus className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
            )}
          </span>
          <p className="text-sm font-medium text-foreground">
            {t('common.upload')}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t('common.uploadSpecs', { max: maxFiles })}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-1"
            onClick={() => inputRef.current?.click()}
            disabled={disabled || processing || files.length >= maxFiles}
          >
            {t('common.upload')}
          </Button>
          <p className="text-[11px] text-muted-foreground">
            {files.length} / {maxFiles}
          </p>
        </div>
      </div>

      {previews.length > 0 ? (
        <ul className="grid grid-cols-3 gap-2" aria-label={t('common.preview')}>
          {previews.map((preview, index) => (
            <li
              key={`${preview.file.name}-${preview.file.lastModified}-${index}`}
              className="group relative aspect-square overflow-hidden rounded-md border bg-muted"
            >
              <img
                src={preview.url}
                alt={preview.file.name}
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                onClick={() => removeFile(index)}
                disabled={disabled || processing}
                aria-label={t('common.remove')}
                className="absolute end-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-stone-950/75 text-white transition-colors hover:bg-destructive focus-visible:ring-2 focus-visible:ring-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {displayError ? (
        <p className="text-xs font-medium text-destructive" role="alert">
          {displayError}
        </p>
      ) : null}
    </div>
  );
}
