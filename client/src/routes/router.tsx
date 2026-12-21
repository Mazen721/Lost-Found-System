import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/shared/AppShell';
import { LoadingState } from '@/components/shared/LoadingState';
import { landingPathForRole } from '@/components/shared/navigation';
import { useAuth } from '@/features/auth/AuthContext';
import { ProtectedRoute } from '@/routes/ProtectedRoute';

const LoginPage = lazy(() =>
  import('@/features/auth/LoginPage').then((module) => ({ default: module.LoginPage })),
);
const ProfilePage = lazy(() =>
  import('@/features/auth/ProfilePage').then((module) => ({ default: module.ProfilePage })),
);
const DashboardPage = lazy(() =>
  import('@/features/dashboard/DashboardPage').then((module) => ({
    default: module.DashboardPage,
  })),
);
const StatisticsPage = lazy(() =>
  import('@/features/dashboard/StatisticsPage').then((module) => ({
    default: module.StatisticsPage,
  })),
);
const HomePage = lazy(() =>
  import('@/features/home/HomePage').then((module) => ({ default: module.HomePage })),
);
const LocationsPage = lazy(() =>
  import('@/features/locations/LocationsPage').then((module) => ({
    default: module.LocationsPage,
  })),
);
const AllReportsPage = lazy(() =>
  import('@/features/lost-found/items/AllReportsPage').then((module) => ({
    default: module.AllReportsPage,
  })),
);
const ArchivedReportsPage = lazy(() =>
  import('@/features/lost-found/items/ArchivedReportsPage').then((module) => ({
    default: module.ArchivedReportsPage,
  })),
);
const BrowseItemsPage = lazy(() =>
  import('@/features/lost-found/items/BrowseItemsPage').then((module) => ({
    default: module.BrowseItemsPage,
  })),
);
const ItemDetailPage = lazy(() =>
  import('@/features/lost-found/items/ItemDetailPage').then((module) => ({
    default: module.ItemDetailPage,
  })),
);
const MyReportsPage = lazy(() =>
  import('@/features/lost-found/items/MyReportsPage').then((module) => ({
    default: module.MyReportsPage,
  })),
);
const ReportItemPage = lazy(() =>
  import('@/features/lost-found/items/ReportItemPage').then((module) => ({
    default: module.ReportItemPage,
  })),
);
const ClaimDetailPage = lazy(() =>
  import('@/features/lost-found/claims/ClaimDetailPage').then((module) => ({
    default: module.ClaimDetailPage,
  })),
);
const ClaimsPage = lazy(() =>
  import('@/features/lost-found/claims/ClaimsPage').then((module) => ({
    default: module.ClaimsPage,
  })),
);
const HandoversPage = lazy(() =>
  import('@/features/lost-found/claims/HandoversPage').then((module) => ({
    default: module.HandoversPage,
  })),
);
const SubmitClaimPage = lazy(() =>
  import('@/features/lost-found/claims/SubmitClaimPage').then((module) => ({
    default: module.SubmitClaimPage,
  })),
);
const MatchSuggestionsPage = lazy(() =>
  import('@/features/lost-found/matches/MatchSuggestionsPage').then((module) => ({
    default: module.MatchSuggestionsPage,
  })),
);
const PostingModerationPage = lazy(() =>
  import('@/features/moderation/PostingModerationPage').then((module) => ({
    default: module.PostingModerationPage,
  })),
);
const UsersPage = lazy(() =>
  import('@/features/users/UsersPage').then((module) => ({ default: module.UsersPage })),
);
const ActivityLogsPage = lazy(() =>
  import('@/features/activity-logs/ActivityLogsPage').then((module) => ({
    default: module.ActivityLogsPage,
  })),
);
const ForbiddenPage = lazy(() =>
  import('@/routes/ForbiddenPage').then((module) => ({ default: module.ForbiddenPage })),
);
const NotFoundPage = lazy(() =>
  import('@/routes/NotFoundPage').then((module) => ({ default: module.NotFoundPage })),
);

/** Spec 007: the index route lands each role on its own home. */
function LandingRedirect() {
  const { user } = useAuth();
  if (!user) return null;
  return <Navigate to={landingPathForRole(user.role)} replace />;
}

export function AppRouter() {
  return (
    <Suspense fallback={<LoadingState />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />

      <Route element={<ProtectedRoute />}>
        <Route element={<AppShell />}>
          <Route index element={<LandingRedirect />} />
          <Route
            element={
              <ProtectedRoute
                allowedRoles={['STUDENT', 'EMPLOYEE']}
                redirectTo="/dashboard"
              />
            }
          >
            <Route path="home" element={<HomePage />} />
          </Route>
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="forbidden" element={<ForbiddenPage />} />

          <Route element={<ProtectedRoute allowedRoles={['SUPER_ADMIN']} />}>
            <Route path="users" element={<UsersPage />} />
            <Route path="locations" element={<LocationsPage />} />
            <Route path="activity-logs" element={<ActivityLogsPage />} />
            <Route path="posting-moderation" element={<PostingModerationPage />} />
          </Route>

          {/* Spec 003: SUPER_ADMIN no longer gets the report option; a
              direct visit to the report route lands on the dashboard. */}
          <Route
            element={
              <ProtectedRoute
                allowedRoles={['STUDENT', 'EMPLOYEE', 'LOST_FOUND_MANAGER']}
                redirectTo="/dashboard"
              />
            }
          >
            <Route path="lost-found/report" element={<ReportItemPage />} />
          </Route>

          <Route element={<ProtectedRoute allowedRoles={['STUDENT', 'EMPLOYEE']} />}>
            <Route path="lost-found/my-reports" element={<MyReportsPage />} />
            <Route path="lost-found/claims/new" element={<SubmitClaimPage />} />
          </Route>

          <Route
            element={
              <ProtectedRoute
                allowedRoles={['STUDENT', 'EMPLOYEE', 'LOST_FOUND_MANAGER', 'SUPER_ADMIN']}
              />
            }
          >
            <Route path="lost-found/claims" element={<ClaimsPage />} />
            <Route path="lost-found/claims/:id" element={<ClaimDetailPage />} />
          </Route>

          <Route
            element={
              <ProtectedRoute allowedRoles={['LOST_FOUND_MANAGER', 'SUPER_ADMIN']} />
            }
          >
            <Route path="statistics" element={<StatisticsPage />} />
            <Route path="lost-found/matches" element={<MatchSuggestionsPage />} />
            <Route path="lost-found/handovers" element={<HandoversPage />} />
            <Route path="lost-found/items" element={<AllReportsPage />} />
            <Route path="lost-found/archived" element={<ArchivedReportsPage />} />
          </Route>

          <Route path="lost-found" element={<BrowseItemsPage />} />
          <Route path="lost-found/items/:id" element={<ItemDetailPage />} />

          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
      </Routes>
    </Suspense>
  );
}
