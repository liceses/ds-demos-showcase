import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useLocation } from 'react-router';

import { Button, EmptyState, ErrorState, Input, Skeleton } from '@/components/ui';
import { listFeatured, setDemoFeatured, type FeaturedItem } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 精选池（`/admin/featured`）。
 *
 * # 精选挂在上架渠道上
 *
 * 同一件作品可以有多个渠道行；站内只认 `visibility = 'listed'` 的那一条。没有上架渠道的
 * 作品不能进精选（400），页面照旧把服务端的话原样显示——那是「还没发布」，不是「页面坏了」。
 *
 * # 为什么「加入」要手填 slug
 *
 * 没有作品选择器；这一版先把「已经确定要推哪几件」的场景做掉。手填 slug 会写错，
 * 但服务端会把「没有这件作品」原样回给页面，不至于静默失败。
 */

class ForbiddenError extends Error {}

const EMPTY_FORM = { slug: '', order: '' };

async function fetchFeatured(): Promise<FeaturedItem[]> {
  let response;
  try {
    response = await listFeatured();
  } catch {
    throw new Error('无法读取精选池，请刷新后重试');
  }
  if (response.status === 200) return response.data.items;
  if (response.status === 403) throw new ForbiddenError();
  throw new Error(`精选池加载失败（HTTP ${response.status}）`);
}

export function AdminFeaturedPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const queryClient = useQueryClient();

  const [form, setForm] = useState(EMPTY_FORM);
  const [orders, setOrders] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['admin', 'featured'],
    queryFn: fetchFeatured,
    enabled: Boolean(me),
    retry: false,
  });

  useEffect(() => {
    if (!query.data) return;
    setOrders((previous) => {
      const next = { ...previous };
      for (const item of query.data ?? []) {
        if (item.featuredOrder != null && next[item.slug] === undefined) {
          next[item.slug] = String(item.featuredOrder);
        }
      }
      return next;
    });
  }, [query.data]);

  const save = useMutation({
    mutationFn: async (input: { slug: string; featured: boolean; order?: number }) => {
      let response;
      try {
        response = await setDemoFeatured(input.slug, {
          featured: input.featured,
          ...(input.order !== undefined ? { order: input.order } : {}),
        });
      } catch {
        throw new Error('保存失败，请检查网络后重试');
      }
      if (response.status !== 200) {
        const body = response.data as { message?: string } | undefined;
        throw new Error(body?.message ?? `保存失败（HTTP ${response.status}）`);
      }
      return response.data;
    },
    onSuccess: async () => {
      setFailure(null);
      await queryClient.invalidateQueries({ queryKey: ['admin', 'featured'] });
    },
    onError: (error: unknown) => setFailure(error instanceof Error ? error.message : '保存失败'),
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
        <p className="text-sm text-gray-700 dark:text-gray-300">这个账号没有精选的权限。</p>
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <ErrorState
          title="精选池加载失败"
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
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">精选池</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          顺序小的排前面；移出精选会清掉顺序。
        </p>
      </header>

      <form
        className="mb-6 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (form.slug.trim() === '') {
            setFailure('填一个作品 slug');
            return;
          }
          const order = form.order.trim() === '' ? undefined : Number(form.order);
          save.mutate({ slug: form.slug.trim(), featured: true, order });
          setForm(EMPTY_FORM);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          作品 slug
          <Input
            value={form.slug}
            onChange={(event) => setForm((previous) => ({ ...previous, slug: event.target.value }))}
            aria-label="要加入精选的作品 slug"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          顺序（可留空）
          <Input
            type="number"
            min={1}
            value={form.order}
            onChange={(event) =>
              setForm((previous) => ({ ...previous, order: event.target.value }))
            }
            aria-label="精选顺序"
          />
        </label>
        <Button type="submit" disabled={save.isPending}>
          加入精选
        </Button>
      </form>

      {failure ? (
        <p role="alert" className="mb-4 text-sm text-red-600 dark:text-red-400">
          {failure}
        </p>
      ) : null}

      {items.length === 0 ? (
        <EmptyState title="精选池是空的" description="从上面加入第一件作品。" />
      ) : null}

      {items.length > 0 ? (
        <ul className="list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
          {items.map((item: FeaturedItem) => (
            <li key={item.slug} className="flex flex-wrap items-end justify-between gap-3 py-3">
              <div>
                <Link
                  className="text-base font-medium underline-offset-2 hover:underline"
                  to={`/demos/${encodeURIComponent(item.slug)}`}
                >
                  {item.title ?? item.slug}
                </Link>
                <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">
                  {item.channel}
                </span>
              </div>
              <div className="flex items-end gap-2">
                <label className="flex flex-col gap-1 text-sm">
                  顺序
                  <Input
                    type="number"
                    min={1}
                    value={orders[item.slug] ?? ''}
                    onChange={(event) =>
                      setOrders((previous) => ({ ...previous, [item.slug]: event.target.value }))
                    }
                    aria-label={`${item.slug} 的顺序`}
                  />
                </label>
                <Button
                  type="button"
                  disabled={save.isPending}
                  onClick={() =>
                    save.mutate({
                      slug: item.slug,
                      featured: true,
                      order: Number(orders[item.slug] ?? item.featuredOrder ?? 1),
                    })
                  }
                >
                  保存顺序
                </Button>
                <Button
                  type="button"
                  disabled={save.isPending}
                  onClick={() => save.mutate({ slug: item.slug, featured: false })}
                >
                  移出
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
