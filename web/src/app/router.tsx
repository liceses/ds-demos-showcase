import type { ReactElement } from 'react';
import { Navigate, createBrowserRouter } from 'react-router';
import { DevRoomPage } from '@/dev-room/DevRoomPage';
import { AuthorPage } from '@/routes/AuthorPage';
import { BenchmarkDetailPage } from '@/routes/BenchmarkDetailPage';
import { BenchmarkListPage } from '@/routes/BenchmarkListPage';
import { ClassificationPage } from '@/routes/ClassificationPage';
import { CollectionDetailPage } from '@/routes/CollectionDetailPage';
import { CollectionsPage } from '@/routes/CollectionsPage';
import { DemoDetailPage } from '@/routes/DemoDetailPage';
import { ExplorePage } from '@/routes/ExplorePage';
import { EditDemoPage } from '@/routes/EditDemoPage';
import { DemosPage } from '@/routes/DemosPage';
import { HomePage } from '@/routes/HomePage';
import { LoginPage } from '@/routes/LoginPage';
import { RegisterPage } from '@/routes/RegisterPage';
import { NotificationsPage } from '@/routes/NotificationsPage';
import { PasswordResetPage } from '@/routes/PasswordResetPage';
import { HistoryPage } from '@/routes/HistoryPage';
import { PreferencesPage } from '@/routes/PreferencesPage';
import { ProfileSettingsPage } from '@/routes/ProfileSettingsPage';
import { VerifyEmailPage } from '@/routes/VerifyEmailPage';
import { SubmitPage } from '@/routes/SubmitPage';
import { AboutPage } from '@/routes/AboutPage';
import { AdminAuditDetailPage } from '@/routes/AdminAuditDetailPage';
import { AdminAnnouncementsPage } from '@/routes/AdminAnnouncementsPage';
import { AdminAuditPage } from '@/routes/AdminAuditPage';
import { AdminClassificationsPage } from '@/routes/AdminClassificationsPage';
import { AdminFeaturedPage } from '@/routes/AdminFeaturedPage';
import { AdminInboxPage } from '@/routes/AdminInboxPage';
import { AdminModelsPage } from '@/routes/AdminModelsPage';
import { ModelCatalogPage } from '@/routes/ModelCatalogPage';
import { ModelPage } from '@/routes/ModelPage';
import { RankingsPage } from '@/routes/RankingsPage';
import { SearchPage } from '@/routes/SearchPage';
import { AdminReviewPage } from '@/routes/AdminReviewPage';
import { AdminSettingsPage } from '@/routes/AdminSettingsPage';
import { AdminUsersPage } from '@/routes/AdminUsersPage';
import { MyDemosPage } from '@/routes/MyDemosPage';
import { NotFoundPage } from '@/routes/NotFoundPage';
import { AppLayout } from './AppLayout';
import { RouteError } from './RouteError';

const devRoutes = import.meta.env.DEV
  ? [{ path: '/dev-room', element: <DevRoomPage />, errorElement: <RouteError /> }]
  : [];

/**
 * 每条页面路由都挂一份兜底页。
 *
 * 实测（React Router 7）：只挂在顶层也能接住子路由的异常，但整棵树会被替换成
 * 错误页——导航、品牌、登录状态一起消失，用户除了刷新没有别的动作。逐条挂之后
 * 只有正文那一块被替换，外壳还在：「回首页」之外还能直接点去别的页面。
 *
 * 所以新增页面时用 `page()` 登记，别直接写裸的 `{ path, element }`。
 */
const page = (path: string, element: ReactElement) => ({
  path,
  element,
  errorElement: <RouteError />,
});

export const router = createBrowserRouter([
  ...devRoutes,
  {
    path: '/',
    element: <AppLayout />,
    // 这一份接的是 AppLayout 自己的异常，以及所有子路由 loader/action 抛出的错；
    // 页面渲染期崩掉由各自的 errorElement 接，外壳保持可用。
    errorElement: <RouteError />,
    children: [
      { index: true, element: <HomePage />, errorElement: <RouteError /> },
      page('demos', <DemosPage />),
      page('explore', <ExplorePage />),
      page('demos/:slug', <DemoDetailPage />),
      page('demos/:slug/edit', <EditDemoPage />),
      page('benchmarks', <BenchmarkListPage />),
      page('benchmarks/:slug', <BenchmarkDetailPage />),
      page('classifications/:dimension/:slug', <ClassificationPage />),
      page('u/:username', <AuthorPage />),
      page('models', <ModelCatalogPage />),
      page('models/:slug', <ModelPage />),
      page('rankings', <RankingsPage />),
      page('search', <SearchPage />),
      page('login', <LoginPage />),
      page('register', <RegisterPage />),
      page('verify-email', <VerifyEmailPage />),
      page('password-reset', <PasswordResetPage />),
      page('submit', <SubmitPage />),
      page('me/demos', <MyDemosPage />),
      page('me', <Navigate to="/me/demos" replace />),
      page('me/settings/profile', <ProfileSettingsPage />),
      page('me/settings/preferences', <PreferencesPage />),
      page('me/history', <HistoryPage />),
      page('me/notifications', <NotificationsPage />),
      page('me/collections', <CollectionsPage />),
      page('me/collections/:id', <CollectionDetailPage />),
      // 旧路径留一版重定向（信息架构 §6.3 的退场条件写在那里）：
      // 站外链接与老书签不该因为改名而 404。
      page('my/demos', <Navigate to="/me/demos" replace />),
      page('admin', <Navigate to="/admin/inbox" replace />),
      page('admin/inbox', <AdminInboxPage />),
      page('admin/classifications', <AdminClassificationsPage />),
      page('admin/announcements', <AdminAnnouncementsPage />),
      page('admin/featured', <AdminFeaturedPage />),
      page('admin/audit', <AdminAuditPage />),
      page('admin/audit/:id', <AdminAuditDetailPage />),
      page('admin/users', <AdminUsersPage />),
      page('admin/reviews', <AdminReviewPage />),
      page('admin/settings', <AdminSettingsPage />),
      page('about', <AboutPage />),
      page('admin/models', <AdminModelsPage />),
      page('*', <NotFoundPage />),
    ],
  },
]);
