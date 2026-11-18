import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useLocation } from 'react-router';

import { Button, Checkbox, EmptyState, ErrorState, Input, Skeleton } from '@/components/ui';
import { createCollection, listMyCollections, type Collection } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 我的收藏夹（`/me/collections`）。
 *
 * # 为什么新建时默认私密
 *
 * 偏好 `collection.public_default` 是「新建时勾不勾公开」的默认值，但这一版还没读它：
 * 接口不传 isPublic 时按私密处理。宁可让人多点一下，也不要让夹子意外公开——
 * 公开是难以撤回的选择（有人已经看过了）。
 *
 * # 为什么列表只给入口、不在这里改名
 *
 * 改名、可见性、删条目都在详情页。列表是「找到那个夹子」的地方，行内编辑会让
 * 每一行都变成表单，而这里最重要的事情是新建与进入。
 */

async function fetchCollections(): Promise<Collection[]> {
  let response;
  try {
    response = await listMyCollections();
  } catch {
    throw new Error('无法读取收藏夹，请刷新后重试');
  }
  if (response.status === 200) return response.data.items;
  throw new Error(`收藏夹加载失败（HTTP ${response.status}）`);
}

export function CollectionsPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['me', 'collections'],
    queryFn: fetchCollections,
    enabled: Boolean(me),
    retry: false,
  });

  const create = useMutation({
    mutationFn: async () => {
      let response;
      try {
        response = await createCollection({ name: name.trim(), isPublic });
      } catch {
        throw new Error('新建失败，请检查网络后重试');
      }
      if (response.status !== 201) {
        const body = response.data as { message?: string } | undefined;
        throw new Error(body?.message ?? `新建失败（HTTP ${response.status}）`);
      }
      return response.data;
    },
    onSuccess: async () => {
      setName('');
      setIsPublic(false);
      setFailure(null);
      await queryClient.invalidateQueries({ queryKey: ['me', 'collections'] });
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

  if (query.isError) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <ErrorState
          title="收藏夹加载失败"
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
        <h1 className="text-2xl font-semibold">收藏夹</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          收藏夹是你自己的整理；默认夹永远私密。
        </p>
      </header>

      <form
        className="mb-6 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() === '') {
            setFailure('给夹子起个名字');
            return;
          }
          create.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          新夹子名字
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label="新收藏夹名字"
            maxLength={40}
          />
        </label>
        <Checkbox
          label="公开"
          checked={isPublic}
          indeterminate={false}
          onChange={(event) => setIsPublic(event.target.checked)}
        />
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? '新建中…' : '新建'}
        </Button>
      </form>

      {failure ? (
        <p role="alert" className="mb-4 text-sm text-red-600 dark:text-red-400">
          {failure}
        </p>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          title="还没有收藏夹"
          description="上面起个名字就能建；建好之后从作品页把作品放进去。"
        />
      ) : null}

      {items.length > 0 ? (
        <ul className="list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
          {items.map((item: Collection) => (
            <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-2 py-3">
              <div>
                <Link
                  className="text-base font-medium underline-offset-2 hover:underline"
                  to={`/me/collections/${item.id}`}
                >
                  {item.name}
                </Link>
                <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">
                  {item.isDefault ? '默认 · ' : ''}
                  {item.isPublic ? '公开' : '私密'}
                </span>
              </div>
              <span className="text-sm text-gray-500 dark:text-gray-400">{item.itemCount} 件</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
