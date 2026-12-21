import { AlertTriangle, Loader2, RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { BrandMark } from '@/components/shared/BrandMark';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/AuthContext';
import type { Role } from '@/types/auth';

interface ProtectedRouteProps {
  allowedRoles?: Role[];
  /** Where a signed-in user with a disallowed role is sent. */
  redirectTo?: string;
}

export function ProtectedRoute({ allowedRoles, redirectTo = '/forbidden' }: ProtectedRouteProps) {
  const { t } = useTranslation();
  const { user, isRestoring, restoreError, retryRestore } = useAuth();
  const location = useLocation();

  if (isRestoring) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-8 bg-background px-4">
        <BrandMark />
        <div role="status" aria-live="polite" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
          {t('auth.restoringSession')}
        </div>
      </main>
    );
  }

  if (restoreError) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background px-4">
        <BrandMark />
        <div
          role="alert"
          className="flex w-full max-w-md flex-col items-center gap-3 rounded-xl border border-destructive/25 bg-card px-6 py-6 text-center shadow-panel"
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          </span>
          <p className="text-sm font-semibold leading-relaxed text-foreground">
            {t('auth.restoreFailed')}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">{restoreError}</p>
          <Button type="button" onClick={() => void retryRestore()} disabled={isRestoring}>
            <RotateCw className="h-4 w-4" aria-hidden="true" />
            {t('common.retry')}
          </Button>
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return <Navigate to={redirectTo} replace />;
  }

  return <Outlet />;
}
