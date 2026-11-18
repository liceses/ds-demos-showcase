import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useLocation, useSearchParams } from 'react-router';

import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  Pagination,
  Select,
  Skeleton,
} from '@/components/ui';
import {
  listAdminClassifications,
  updateAdminClassification,
  type AdminClassification,
  type AdminClassificationList,
} from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 分类词表（`/admin/classifications`）。
 *
 * # 为什么只改 label / description / sort
 *
 * slug 是筛选参数与分类页地址的一部分，改它等于让已发出的链接指向别处；停用会让引用它的
 * 作品指向一个打不开的分类。这两件事都要带重定向与迁移，不是这一页能顺手做的。
 *
 * # 为什么按维度分组排序、不提供「新建」
 *
 * 词表的形状由 `ck_classifications_shape` 约束（genre 不能有别名、technique 不能有父级…），
 * 新建要按维度校验不同字段；本期先把「改错字」这件最常发生的事做掉。
 */

class ForbiddenError extends Error {}

const DIMENSION_OPTIONS = [
  { value: '', label: '全部维度' },
  { value: 'genre', label: '题材 genre' },
  { value: 'technique', label: '技法 technique' },
  { value: 'subject', label: '主题 subject' },
] as const;

const PAGE_SIZE = 50;

type Draft = { label: string; description: string; sort: string };

function readPage(raw: string | null): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

async function fetchClassifications(params: {
  dimension: string;
  q: string;
  page: number;
}): Promise<AdminClassificationList> {
  let response;
  try {
    response = await listAdminClassifications({
      dimension: params.dimension
        ? (params.dimension as 'genre' | 'technique' | 'subject')
        : undefined,
      q: params.q || undefined,
      page: params.page,
      pageSize: PAGE_SIZE,
    });
  } catch {
    throw new Error('无法读取分类词表，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  if (response.status === 403) throw new ForbiddenError();
  throw new Error(`分类词表加载失败（HTTP ${response.status}）`);
}

export function AdminClassificationsPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const dimension = searchParams.get('dimension') ?? '';
  const q = searchParams.get('q') ?? '';
  const page = readPage(searchParams.get('page'));

  const [draftQ, setDraftQ] = useState(q);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [failure, setFailure] = useState<{ id: number; message: string } | null>(null);
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['admin', 'classifications', dimension, q, page],
    queryFn: () => fetchClassifications({ dimension, q, page }),
    enabled: Boolean(me),
    retry: false,
  });

  useEffect(() => {
    if (!query.data) return;
    setDrafts((previous) => {
      const next = { ...previous };
      for (const item of query.data?.items ?? []) {
        if (!next[item.id]) {
          next[item.id] = {
            label: item.label,
            description: item.description,
            sort: String(item.sort),
          };
        }
      }
      return next;
    });
  }, [query.data]);

  const save = useMutation({
    mutationFn: async (input: { id: number; label: string; description: string; sort: number }) => {
      let response;
      try {
        response = await updateAdminClassification(input.id, {
          label: input.label,
          description: input.description,
          sort: input.sort,
        });
      } catch {
        throw Object.assign(new Error('保存失败，请检查网络后重试'), { id: input.id });
      }
      if (response.status !== 200) {
        const body = response.data as { message?: string } | undefined;
        throw Object.assign(new Error(body?.message ?? `保存失败（HTTP ${response.status}）`), {
          id: input.id,
        });
      }
      return response.data;
    },
    onSuccess: async () => {
      setFailure(null);
      await queryClient.invalidateQueries({ queryKey: ['admin', 'classifications'] });
    },
    onError: (error: unknown) => {
      setFailure({
        id: (error as { id?: number }).id ?? 0,
        message: error instanceof Error ? error.message : '保存失败',
      });
    },
  });

  if (isLoading) return <Skeleton lines={5} />;
  if (!me) {
    return (
      <Navigate to={`/login${returnToParam(`${location.pathname}${location.search}`)}`} replace />
    );
  }

  const updateParams = (next: Record<string, string>) => {
    const params = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(next)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    params.delete('page');
    setSearchParams(params);
  };

  return (
    <section className="mx-auto w-full max-w-6xl px-4 py-8">
      <header className="mb-4">
        <h1 className="text-2xl font-semibold">分类词表</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          只改显示名、说明与排序；slug 与停用不在这里。
        </p>
      </header>

      <form
        className="mb-4 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          updateParams({ q: draftQ.trim() });
        }}
      >
        <Select
          ariaLabel="按维度筛选"
          value={dimension}
          options={DIMENSION_OPTIONS}
          onChange={(value) => updateParams({ dimension: value })}
        />
        <label className="flex flex-col gap-1 text-sm">
          搜索
          <Input
            value={draftQ}
            onChange={(event) => setDraftQ(event.target.value)}
            placeholder="label 或 slug"
            aria-label="搜索分类"
            maxLength={100}
          />
        </label>
        <Button type="submit">筛选</Button>
      </form>

      {query.isPending ? <Skeleton lines={5} lineHeight="h-10" /> : null}

      {query.isError && query.error instanceof ForbiddenError ? (
        <p className="text-sm text-gray-700 dark:text-gray-300">这个账号没有改分类词表的权限。</p>
      ) : null}

      {query.isError && !(query.error instanceof ForbiddenError) ? (
        <ErrorState
          title="分类词表加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}

      {query.data && query.data.items.length === 0 ? (
        <EmptyState
          title="没有匹配的分类项"
          description="换个关键词或维度。"
          action={
            <Button
              type="button"
              onClick={() => {
                setDraftQ('');
                setSearchParams(new URLSearchParams());
              }}
            >
              清空筛选
            </Button>
          }
        />
      ) : null}

      {query.data && query.data.items.length > 0 ? (
        <>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
                <th className="py-1 pr-3 font-normal">维度 · slug</th>
                <th className="py-1 pr-3 font-normal">显示名</th>
                <th className="py-1 pr-3 font-normal">说明</th>
                <th className="py-1 pr-3 font-normal">排序</th>
                <th className="py-1 pr-3 font-normal">引用</th>
                <th className="py-1 font-normal">操作</th>
              </tr>
            </thead>
            <tbody>
              {query.data.items.map((item: AdminClassification) => {
                const draft = drafts[item.id] ?? {
                  label: item.label,
                  description: item.description,
                  sort: String(item.sort),
                };
                return (
                  <tr
                    key={item.id}
                    className="border-t border-gray-200 align-top dark:border-gray-800"
                  >
                    <td className="py-2 pr-3">
                      <div>{item.dimension}</div>
                      <code className="text-xs text-gray-500 dark:text-gray-400">{item.slug}</code>
                    </td>
                    <td className="py-2 pr-3">
                      <Input
                        value={draft.label}
                        aria-label={`${item.slug} 的显示名`}
                        onChange={(event) =>
                          setDrafts((previous) => ({
                            ...previous,
                            [item.id]: { ...draft, label: event.target.value },
                          }))
                        }
                        maxLength={40}
                      />
                    </td>
                    <td className="py-2 pr-3">
                      <Input
                        value={draft.description}
                        aria-label={`${item.slug} 的说明`}
                        onChange={(event) =>
                          setDrafts((previous) => ({
                            ...previous,
                            [item.id]: { ...draft, description: event.target.value },
                          }))
                        }
                        maxLength={500}
                      />
                    </td>
                    <td className="py-2 pr-3">
                      <Input
                        type="number"
                        value={draft.sort}
                        aria-label={`${item.slug} 的排序`}
                        onChange={(event) =>
                          setDrafts((previous) => ({
                            ...previous,
                            [item.id]: { ...draft, sort: event.target.value },
                          }))
                        }
                      />
                    </td>
                    <td className="py-2 pr-3 text-gray-600 dark:text-gray-300">{item.demoCount}</td>
                    <td className="py-2">
                      <Button
                        type="button"
                        disabled={save.isPending}
                        onClick={() =>
                          save.mutate({
                            id: item.id,
                            label: draft.label,
                            description: draft.description,
                            sort: Number(draft.sort),
                          })
                        }
                      >
                        保存
                      </Button>
                      {failure && failure.id === item.id ? (
                        <p role="alert" className="mt-1 text-sm text-red-600 dark:text-red-400">
                          {failure.message}
                        </p>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="mt-4 flex items-center justify-between">
            <span className="text-sm text-gray-500 dark:text-gray-400">
              共 {query.data.total} 项
            </span>
            <Pagination
              page={page}
              pageCount={Math.max(1, Math.ceil(query.data.total / query.data.pageSize))}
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
