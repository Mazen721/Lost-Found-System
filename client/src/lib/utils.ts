import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]!.charAt(0)}${parts[parts.length - 1]!.charAt(0)}`.toUpperCase();
}

const INTL_LOCALE = 'ar-EG-u-nu-latn';
const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();
const numberFormatterCache = new Map<string, Intl.NumberFormat>();

function formatterCacheKey(options?: object): string {
  return options ? JSON.stringify(options) : '';
}

function getDateFormatter(options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const effectiveOptions = options ?? { dateStyle: 'medium' };
  const key = formatterCacheKey(effectiveOptions);
  let formatter = dateFormatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(INTL_LOCALE, effectiveOptions);
    dateFormatterCache.set(key, formatter);
  }
  return formatter;
}

function getNumberFormatter(options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = formatterCacheKey(options);
  let formatter = numberFormatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(INTL_LOCALE, options);
    numberFormatterCache.set(key, formatter);
  }
  return formatter;
}

export function formatDate(value: string | Date, options?: Intl.DateTimeFormatOptions): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  return getDateFormatter(options).format(date);
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return getNumberFormatter(options).format(value);
}

/**
 * Applies Cloudinary delivery transforms to uploaded assets without
 * touching local or third-party URLs. Any `/upload/` asset path gets
 * auto format/quality and width-limited resizing so the browser fetches
 * the smallest useful rendition.
 */
export function optimizeImageUrl(url: string, width: number): string {
  if (!url) return url;
  const marker = '/upload/';
  const markerIndex = url.indexOf(marker);
  if (markerIndex === -1) return url;

  const afterUpload = url.slice(markerIndex + marker.length);
  const firstSegment = afterUpload.split('/')[0] ?? '';
  const alreadyTransformed = /(?:^|,)(?:f_auto|q_auto|w_\d+|c_limit)(?:,|$)/.test(firstSegment);
  if (alreadyTransformed) return url;

  return `${url.slice(0, markerIndex + marker.length)}f_auto,q_auto,w_${width},c_limit/${afterUpload}`;
}
