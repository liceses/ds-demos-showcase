import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useLocation } from 'react-router';

import { Button, Checkbox, ErrorState, Input, Skeleton } from '@/components/ui';
import { listMyPreferences, updateMyPreference, type Preference } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 偏好设置（信息架构 §4.2 的 `/me/settings/preferences`）。
 *
 * # 为什么控件类型来自接口而不是页面写死
 *
 * 每个注册项带着 `valueType`（boolean / number / string / json）。页面按它选控件，
 * 注册表加一项——只要还是这几种类型——这里不用改一行；写死「这三个键」才是第二份注册表。
 *
 * # 为什么布尔值改完立刻生效、数字要按保存
 *
 * 开关没有「半开」的状态，点一下就是一个完整的意图；数字输入框有中间态（"9" 可能是
 * 在输入 "90"），每敲一个字符就提交会把服务端 400 显示成打字错误。所以数字走显式保存。
 *
 * # 默认值不在这个页面
 *
 * 没存过值行的人读到的就是注册表默认值（服务端已经合并好）。页面不显示「默认」标记，
 * 因为「用户设成和默认一样」与「没设过」在行为上没有区别。
 */

async function fetchPreferences(): Promise<Preference[]> {
  let response;
  try {
    response = await listMyPreferences();
  } catch {
    throw new Error('无法读取偏好设置，请刷新后重试');
  }
  if (response.status === 200) return response.data.items;
  throw new Error(`偏好设置加载失败（HTTP ${response.status}）`);
}

export function PreferencesPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const queryClient = useQueryClient();

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  const query = useQuery({
    queryKey: ['me', 'preferences'],
    queryFn: fetchPreferences,
    enabled: Boolean(me),
    retry: false,
  });

  // 数字项的表单初值。只补「还没有草稿」的键：刷新后重新编辑不该把用户正在输的值冲掉。
  useEffect(() => {
    if (!query.data) return;
    setDrafts((previous) => {
      const next = { ...previous };
      for (const item of query.data ?? []) {
        if (item.valueType === 'number' && next[item.key] === undefined) {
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
        response = await updateMyPreference({ key: input.key, value: input.value });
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
      await queryClient.invalidateQueries({ queryKey: ['me', 'preferences'] });
    },
    onError: (error: unknown) => {
      const key = (error as { key?: string }).key ?? '';
      setFailure({ key, message: error instanceof Error ? error.message : '保存失败' });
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
      <div className="mx-auto w-full max-w-2xl px-4 py-10">
        <Skeleton lines={4} lineHeight="h-10" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-10">
        <ErrorState
          title="偏好设置加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </div>
    );
  }

  const items = query.data ?? [];

  return (
    <section className="mx-auto w-full max-w-2xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">偏好设置</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          这些设置只影响你自己的账号；没改过的项按站点默认值生效。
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

            {item.valueType === 'number' ? (
              <div className="mt-2 flex items-end gap-2">
                <label className="flex flex-col gap-1 text-sm">
                  取值
                  <Input
                    type="number"
                    min={1}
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
                    save.mutate({ key: item.key, value: Number(drafts[item.key] ?? '') })
                  }
                >
                  保存
                </Button>
              </div>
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
        <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">还没有可配置的偏好项。</p>
      ) : null}
    </section>
  );
}
