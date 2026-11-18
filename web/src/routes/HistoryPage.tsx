import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';

import { EmptyState, ErrorState, Pagination, Skeleton } from '@/components/ui';
import { listMyHistory, type HistoryList } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 浏览历史（信息架构 §4.2 的 `/me/history`）。
 *
 * # 为什么只读、没有「清除历史」
 *
 * 现在没有删除端点：能关掉的是**记录**（偏好里的 `history.record`），不是已经记下的行。
 * 给一个点了没反应或只在本地隐藏的按钮，等于骗人。等真有删除端点再补。
 *
 * # 为什么列表里不显示「看了几次」
 *
 * 服务端按作品聚合，同一件作品只出现一次、时间取最近一次。「看了几次」属于分析，
 * 不属于「我看过什么」——而 demo_views 的键是「人 · 作品 · 日期」，也不是为计数设计的。
 */

const PAGE_SIZE = 20;

function readPage(raw: string | null): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

async function fetchHistory(page: number): Promise<HistoryList> {
  let response;
  try {
    response = await listMyHistory({ page, pageSize: PAGE_SIZE });
  } catch {
    throw new Error('无法读取浏览历史，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  throw new Error(`浏览历史加载失败（HTTP ${response.status}）`);
}

export function HistoryPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const page = readPage(searchParams.get('page'));

  const query = useQuery({
    queryKey: ['me', 'history', page],
    queryFn: () => fetchHistory(page),
    enabled: Boolean(me),
    retry: false,
  });

  if (isLoading) return <Skeleton lines={5} />;
  if (!me) {
    return (
      <Navigate to={`/login${returnToParam(`${location.pathname}${location.search}`)}`} replace />
    );
  }

  if (query.isPending) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <Skeleton lines={5} lineHeight="h-10" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <ErrorState
          title="浏览历史加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </div>
    );
  }

  const data = query.data;
  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? PAGE_SIZE)));

  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">浏览历史</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          只列现在还能打开的作品；同一件作品只出现一次，时间是最近一次。 可以在
          <Link className="mx-1 underline" to="/me/settings/preferences">
            偏好设置
          </Link>
          里关掉记录。
        </p>
      </header>

      {data && data.items.length === 0 ? (
        <EmptyState
          title="还没有浏览记录"
          description="打开任意一件作品再回来看；关掉记录之后新的浏览不会出现在这里。"
        />
      ) : null}

      {data && data.items.length > 0 ? (
        <>
          <ul className="list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
            {data.items.map((item) => (
              <li key={item.slug} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3">
                <Link
                  className="text-base font-medium underline-offset-2 hover:underline"
                  to={`/demos/${encodeURIComponent(item.slug)}`}
                >
                  {item.title ?? '（无标题）'}
                </Link>
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {new Date(item.viewedAt).toLocaleString('zh-CN')}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex items-center justify-between">
            <span className="text-sm text-gray-500 dark:text-gray-400">共 {data.total} 件</span>
            <Pagination
              page={page}
              pageCount={pageCount}
              onPageChange={(next) => {
                const params = new URLSearchParams(searchParams);
                if (next <= 1) params.delete('page');
                else params.set('page', String(next));
                setSearchParams(params);
              }}
              disabled={query.isFetching}
            />
          </div>
        </>
      ) : null}
    </section>
  );
}
