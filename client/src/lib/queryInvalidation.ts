import type { QueryClient } from '@tanstack/react-query';

const LOST_FOUND_INVALIDATION_KEYS = [
  ['lost-found-items'],
  ['lost-found-claims'],
  ['lost-found-matches'],
  ['dashboard'],
] as const;

/**
 * Shared cache invalidation for mutations that change the Lost & Found
 * state machine (reports, claims, handovers, matches). Keeping the list
 * in one place prevents stale dashboards and browse pages.
 */
export function invalidateLostFoundCaches(queryClient: QueryClient): Promise<void> {
  return Promise.all(
    LOST_FOUND_INVALIDATION_KEYS.map((queryKey) =>
      queryClient.invalidateQueries({ queryKey: [...queryKey] }),
    ),
  ).then(() => undefined);
}
