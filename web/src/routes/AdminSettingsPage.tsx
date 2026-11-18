import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useLocation } from 'react-router';

import { Button, Checkbox, ErrorState, Input, Skeleton } from '@/components/ui';
import { listSiteSettings, updateSiteSetting, type Setting } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 站点参数（`/admin/settings`）。
 *
 * # 为什么开关立刻生效、数字与字符串要按保存
 *
 * 开关只有「开」和「关」两个完整状态；输入框有中间态（`9` 可能是在打 `90`），
 * 每敲一下就提交会把服务端 400 显示成打字错误。
 *
 * # 为什么改完要作废「收件箱」等缓存
 *
 * 这些值是全站口径（保留天数、分页上限）。留在别的页面缓存里，操作员会觉得「改了没生效」。
 */

class ForbiddenError extends Error {}

async function fetchSettings(): Promise<Setting[]> {
  let response;
  try {
    response = await listSiteSettings();
  } catch {
    throw new Error('无法读取站点参数，请刷新后重试');
  }
  if (response.status === 200) return response.data.items;
  if (response.status === 403) throw new ForbiddenError();
  throw new Error(`站点参数加载失败（HTTP ${response.status}）`);
}

export function AdminSettingsPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const queryClient = useQueryClient();

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  const query = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: fetchSettings,
    enabled: Boolean(me),
    retry: false,
  });

  // 非布尔项的草稿：只补还没填过的键，刷新不冲掉正在输的值。
  useEffect(() => {
    if (!query.data) return;
    setDrafts((previous) => {
      const next = { ...previous };
      for (const item of query.data ?? []) {
        if (item.valueType !== 'boolean' && next[item.key] === undefined) {
          next[item.key] = String(item.value);
        }
      }
      return next;
    });
  }, [query.data]);

  const save = useMutation({
    mutationFn: async (input: { key: string; value: unknown }) => {
      let response;
      try {
        response = await updateSiteSetting(input.key, { value: input.value });
      } catch {
        throw Object.assign(new Error('保存失败，请检查网络后重试'), { key: input.key });
      }
      if (response.status !== 200) {
        const body = response.data as { message?: string } | undefined;
        throw Object.assign(new Error(body?.message ?? `保存失败（HTTP ${response.status}）`), {
          key: input.key,
        });
      }
      return response.data;
    },
    onSuccess: async () => {
      setFailure(null);
      await queryClient.invalidateQueries({ queryKey: ['admin', 'settings'] });
    },
    onError: (error: unknown) => {
      setFailure({
        key: (error as { key?: string }).key ?? '',
        message: error instanceof Error ? error.message : '保存失败',
      });
    },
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
        <Skeleton lines={5} lineHeight="h-10" />
      </div>
    );
  }

  if (query.isError && query.error instanceof ForbiddenError) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <p className="text-sm text-gray-700 dark:text-gray-300">这个账号没有改站点参数的权限。</p>
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <ErrorState
          title="站点参数加载失败"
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
        <h1 className="text-2xl font-semibold">站点参数</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          全站生效。没改过的项按注册表默认值运行；每次改动都会留下审计。
        </p>
      </header>

      <ul className="list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
        {items.map((item) => (
          <li key={item.key} className="py-4">
            <p className="text-sm">
              <code className="text-xs text-gray-500 dark:text-gray-400">{item.key}</code>
            </p>
            {item.valueType !== 'boolean' ? (
              <p className="mt-1 text-sm text-gray-700 dark:text-gray-300">{item.description}</p>
            ) : null}

            {item.valueType === 'boolean' ? (
              <div className="mt-2">
                <Checkbox
                  label={item.description}
                  checked={item.value === true}
                  indeterminate={false}
                  disabled={save.isPending}
                  onChange={(event) => save.mutate({ key: item.key, value: event.target.checked })}
                />
              </div>
            ) : null}

            {item.valueType === 'number' || item.valueType === 'string' ? (
              <div className="mt-2 flex items-end gap-2">
                <label className="flex flex-1 flex-col gap-1 text-sm">
                  取值
                  <Input
                    type={item.valueType === 'number' ? 'number' : 'text'}
                    value={drafts[item.key] ?? ''}
                    onChange={(event) =>
                      setDrafts((previous) => ({ ...previous, [item.key]: event.target.value }))
                    }
                    aria-label={`${item.key} 的取值`}
                    disabled={save.isPending}
                  />
                </label>
                <Button
                  type="button"
                  disabled={save.isPending}
                  onClick={() =>
                    save.mutate({
                      key: item.key,
                      value:
                        item.valueType === 'number'
                          ? Number(drafts[item.key] ?? '')
                          : (drafts[item.key] ?? ''),
                    })
                  }
                >
                  保存
                </Button>
              </div>
            ) : null}

            {item.valueType === 'json' ? (
              <pre className="mt-2 overflow-x-auto rounded border border-gray-200 p-2 text-xs dark:border-gray-800">
                {JSON.stringify(item.value, null, 2)}
              </pre>
            ) : null}

            {failure && failure.key === item.key ? (
              <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
                {failure.message}
              </p>
            ) : null}
          </li>
        ))}
      </ul>

      {items.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">注册表里还没有站点参数。</p>
      ) : null}
    </section>
  );
}
