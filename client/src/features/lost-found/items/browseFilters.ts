import {
  ITEM_STATUSES,
  LOST_FOUND_CATEGORIES,
  REPORT_TYPES,
  type ItemStatus,
  type LostFoundCategory,
  type ReportType,
} from '@/types/lostFound';

export interface ItemFilterState {
  q: string;
  reportType: 'ALL' | ReportType;
  category: 'ALL' | LostFoundCategory;
  building: string;
  color: string;
  brand: string;
  status: 'ALL' | ItemStatus;
  from: string;
  to: string;
}

export const EMPTY_ITEM_FILTERS: ItemFilterState = {
  q: '',
  reportType: 'ALL',
  category: 'ALL',
  building: '',
  color: '',
  brand: '',
  status: 'ALL',
  from: '',
  to: '',
};

/**
 * Builds the Browse page's initial filter state from the URL — the landing
 * contract for the home hero (spec 006): its search submits `?q=` and its
 * category chips submit `?category=`. The URL is untrusted input, so an
 * unrecognised category falls back to ALL instead of reaching the API.
 */
export function initialBrowseFilters(searchParams: URLSearchParams): ItemFilterState {
  const categoryParam = searchParams.get('category');
  const category = LOST_FOUND_CATEGORIES.find((entry) => entry === categoryParam);

  return {
    ...EMPTY_ITEM_FILTERS,
    q: searchParams.get('q') ?? '',
    category: category ?? 'ALL',
  };
}

function parseCategory(value: string | null): 'ALL' | LostFoundCategory {
  return LOST_FOUND_CATEGORIES.find((entry) => entry === value) ?? 'ALL';
}

function parseReportType(value: string | null): 'ALL' | ReportType {
  return REPORT_TYPES.find((entry) => entry === value) ?? 'ALL';
}

function parseStatus(value: string | null): 'ALL' | ItemStatus {
  return ITEM_STATUSES.find((entry) => entry === value) ?? 'ALL';
}

/** Full Browse URL state (spec 006 + case review URL sync). */
export function browseFiltersFromSearchParams(searchParams: URLSearchParams): ItemFilterState {
  return {
    q: searchParams.get('q') ?? '',
    reportType: parseReportType(searchParams.get('reportType')),
    category: parseCategory(searchParams.get('category')),
    building: searchParams.get('building') ?? '',
    color: searchParams.get('color') ?? '',
    brand: searchParams.get('brand') ?? '',
    status: parseStatus(searchParams.get('status')),
    from: searchParams.get('from') ?? '',
    to: searchParams.get('to') ?? '',
  };
}

export function browsePageFromSearchParams(searchParams: URLSearchParams): number {
  const page = Number.parseInt(searchParams.get('page') ?? '1', 10);
  return Number.isFinite(page) && page >= 1 ? page : 1;
}

export function browseSearchParamsFromState(
  filters: ItemFilterState,
  page: number,
): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.reportType !== 'ALL') params.set('reportType', filters.reportType);
  if (filters.category !== 'ALL') params.set('category', filters.category);
  if (filters.building) params.set('building', filters.building);
  if (filters.color) params.set('color', filters.color);
  if (filters.brand) params.set('brand', filters.brand);
  if (filters.status !== 'ALL') params.set('status', filters.status);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (page > 1) params.set('page', String(page));
  return params;
}

/** Home-hero search target: Browse with the typed query applied. */
export function browsePathForQuery(query: string): string {
  const trimmed = query.trim();
  if (!trimmed) return '/lost-found';
  return `/lost-found?${new URLSearchParams({ q: trimmed }).toString()}`;
}

/** Home-hero category-chip target: Browse filtered to one category. */
export function browsePathForCategory(category: 'ALL' | LostFoundCategory): string {
  if (category === 'ALL') return '/lost-found';
  return `/lost-found?${new URLSearchParams({ category }).toString()}`;
}
