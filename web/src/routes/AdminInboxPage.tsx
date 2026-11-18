import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useLocation } from 'react-router';

import { Button, ErrorState, Skeleton } from '@/components/ui';
import { getAdminInbox, type InboxSummary } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 管理端收件箱（`/admin/inbox`）。
 *
 * # 为什么只有三个数字
 *
 * 三种东西的处理动作完全不同：作品要裁决、举报要处置、GC 是后台作业的积压。
 * 拼成一张混合待办表，最后一定要靠前端再拆开——而拆的时候没有任何东西保证拆对了。
 * 这里只回答「有多少」，点进去各自处理。
 *
 * # 为什么 GC 那个数字不可点
 *
 * 它不是队列，是后台作业的积压；点进去也没有「手动清一个」的动作。
 * 给一个假的入口，会让人以为清不掉是页面没做好。
 */

class ForbiddenError extends Error {}

async function fetchInbox(): Promise<InboxSummary> {
  let response;
  try {
    response = await getAdminInbox();
  } catch {
    throw new Error('无法读取收件箱，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  if (response.status === 403) throw new ForbiddenError();
  throw new Error(`收件箱加载失败（HTTP ${response.status}）`);
}

export function AdminInboxPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();

  const query = useQuery({
    queryKey: ['admin', 'inbox'],
    queryFn: fetchInbox,
    enabled: Boolean(me),
    retry: false,
    refetchInterval: 60_000,
  });

  if (isLoading) return <Skeleton lines={4} />;
  if (!me) {
    return (
      <Navigate to={`/login${returnToParam(`${location.pathname}${location.search}`)}`} replace />
    );
  }

  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl font-semibold">待办收件箱</h1>
        <Button type="button" onClick={() => void query.refetch()} disabled={query.isFetching}>
          {query.isFetching ? '刷新中…' : '刷新'}
        </Button>
      </header>

      {query.isPending ? <Skeleton lines={3} lineHeight="h-12" /> : null}

      {query.isError && query.error instanceof ForbiddenError ? (
        <p className="text-sm text-gray-700 dark:text-gray-300">这个账号没有管理权限。</p>
      ) : null}

      {query.isError && !(query.error instanceof ForbiddenError) ? (
        <ErrorState
          title="收件箱加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}

      {query.data ? (
        <>
          <ul className="list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
            <li className="flex flex-wrap items-baseline justify-between gap-2 py-4">
              <div>
                <Link className="text-base font-medium underline" to="/admin/reviews">
                  待审作品
                </Link>
                <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                  先来先审；点进去看预览再裁决。
                </p>
              </div>
              <span className="text-2xl font-semibold">{query.data.pendingReviews}</span>
            </li>
            <li className="flex flex-wrap items-baseline justify-between gap-2 py-4">
              <div>
                <span className="text-base font-medium">未处理举报</span>
                <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                  还没有举报处置页面；数量先摆在这里，处置仍走后台。
                </p>
              </div>
              <span className="text-2xl font-semibold">{query.data.openReports}</span>
            </li>
            <li className="flex flex-wrap items-baseline justify-between gap-2 py-4">
              <div>
                <span className="text-base font-medium">待清理对象</span>
                <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                  后台清理作业的积压，不需要人一条条点。
                </p>
              </div>
              <span className="text-2xl font-semibold">{query.data.pendingGc}</span>
            </li>
          </ul>
          <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
            统计于 {new Date(query.data.generatedAt).toLocaleString('zh-CN')}；每分钟自动刷新一次。
          </p>
        </>
      ) : null}
    </section>
  );
}
