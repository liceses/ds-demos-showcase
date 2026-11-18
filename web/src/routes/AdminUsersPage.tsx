import { useState } from 'react';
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
  listAdminUsers,
  setAdminUserRole,
  setAdminUserStatus,
  type AdminUser,
  type AdminUserList,
} from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 账号列表（`/admin/users`）。
 *
 * # 为什么筛选要点按钮而不是边打边查
 *
 * 账号表是全站最贵的一次查询（三张表 LEFT JOIN + 小写匹配）。边打边查在输入
 * 「demo-author」时会发 11 次查询，前 10 次的结果没人看。
 *
 * # 为什么没有「封禁 / 改角色」按钮
 *
 * 那两个动作还没有端点；先给列表与定位能力，动作等接口一起上。
 * 放一个点了没反应的按钮，等于让人以为封不掉是页面问题。
 */

class ForbiddenError extends Error {}

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'active', label: '正常' },
  { value: 'pending', label: '待验证' },
  { value: 'suspended', label: '暂停' },
  { value: 'banned', label: '封禁' },
  { value: 'deleted', label: '已注销' },
] as const;

const ROLE_OPTIONS = [
  { value: '', label: '全部角色' },
  { value: 'user', label: '普通用户' },
  { value: 'moderator', label: '版主' },
  { value: 'admin', label: '管理员' },
] as const;

const ROLE_ASSIGN_OPTIONS = ROLE_OPTIONS.filter((option) => option.value !== '');

const PAGE_SIZE = 50;

function readPage(raw: string | null): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

async function fetchUsers(params: {
  q: string;
  status: string;
  role: string;
  page: number;
}): Promise<AdminUserList> {
  let response;
  try {
    response = await listAdminUsers({
      q: params.q || undefined,
      status: params.status || undefined,
      role: params.role || undefined,
      page: params.page,
      pageSize: PAGE_SIZE,
    });
  } catch {
    throw new Error('无法读取账号列表，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  if (response.status === 403) throw new ForbiddenError();
  throw new Error(`账号列表加载失败（HTTP ${response.status}）`);
}

export function AdminUsersPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const q = searchParams.get('q') ?? '';
  const status = searchParams.get('status') ?? '';
  const role = searchParams.get('role') ?? '';
  const page = readPage(searchParams.get('page'));

  const [draftQ, setDraftQ] = useState(q);
  // 角色下拉的草稿：点「保存角色」才提交，改到一半不该生效。
  const [roleDrafts, setRoleDrafts] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{ sub: string; message: string } | null>(null);
  const queryClient = useQueryClient();

  // 两个动作都返回更新后的账号；成功后作废列表，让「状态」列立刻反映新值。
  const afterChange = async () => {
    setFailure(null);
    await queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
  };
  const failWith = (sub: string, error: unknown) => {
    setFailure({
      sub,
      message: error instanceof Error ? error.message : '保存失败',
    });
  };

  const changeRole = useMutation({
    mutationFn: async (input: { sub: string; role: string }) => {
      let response;
      try {
        response = await setAdminUserRole(input.sub, { role: input.role });
      } catch {
        throw Object.assign(new Error('保存失败，请检查网络后重试'), { sub: input.sub });
      }
      if (response.status !== 200) {
        const body = response.data as { message?: string } | undefined;
        throw Object.assign(new Error(body?.message ?? `保存失败（HTTP ${response.status}）`), {
          sub: input.sub,
        });
      }
      return response.data;
    },
    onSuccess: afterChange,
    onError: (error: unknown) => failWith((error as { sub?: string }).sub ?? '', error),
  });

  const changeStatus = useMutation({
    mutationFn: async (input: { sub: string; status: string }) => {
      let response;
      try {
        response = await setAdminUserStatus(input.sub, { status: input.status });
      } catch {
        throw Object.assign(new Error('保存失败，请检查网络后重试'), { sub: input.sub });
      }
      if (response.status !== 200) {
        const body = response.data as { message?: string } | undefined;
        throw Object.assign(new Error(body?.message ?? `保存失败（HTTP ${response.status}）`), {
          sub: input.sub,
        });
      }
      return response.data;
    },
    onSuccess: afterChange,
    onError: (error: unknown) => failWith((error as { sub?: string }).sub ?? '', error),
  });

  const query = useQuery({
    queryKey: ['admin', 'users', q, status, role, page],
    queryFn: () => fetchUsers({ q, status, role, page }),
    enabled: Boolean(me),
    retry: false,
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
    <section className="mx-auto w-full max-w-5xl px-4 py-8">
      <header className="mb-4">
        <h1 className="text-2xl font-semibold">账号</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          只读列表；封禁与改角色还没有端点。
        </p>
      </header>

      <form
        className="mb-4 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          updateParams({ q: draftQ.trim() });
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          搜索
          <Input
            value={draftQ}
            onChange={(event) => setDraftQ(event.target.value)}
            placeholder="用户名 / 昵称 / 邮箱"
            aria-label="搜索账号"
            maxLength={100}
          />
        </label>
        <Select
          ariaLabel="按状态筛选"
          value={status}
          options={STATUS_OPTIONS}
          onChange={(value) => updateParams({ status: value })}
        />
        <Select
          ariaLabel="按角色筛选"
          value={role}
          options={ROLE_OPTIONS}
          onChange={(value) => updateParams({ role: value })}
        />
        <Button type="submit">筛选</Button>
      </form>

      {query.isPending ? <Skeleton lines={5} lineHeight="h-10" /> : null}

      {query.isError && query.error instanceof ForbiddenError ? (
        <p className="text-sm text-gray-700 dark:text-gray-300">这个账号没有查看账号的权限。</p>
      ) : null}

      {query.isError && !(query.error instanceof ForbiddenError) ? (
        <ErrorState
          title="账号列表加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}

      {query.data && query.data.items.length === 0 ? (
        <EmptyState
          title="没有匹配的账号"
          description="换个关键词，或者清掉状态 / 角色筛选。"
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
                <th className="py-1 pr-3 font-normal">账号</th>
                <th className="py-1 pr-3 font-normal">邮箱</th>
                <th className="py-1 pr-3 font-normal">角色</th>
                <th className="py-1 pr-3 font-normal">状态</th>
                <th className="py-1 pr-3 font-normal">注册时间</th>
                <th className="py-1 font-normal">操作</th>
              </tr>
            </thead>
            <tbody>
              {query.data.items.map((item: AdminUser) => (
                <tr key={item.sub} className="border-t border-gray-200 dark:border-gray-800">
                  <td className="py-1 pr-3 align-top">
                    {item.displayName || item.username || '（无资料）'}
                    {item.username ? (
                      <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">
                        {item.username}
                      </span>
                    ) : null}
                  </td>
                  <td className="py-1 pr-3 align-top text-gray-600 dark:text-gray-300">
                    {item.email ?? '—'}
                  </td>
                  <td className="py-1 pr-3 align-top">{item.role}</td>
                  <td className="py-1 pr-3 align-top">{item.status}</td>
                  <td className="py-1 pr-3 align-top text-gray-600 dark:text-gray-300">
                    {new Date(item.createdAt).toLocaleDateString('zh-CN')}
                  </td>
                  <td className="py-1 align-top">
                    {item.username === me.username ? (
                      <span className="text-xs text-gray-500 dark:text-gray-400">当前账号</span>
                    ) : (
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-2">
                          <Select
                            ariaLabel={`${item.username || item.sub} 的角色`}
                            value={roleDrafts[item.sub] ?? item.role}
                            options={ROLE_ASSIGN_OPTIONS}
                            onChange={(value) =>
                              setRoleDrafts((previous) => ({ ...previous, [item.sub]: value }))
                            }
                          />
                          <Button
                            type="button"
                            disabled={changeRole.isPending}
                            onClick={() =>
                              changeRole.mutate({
                                sub: item.sub,
                                role: roleDrafts[item.sub] ?? item.role,
                              })
                            }
                          >
                            保存角色
                          </Button>
                        </div>
                        <Button
                          type="button"
                          disabled={changeStatus.isPending}
                          onClick={() =>
                            changeStatus.mutate({
                              sub: item.sub,
                              status: item.status === 'banned' ? 'active' : 'banned',
                            })
                          }
                        >
                          {item.status === 'banned' ? '解封' : '封禁'}
                        </Button>
                        {failure && failure.sub === item.sub ? (
                          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                            {failure.message}
                          </p>
                        ) : null}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-4 flex items-center justify-between">
            <span className="text-sm text-gray-500 dark:text-gray-400">
              共 {query.data.total} 个账号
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
