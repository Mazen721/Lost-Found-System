import { ArchiveX } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/AuthContext';
import { itemsApi } from '@/features/lost-found/items/itemsApi';
import { getErrorMessage } from '@/lib/api';
import { isStaffRole } from '@/lib/permissions';
import { invalidateLostFoundCaches } from '@/lib/queryInvalidation';
import type { LostFoundItem } from '@/types/lostFound';

interface CloseItemButtonProps {
  item: LostFoundItem;
}

export function CloseItemButton({ item }: CloseItemButtonProps) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const isReporter = item.reporter?.id === user?.id;
  const isStaff = isStaffRole(user?.role);
  const isFinalStatus = item.status === 'RETURNED' || item.status === 'CLOSED';
  const reporterCanClose =
    isReporter && item.reportType === 'LOST' && item.status === 'OPEN';
  const canClose = !isFinalStatus && (isStaff || reporterCanClose);

  const closeMutation = useMutation({
    mutationFn: () => itemsApi.close(item.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['lost-found-item', item.id] });
      await invalidateLostFoundCaches(queryClient);
      toast.success(t('lostFound.itemClosedSuccess'));
      setOpen(false);
    },
    onError: (error) => {
      toast.error(getErrorMessage(error));
    },
  });

  if (!canClose) return null;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="text-destructive hover:bg-destructive/10"
        onClick={() => setOpen(true)}
      >
        <ArchiveX className="h-4 w-4" aria-hidden="true" />
        {isStaff ? t('lostFound.closeItem') : t('lostFound.closeReport')}
      </Button>

      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t('lostFound.closeConfirmTitle')}
        description={
          isStaff
            ? t('lostFound.closeConfirmManager')
            : t('lostFound.closeConfirmReporter')
        }
        confirmLabel={t('lostFound.closeReport')}
        tone="destructive"
        isLoading={closeMutation.isPending}
        onConfirm={() => {
          closeMutation.mutate();
        }}
      />
    </>
  );
}
