import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useLocation } from 'react-router';

import { Button, EmptyState, ErrorState, Input, Select, Skeleton, Textarea } from '@/components/ui';
import {
  createAnnouncement,
  listAdminAnnouncements,
  updateAnnouncement,
  type Announcement,
} from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 公告（`/admin/announcements`）。
 *
 * # 状态只有三条边
 *
 * 草稿 → 发布 → 撤下，撤下还能再发布。「已发的退回草稿」没有按钮：那会让
 * 「这条公告到底发过没有」出现两个答案。
 *
 * # 为什么不写审计
 *
 * `audit_entity_types` 里还没登记公告；登记它要同步 §EN-6 与门禁，是另一个提交。
 * 页面不假装它被审计了。
 */

class ForbiddenError extends Error {}

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'draft', label: '草稿' },
  { value: 'published', label: '已发布' },
  { value: 'archived', label: '已撤下' },
] as const;

const STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  archived: '已撤下',
};

async function fetchAnnouncements(status: string): Promise<Announcement[]> {
  let response;
  try {
    response = await listAdminAnnouncements({ status: status || undefined, pageSize: 100 });
  } catch {
    throw new Error('无法读取公告，请刷新后重试');
  }
  if (response.status === 200) return response.data.items;
  if (response.status === 403) throw new ForbiddenError();
  throw new Error(`公告加载失败（HTTP ${response.status}）`);
}

export function AdminAnnouncementsPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const queryClient = useQueryClient();

  const [status, setStatus] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [drafts, setDrafts] = useState<Record<number, { title: string; body: string }>>({});
  const [failure, setFailure] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['admin', 'announcements', status],
    queryFn: () => fetchAnnouncements(status),
    enabled: Boolean(me),
    retry: false,
  });

  useEffect(() => {
    if (!query.data) return;
    setDrafts((previous) => {
      const next = { ...previous };
      for (const item of query.data ?? []) {
        if (!next[item.id]) next[item.id] = { title: item.title, body: item.body };
      }
      return next;
    });
  }, [query.data]);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['admin', 'announcements'] });
  };

  const save = useMutation({
    mutationFn: async (input: { id: number; title?: string; body?: string; status?: string }) => {
      const { id, ...rest } = input;
      let response;
      try {
        response = await updateAnnouncement(id, rest);
      } catch {
        throw new Error('保存失败，请检查网络后重试');
      }
      if (response.status !== 200) {
        const data = response.data as { message?: string } | undefined;
        throw new Error(data?.message ?? `保存失败（HTTP ${response.status}）`);
      }
      return response.data;
    },
    onSuccess: async () => {
      setFailure(null);
      await refresh();
    },
    onError: (error: unknown) => setFailure(error instanceof Error ? error.message : '保存失败'),
  });

  const create = useMutation({
    mutationFn: async () => {
      let response;
      try {
        response = await createAnnouncement({ title: title.trim(), body });
      } catch {
        throw new Error('新建失败，请检查网络后重试');
      }
      if (response.status !== 201) {
        const data = response.data as { message?: string } | undefined;
        throw new Error(data?.message ?? `新建失败（HTTP ${response.status}）`);
      }
      return response.data;
    },
    onSuccess: async () => {
      setTitle('');
      setBody('');
      setFailure(null);
      await refresh();
    },
    onError: (error: unknown) => setFailure(error instanceof Error ? error.message : '新建失败'),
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

  if (query.isError && query.error instanceof ForbiddenError) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <p className="text-sm text-gray-700 dark:text-gray-300">这个账号没有发布公告的权限。</p>
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <ErrorState
          title="公告加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </div>
    );
  }

  const items = query.data ?? [];

  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">公告</h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            新建的是草稿；发布之后才会出现在「关于本站」。
          </p>
        </div>
        <Select
          ariaLabel="按状态筛选公告"
          value={status}
          options={STATUS_OPTIONS}
          onChange={(value) => setStatus(value)}
        />
      </header>

      <form
        className="mb-6 flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim() === '') {
            setFailure('给公告起个标题');
            return;
          }
          create.mutate();
        }}
      >
        <Input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="公告标题"
          aria-label="公告标题"
          maxLength={120}
        />
        <Textarea
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="正文（可留空）"
          aria-label="公告正文"
          rows={3}
          maxLength={5000}
        />
        <div>
          <Button type="submit" disabled={create.isPending}>
            {create.isPending ? '新建中…' : '新建草稿'}
          </Button>
        </div>
      </form>

      {failure ? (
        <p role="alert" className="mb-4 text-sm text-red-600 dark:text-red-400">
          {failure}
        </p>
      ) : null}

      {items.length === 0 ? (
        <EmptyState title="还没有公告" description="上面写一条；发布后会出现在关于页。" />
      ) : null}

      {items.length > 0 ? (
        <ul className="list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
          {items.map((item: Announcement) => {
            const draft = drafts[item.id] ?? { title: item.title, body: item.body };
            return (
              <li key={item.id} className="py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    {STATUS_LABELS[item.status] ?? item.status}
                    {item.publishedAt
                      ? ` · ${new Date(item.publishedAt).toLocaleString('zh-CN')}`
                      : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    {item.status !== 'published' ? (
                      <Button
                        type="button"
                        disabled={save.isPending}
                        onClick={() => save.mutate({ id: item.id, status: 'published' })}
                      >
                        发布
                      </Button>
                    ) : null}
                    {item.status === 'published' ? (
                      <Button
                        type="button"
                        disabled={save.isPending}
                        onClick={() => save.mutate({ id: item.id, status: 'archived' })}
                      >
                        撤下
                      </Button>
                    ) : null}
                  </div>
                </div>

                <div className="mt-2 flex flex-col gap-2">
                  <Input
                    value={draft.title}
                    aria-label={`公告 ${item.id} 的标题`}
                    onChange={(event) =>
                      setDrafts((previous) => ({
                        ...previous,
                        [item.id]: { ...draft, title: event.target.value },
                      }))
                    }
                    maxLength={120}
                  />
                  <Textarea
                    value={draft.body}
                    aria-label={`公告 ${item.id} 的正文`}
                    onChange={(event) =>
                      setDrafts((previous) => ({
                        ...previous,
                        [item.id]: { ...draft, body: event.target.value },
                      }))
                    }
                    rows={3}
                    maxLength={5000}
                  />
                  <div>
                    <Button
                      type="button"
                      disabled={save.isPending}
                      onClick={() =>
                        save.mutate({ id: item.id, title: draft.title, body: draft.body })
                      }
                    >
                      保存
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
        公开入口：
        <Link className="underline" to="/about">
          关于本站
        </Link>
      </p>
    </section>
  );
}
