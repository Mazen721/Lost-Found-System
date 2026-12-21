import { lazy, Suspense } from 'react';
import { LoadingState } from '@/components/shared/LoadingState';
import { AdminCharts } from '@/features/dashboard/AdminCharts';
import { AdminGovernanceLedgers } from '@/features/dashboard/AdminGovernanceLedgers';
import { AdminSummaryGrid } from '@/features/dashboard/AdminSummaryGrid';
import { RecentItemsStrip } from '@/features/dashboard/RecentItemsStrip';
import { StaleItemsAlert } from '@/features/dashboard/StaleItemsAlert';
import { UrgentQueuePanel } from '@/features/dashboard/UrgentQueuePanel';
import type { AdminDashboard as AdminDashboardData } from '@/types/dashboard';

const ActivityChart = lazy(() =>
  import('@/features/dashboard/ActivityChart').then((module) => ({
    default: module.ActivityChart,
  })),
);

/**
 * Whole-system command board for Super Admins: executive domain monitors,
 * the same urgent Lost & Found queue and recent items the manager works
 * from, building/role analytics, and the governance ledgers.
 */
export function AdminDashboard({ data }: { data: AdminDashboardData }) {
  const { totals, analytics } = data;

  return (
    <div className="space-y-7">
      <AdminSummaryGrid totals={totals} />
      {/* Spec 011: stale-items alert, only when staleCount > 0. */}
      <StaleItemsAlert staleCount={data.staleCount} />
      {/* Spec 009: the value cards moved to the Statistics page. */}
      <UrgentQueuePanel queue={data.urgentQueue} />
      <RecentItemsStrip items={data.recentItems} />
      <Suspense fallback={<LoadingState />}>
        <ActivityChart />
      </Suspense>
      {analytics ? <AdminCharts analytics={analytics} /> : null}
      <AdminGovernanceLedgers totals={totals} />
    </div>
  );
}
