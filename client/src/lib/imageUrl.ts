/**
 * Thumbnail delivery for list views. Stored image URLs point at the full
 * (server-optimized, max 1600px) asset; for Cloudinary URLs we request a
 * small transformed variant instead (width-capped, auto quality/format,
 * CDN cached). Already-transformed URLs and non-Cloudinary URLs (local
 * uploads, third-party) pass through unchanged. Merged implementation:
 * main's thumbnailUrl contract with chore's already-transformed guard.
 */
export function thumbnailUrl(url: string, width = 480): string {
  if (!url) return url;
  const marker = '/upload/';
  const markerIndex = url.indexOf(marker);
  if (markerIndex === -1 || !url.includes('res.cloudinary.com')) {
    return url;
  }
  const afterUpload = url.slice(markerIndex + marker.length);
  const firstSegment = afterUpload.split('/')[0] ?? '';
  const alreadyTransformed =
    /(?:^|,)(?:f_auto|q_auto|w_\d+|c_limit)(?:,|$)/.test(firstSegment);
  if (alreadyTransformed) return url;
  return `${url.slice(0, markerIndex + marker.length)}w_${width},c_limit,q_auto,f_auto/${afterUpload}`;
}
