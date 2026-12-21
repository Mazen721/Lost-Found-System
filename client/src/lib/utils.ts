import { clsx, type ClassValue } from 'clsx';
import { thumbnailUrl } from '@/lib/imageUrl';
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
 * touching local or third-party URLs. Delegates to thumbnailUrl so list
 * views and ItemImage share one transform implementation.
 */
export function optimizeImageUrl(url: string, width: number): string {
  return thumbnailUrl(url, width);
}
