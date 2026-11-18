import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';

import { Button, EmptyState, ErrorState, Pagination, Skeleton } from '@/components/ui';
import {
  listMyNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type Notification,
  type NotificationList,
} from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 我的通知（`/me/notifications`）。
 *
 * # 为什么「全部已读」放在页头、单条放在行内
 *
 * 「全部已读」是收件箱级动作（清空角标），单条是阅读后的顺手动作。两者放同一层级，
 * 会让人以为行内按钮也会清空未读数。
 *
 * # 为什么未读数来自接口而不是 items
 *
 * 未读数是**全部**的，不随翻页变化；拿本页未读去显示角标，翻到第二页数字就会跳。
 */

const KIND_LABELS: Record<string, string> = {
  system: '系统',
  review: '审核',
  announcement: '公告',
};

const PAGE_SIZE = 50;

function readPage(raw: string | null): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

async function fetchNotifications(page: number): Promise<NotificationList> {
  let response;
  try {
    response = await listMyNotifications({ page, pageSize: PAGE_SIZE });
  } catch {
    throw new Error('无法读取通知，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  throw new Error(`通知加载失败（HTTP ${response.status}）`);
}

export function NotificationsPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const page = readPage(searchParams.get('page'));
  const [failure, setFailure] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['me', 'notifications', page],
    queryFn: () => fetchNotifications(page),
    enabled: Boolean(me),
    retry: false,
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['me', 'notifications'] });
  };

  const toggle = useMutation({
    mutationFn: async (input: { id: number; read: boolean }) => {
      let response;
      try {
        response = await markNotificationRead(input.id, { read: input.read });
      } catch {
        throw new Error('操作失败，请检查网络后重试');
      }
      if (response.status !== 204) {
        const body = response.data as { message?: string } | undefined;
        throw new Error(body?.message ?? `操作失败（HTTP ${response.status}）`);
      }
    },
    onSuccess: refresh,
    onError: (error: unknown) => setFailure(error instanceof Error ? error.message : '操作失败'),
  });

  const readAll = useMutation({
    mutationFn: async () => {
      let response;
      try {
        response = await markAllNotificationsRead();
      } catch {
        throw new Error('操作失败，请检查网络后重试');
      }
      if (response.status !== 204) {
        throw new Error(`操作失败（HTTP ${response.status}）`);
      }
    },
    onSuccess: refresh,
    onError: (error: unknown) => setFailure(error instanceof Error ? error.message : '操作失败'),
  });

  if (isLoading) return <Skeleton lines={4} />;
  if (!me) {
    return (
      <Navigate to={`/login${returnToParam(`${location.pathname}${location.search}`)}`} replace />
    );
  }

  if (query.isPending) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <Skeleton lines={4} lineHeight="h-10" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <ErrorState
          title="通知加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </div>
    );
  }

  const data = query.data;
  const pageCount = Math.max(1, Math.ceil(data.total / data.pageSize));

  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">通知</h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            {data.unreadCount > 0 ? `${data.unreadCount} 条未读` : '没有未读'}
          </p>
        </div>
        <Button
          type="button"
          disabled={readAll.isPending || data.unreadCount === 0}
          onClick={() => readAll.mutate()}
        >
          全部标为已读
        </Button>
      </header>

      {failure ? (
        <p role="alert" className="mb-4 text-sm text-red-600 dark:text-red-400">
          {failure}
        </p>
      ) : null}

      {data.items.length === 0 ? (
        <EmptyState title="没有通知" description="审核结果与站点公告会出现在这里。" />
      ) : null}

      {data.items.length > 0 ? (
        <>
          <ul className="list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
            {data.items.map((item: Notification) => {
              const unread = item.readAt == null;
              return (
                <li key={item.id} className="py-3">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="text-xs text-gray-500 dark:text-gray-400">
                      {KIND_LABELS[item.kind] ?? item.kind}
                    </span>
                    <span className={unread ? 'font-semibold' : ''}>
                      {item.linkUrl ? (
                        <Link className="underline-offset-2 hover:underline" to={item.linkUrl}>
                          {item.title}
                        </Link>
                      ) : (
                        item.title
                      )}
                    </span>
                    <span className="text-xs text-gray-500 dark:text-gray-400">
                      {new Date(item.createdAt).toLocaleString('zh-CN')}
                    </span>
                    <span className="ml-auto">
                      <Button
                        type="button"
                        disabled={toggle.isPending}
                        onClick={() => toggle.mutate({ id: item.id, read: unread })}
                      >
                        {unread ? '标为已读' : '标为未读'}
                      </Button>
                    </span>
                  </div>
                  {item.body ? (
                    <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">{item.body}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <div className="mt-4 flex items-center justify-between">
            <span className="text-sm text-gray-500 dark:text-gray-400">共 {data.total} 条</span>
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
