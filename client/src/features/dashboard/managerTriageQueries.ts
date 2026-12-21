import { claimsApi } from '@/features/lost-found/claims/claimsApi';
import { matchesApi } from '@/features/lost-found/matches/matchesApi';

export const MANAGER_TRIAGE_CLAIMS_QUERY_KEY = [
  'lost-found-claims',
  'manager-dashboard-triage',
] as const;

export const MANAGER_TRIAGE_MATCHES_QUERY_KEY = [
  'lost-found-matches',
  'manager-dashboard-triage',
] as const;

export async function fetchManagerTriageClaims() {
  const [verifying, pending, approved] = await Promise.all([
    claimsApi.list({ status: 'UNDER_VERIFICATION', limit: 5 }),
    claimsApi.list({ status: 'PENDING_REVIEW', limit: 5 }),
    claimsApi.list({ status: 'APPROVED', limit: 5 }),
  ]);
  const items = [...verifying.data, ...pending.data, ...approved.data]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 5);
  return {
    items,
    total: verifying.total + pending.total + approved.total,
  };
}

export function fetchManagerTriageMatches() {
  return matchesApi.list({ status: 'SUGGESTED', limit: 5 });
}
