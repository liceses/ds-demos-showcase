import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useLocation, useParams } from 'react-router';

import { Button, Checkbox, EmptyState, ErrorState, Input, Skeleton } from '@/components/ui';
import {
  deleteCollection,
  listCollectionItems,
  getMyCollection,
  removeCollectionItem,
  updateCollection,
  type Collection,
  type CollectionItem,
} from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 单个收藏夹（`/me/collections/:id`）。
 *
 * # 为什么改名与可见性是「读当前值 → 覆盖 → 保存」
 *
 * 页面拿着整份夹子，保存时把三项一起发。只发改动字段需要做 diff，而 diff 的错误
 * （少发一项、值没更新）比多发两项难查得多。
 *
 * # 为什么默认夹没有删除按钮、也没有「私密」开关
 *
 * 默认夹永远私密（COL-002），也不能删（它是第一次收藏的落点）。与其让人点出一个 409，
 * 不如直接不显示——但服务端仍然会拦，按钮只是不给错误的机会。
 */

class NotFoundError extends Error {}

async function fetchCollection(id: number): Promise<Collection> {
  let response;
  try {
    response = await getMyCollection(id);
  } catch {
    throw new Error('无法读取这个收藏夹，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  if (response.status === 404) throw new NotFoundError();
  throw new Error(`收藏夹加载失败（HTTP ${response.status}）`);
}

async function fetchItems(id: number): Promise<CollectionItem[]> {
  let response;
  try {
    response = await listCollectionItems(id);
  } catch {
    throw new Error('无法读取夹子里的作品，请刷新后重试');
  }
  if (response.status === 200) return response.data.items;
  throw new Error(`作品列表加载失败（HTTP ${response.status}）`);
}

export function CollectionDetailPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const { id = '' } = useParams();
  const numericId = Number(id);
  const valid = Number.isInteger(numericId) && numericId > 0;
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const collection = useQuery({
    queryKey: ['me', 'collections', numericId],
    queryFn: () => fetchCollection(numericId),
    enabled: Boolean(me) && valid,
    retry: false,
  });

  const items = useQuery({
    queryKey: ['me', 'collections', numericId, 'items'],
    queryFn: () => fetchItems(numericId),
    enabled: Boolean(me) && valid,
    retry: false,
  });

  useEffect(() => {
    if (!collection.data) return;
    setName(collection.data.name);
    setDescription(collection.data.description);
    setIsPublic(collection.data.isPublic);
  }, [collection.data]);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['me', 'collections'] });
  };

  const save = useMutation({
    mutationFn: async () => {
      let response;
      try {
        response = await updateCollection(numericId, { name, description, isPublic });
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
      await refresh();
    },
    onError: (error: unknown) => setFailure(error instanceof Error ? error.message : '保存失败'),
  });

  const removeItem = useMutation({
    mutationFn: async (slug: string) => {
      let response;
      try {
        response = await removeCollectionItem(numericId, slug);
      } catch {
        throw new Error('移除失败，请检查网络后重试');
      }
      if (response.status !== 204) {
        throw new Error(`移除失败（HTTP ${response.status}）`);
      }
    },
    onSuccess: refresh,
    onError: (error: unknown) => setFailure(error instanceof Error ? error.message : '移除失败'),
  });

  const destroy = useMutation({
    mutationFn: async () => {
      let response;
      try {
        response = await deleteCollection(numericId);
      } catch {
        throw new Error('删除失败，请检查网络后重试');
      }
      if (response.status !== 204) {
        const body = response.data as { message?: string } | undefined;
        throw new Error(body?.message ?? `删除失败（HTTP ${response.status}）`);
      }
    },
    onSuccess: refresh,
    onError: (error: unknown) => setFailure(error instanceof Error ? error.message : '删除失败'),
  });

  if (isLoading) return <Skeleton lines={4} />;
  if (!me) {
    return (
      <Navigate to={`/login${returnToParam(`${location.pathname}${location.search}`)}`} replace />
    );
  }
  if (!valid) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <EmptyState title="地址不对" description="收藏夹 id 应该是正整数。" />
      </div>
    );
  }
  if (collection.isPending) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <Skeleton lines={4} />
      </div>
    );
  }
  if (collection.isError) {
    if (collection.error instanceof NotFoundError) {
      return (
        <div className="mx-auto w-full max-w-3xl px-4 py-10">
          <EmptyState
            title="没有这个收藏夹"
            description="链接可能过期了，或者它不是你的。"
            action={
              <Link className="text-sm underline" to="/me/collections">
                回收藏夹
              </Link>
            }
          />
        </div>
      );
    }
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <ErrorState
          title="收藏夹加载失败"
          description={collection.error instanceof Error ? collection.error.message : undefined}
          onRetry={() => void collection.refetch()}
          retrying={collection.isFetching}
        />
      </div>
    );
  }

  const data = collection.data;
  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-8">
      <p className="mb-4 text-sm">
        <Link className="underline" to="/me/collections">
          ← 回收藏夹
        </Link>
      </p>

      <header className="mb-4">
        <h1 className="text-2xl font-semibold">{data.isDefault ? '默认收藏夹' : data.name}</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          {data.isDefault
            ? '默认夹永远私密，也不能删除。'
            : `${data.itemCount} 件 · 建于 ${new Date(data.createdAt).toLocaleDateString('zh-CN')}`}
        </p>
      </header>

      <form
        className="mb-6 flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          名字
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label="收藏夹名字"
            maxLength={40}
            disabled={data.isDefault}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          说明
          <Input
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            aria-label="收藏夹说明"
            maxLength={200}
            disabled={data.isDefault}
          />
        </label>
        <Checkbox
          label="公开"
          checked={isPublic}
          indeterminate={false}
          disabled={data.isDefault}
          onChange={(event) => setIsPublic(event.target.checked)}
        />
        {!data.isDefault ? (
          <div>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? '保存中…' : '保存'}
            </Button>
          </div>
        ) : null}
      </form>

      {failure ? (
        <p role="alert" className="mb-4 text-sm text-red-600 dark:text-red-400">
          {failure}
        </p>
      ) : null}

      {items.isPending ? <Skeleton lines={3} /> : null}

      {items.isError ? (
        <ErrorState
          title="作品列表加载失败"
          description={items.error instanceof Error ? items.error.message : undefined}
          onRetry={() => void items.refetch()}
          retrying={items.isFetching}
        />
      ) : null}

      {items.data && items.data.length === 0 ? (
        <EmptyState title="夹子里还没有作品" description="打开任意一件作品，把它放进这个夹子。" />
      ) : null}

      {items.data && items.data.length > 0 ? (
        <ul className="list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
          {items.data.map((item: CollectionItem) => (
            <li
              key={item.demoSlug}
              className="flex flex-wrap items-baseline justify-between gap-2 py-3"
            >
              <Link
                className="text-base font-medium underline-offset-2 hover:underline"
                to={`/demos/${encodeURIComponent(item.demoSlug)}`}
              >
                {item.title ?? item.demoSlug}
              </Link>
              <div className="flex items-center gap-3">
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {new Date(item.addedAt).toLocaleDateString('zh-CN')}
                </span>
                <Button
                  type="button"
                  disabled={removeItem.isPending}
                  onClick={() => removeItem.mutate(item.demoSlug)}
                >
                  移除
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {!data.isDefault ? (
        <div className="mt-8">
          <Button type="button" disabled={destroy.isPending} onClick={() => destroy.mutate()}>
            {destroy.isPending ? '删除中…' : '删除这个收藏夹'}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
