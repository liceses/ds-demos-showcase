import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useLocation } from 'react-router';

import { Button, ErrorState, Input, Skeleton, Textarea } from '@/components/ui';
import { getMyProfile, updateMyProfile, type PublicProfile } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 资料设置（信息架构 §4.2 的 `/me/settings/profile`）。
 *
 * # 为什么只改昵称与简介
 *
 * username 是作者页地址的一部分（`/u/:username`），改它等于让所有已发出的链接同时失效；
 * 那需要一条带重定向历史的路径，不是这个表单顺手能做的事。头像也不在这里：
 * 上传要过格式、尺寸与存储三道，是另一条端点。
 *
 * # 为什么保存后要把 `/me` 也作废
 *
 * 顶栏显示的是 `/me` 里的昵称。只刷新本页资料的话，用户改完名字会看到
 * 「页面里是新名字、右上角还是旧名字」，像是没保存成功。作者页同理。
 */
const DISPLAY_MAX = 50;
const BIO_MAX = 500;

async function fetchProfile(): Promise<PublicProfile> {
  let response;
  try {
    response = await getMyProfile();
  } catch {
    throw new Error('无法读取资料，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  throw new Error(`资料加载失败（HTTP ${response.status}）`);
}

export function ProfileSettingsPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const queryClient = useQueryClient();

  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['me', 'profile'],
    queryFn: fetchProfile,
    enabled: Boolean(me),
    retry: false,
  });

  // 资料到了才填表：拿空串预填会把「还没加载」和「本来是空」混成同一种状态。
  useEffect(() => {
    if (!query.data) return;
    setDisplayName(query.data.displayName);
    setBio(query.data.bio);
  }, [query.data]);

  const save = useMutation({
    mutationFn: async () => {
      let response;
      try {
        response = await updateMyProfile({ displayName, bio });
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
      setSaved(true);
      setError(null);
      // 顶栏与作者页读的都是这两份缓存。
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      await queryClient.invalidateQueries({ queryKey: ['author'] });
    },
    onError: (err: unknown) => {
      setSaved(false);
      setError(err instanceof Error ? err.message : '保存失败');
    },
  });

  if (isLoading) return <Skeleton lines={5} />;
  if (!me) {
    return (
      <Navigate to={`/login${returnToParam(`${location.pathname}${location.search}`)}`} replace />
    );
  }

  if (query.isPending) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-10">
        <Skeleton lines={5} lineHeight="h-8" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 py-10">
        <ErrorState
          title="资料加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </div>
    );
  }

  const profile = query.data;
  return (
    <section className="mx-auto w-full max-w-2xl px-4 py-8">
      <p className="mb-4 text-sm">
        <Link className="underline" to="/me/demos">
          ← 返回我的作品
        </Link>
        <span className="mx-2 text-gray-400">·</span>
        <Link className="underline" to="/me/settings/preferences">
          偏好设置
        </Link>
      </p>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold">资料设置</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          昵称与简介会显示在作者页（/u/{profile.username}）上。用户名不可改——它是这个地址。
        </p>
      </header>

      <div className="mb-6 flex items-center gap-3">
        {profile.avatarUrl ? (
          <img src={profile.avatarUrl} alt="" className="h-14 w-14 rounded-full object-cover" />
        ) : (
          <div
            aria-hidden
            className="flex h-14 w-14 items-center justify-center rounded-full bg-gray-100 text-lg text-gray-500 dark:bg-gray-800 dark:text-gray-300"
          >
            {(profile.displayName || profile.username).slice(0, 1)}
          </div>
        )}
        <p className="text-xs text-gray-500 dark:text-gray-400">头像上传暂未开放。</p>
      </div>

      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setSaved(false);
          save.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          昵称（最多 {DISPLAY_MAX} 字，留空则显示用户名）
          <Input
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            maxLength={DISPLAY_MAX}
            aria-label="昵称"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          简介（最多 {BIO_MAX} 字）
          <Textarea
            value={bio}
            onChange={(event) => setBio(event.target.value)}
            rows={5}
            maxLength={BIO_MAX}
            aria-label="简介"
          />
        </label>

        {error ? (
          <p className="m-0 text-sm text-red-600 dark:text-red-400" role="alert">
            {error}
          </p>
        ) : null}
        {saved ? (
          <p className="m-0 text-sm text-green-700 dark:text-green-400" role="status">
            已保存。
          </p>
        ) : null}

        <div>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? '保存中…' : '保存'}
          </Button>
        </div>
      </form>
    </section>
  );
}
