import { ArrowLeft, BadgeCheck, Clock3, PackageOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/shared/EmptyState';
import { ErrorState } from '@/components/shared/ErrorState';
import { LoadingState } from '@/components/shared/LoadingState';
import { PageHeader } from '@/components/shared/PageHeader';
import { ClaimForm } from '@/features/lost-found/claims/ClaimForm';
import { claimsApi } from '@/features/lost-found/claims/claimsApi';
import { useAuth } from '@/features/auth/AuthContext';
import { canClaimItem, findActiveClaim } from '@/features/lost-found/items/claimEligibility';
import { itemsApi } from '@/features/lost-found/items/itemsApi';
import { enumLabel } from '@/lib/labels';
import type { ItemStatus, LostFoundItem } from '@/types/lostFound';

const CLAIMABLE_STATUSES: readonly ItemStatus[] = [
  'OPEN',
  'MATCH_CONFIRMED',
  'CLAIM_UNDER_REVIEW',
];

const LINKABLE_LOST_STATUSES: readonly ItemStatus[] = ['OPEN', 'MATCH_CONFIRMED'];

function isClaimable(item: LostFoundItem): boolean {
  return item.reportType === 'FOUND' && CLAIMABLE_STATUSES.includes(item.status);
}

export function SubmitClaimPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const itemId = searchParams.get('itemId') ?? '';
  const linkedLostItemId = searchParams.get('linkedLostItemId') ?? '';
  const isClaimantRole = user?.role === 'STUDENT' || user?.role === 'EMPLOYEE';

  const itemQuery = useQuery({
    queryKey: ['lost-found-item', itemId],
    enabled: Boolean(itemId),
    queryFn: () => itemsApi.get(itemId),
  });

  const claimableQuery = useQuery({
    queryKey: ['lost-found-claimable-items'],
    enabled: !itemId,
    queryFn: () => itemsApi.list({ reportType: 'FOUND', limit: 100 }),
  });

  const myFoundQuery = useQuery({
    queryKey: ['lost-found-my-found-reports'],
    enabled: !itemId,
    queryFn: () => itemsApi.list({ mine: true, reportType: 'FOUND', limit: 100 }),
  });

  const lostQuery = useQuery({
    queryKey: ['lost-found-my-lost-reports'],
    queryFn: () => itemsApi.list({ mine: true, reportType: 'LOST', limit: 100 }),
  });

  const selectedItem = itemId ? itemQuery.data?.item ?? null : null;

  const myItemClaimsQuery = useQuery({
    queryKey: ['lost-found-claims', 'mine', 'item', selectedItem?.id],
    enabled: Boolean(
      selectedItem && isClaimantRole && selectedItem.reportType === 'FOUND',
    ),
    queryFn: () => {
      if (!selectedItem) throw new Error('Missing item');
      return claimsApi.list({ itemId: selectedItem.id, limit: 10 });
    },
  });

  const isLoading =
    itemQuery.isLoading ||
    claimableQuery.isLoading ||
    myFoundQuery.isLoading ||
    lostQuery.isLoading ||
    myItemClaimsQuery.isLoading;
  const hasError =
    itemQuery.isError ||
    claimableQuery.isError ||
    myFoundQuery.isError ||
    lostQuery.isError ||
    myItemClaimsQuery.isError;

  const ownFoundIds = new Set((myFoundQuery.data?.data ?? []).map((item) => item.id));
  const claimableItems = (claimableQuery.data?.data ?? []).filter(
    (item) => isClaimable(item) && !ownFoundIds.has(item.id) && canClaimItem(user, item),
  );
  const lostReports = (lostQuery.data?.data ?? []).filter((item) =>
    LINKABLE_LOST_STATUSES.includes(item.status),
  );
  const activeClaim = findActiveClaim(myItemClaimsQuery.data?.data ?? []);
  const selectedItemOwnedByUser = Boolean(
    selectedItem?.reporter?.id && user?.id && selectedItem.reporter.id === user.id,
  );
  const selectedItemClaimable = Boolean(
    selectedItem && isClaimable(selectedItem) && canClaimItem(user, selectedItem),
  );
  const activeClaimApproved = activeClaim?.status === 'APPROVED';

  return (
    <div className="space-y-6">
      <Link
        to="/lost-found"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
        {t('lostFound.backToBrowse')}
      </Link>

      <PageHeader
        eyebrow={t('lostFound.title')}
        title={t('claims.submitTitle')}
        description={t('claims.submitDescription')}
      />

      {isLoading ? <LoadingState label={t('common.loading')} /> : null}

      {!isLoading && hasError ? (
        <ErrorState
          title={t('errors.generic')}
          message={t('errors.network')}
          onRetry={() => {
            void itemQuery.refetch();
            void claimableQuery.refetch();
            void myFoundQuery.refetch();
            void lostQuery.refetch();
            void myItemClaimsQuery.refetch();
          }}
        />
      ) : null}

      {!isLoading && !hasError && itemId && !selectedItem ? (
        <ErrorState
          title={t('errors.notFoundTitle')}
          message={t('errors.notFoundDetailDesc')}
        />
      ) : null}

      {!isLoading && !hasError && selectedItem && !selectedItemClaimable && !activeClaim ? (
        <ErrorState
          title={t('errors.forbiddenTitle')}
          message={
            selectedItemOwnedByUser
              ? t('claims.cannotClaimOwnItem')
              : `${t('common.status')}: ${enumLabel('status', selectedItem.status)}`
          }
        />
      ) : null}

      {!isLoading && !hasError && selectedItem && activeClaim ? (
        <Card
          className={
            activeClaimApproved
              ? 'border-emerald-300/70 bg-emerald-50/60'
              : 'border-amber-300/70 bg-amber-50/60'
          }
        >
          <CardContent className="flex flex-col gap-4 pt-5 sm:flex-row sm:items-center">
            <span
              className={
                activeClaimApproved
                  ? 'flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-700'
                  : 'flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-amber-500/10 text-amber-700'
              }
            >
              <Clock3 className="h-6 w-6" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="font-display text-lg font-bold text-foreground">
                {t(
                  activeClaimApproved
                    ? 'lostFound.claimApprovedTitle'
                    : 'lostFound.claimActiveTitle',
                )}
              </h2>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {t(
                  activeClaimApproved
                    ? 'lostFound.claimApprovedDescription'
                    : 'lostFound.claimActiveDescription',
                )}
              </p>
            </div>
            <Link
              to="/lost-found/claims"
              className="inline-flex h-11 w-full shrink-0 items-center justify-center rounded-md border border-input bg-card px-6 text-sm font-medium shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground sm:w-auto"
            >
              {t('lostFound.claimViewMine')}
            </Link>
          </CardContent>
        </Card>
      ) : null}

      {!isLoading && !hasError && selectedItem && selectedItemClaimable && !activeClaim ? (
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2 text-base">
              <BadgeCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              {t('claims.title')}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-5">
            <ClaimForm
              key={selectedItem.id}
              claimableItems={[]}
              foundItem={selectedItem}
              lostReports={lostReports}
              defaultLinkedLostItemId={linkedLostItemId}
            />
          </CardContent>
        </Card>
      ) : null}

      {!isLoading && !hasError && !itemId && claimableItems.length === 0 ? (
        <EmptyState
          icon={PackageOpen}
          title={t('claims.noClaimsFound')}
          description={t('lostFound.noActiveAvailableDesc')}
        />
      ) : null}

      {!isLoading && !hasError && !itemId && claimableItems.length > 0 ? (
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2 text-base">
              <BadgeCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              {t('claims.title')}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-5">
            <ClaimForm
              claimableItems={claimableItems}
              foundItem={null}
              lostReports={lostReports}
              defaultLinkedLostItemId={linkedLostItemId}
            />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
