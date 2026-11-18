import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router';

import { Button, EmptyState, ErrorState, Input, Pagination, Skeleton } from '@/components/ui';
import { listAuditLog, type AuditEntry, type AuditList } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { returnToParam } from '@/lib/return-to';

/**
 * 审计列表（`/admin/audit`）。
 *
 * # 为什么不在这里显示 before / after
 *
 * 两列可能很大，50 行会把响应撑成几 MB。列表的用途是「找到那一条」，改了什么点进去看。
 *
 * # 为什么筛选是精确匹配而不是模糊
 *
 * 审计的 action / entity_type 都是登记过的取值域，模糊匹配只会让人以为自己筛到了。
 */

class ForbiddenError extends Error {}

const PAGE_SIZE = 50;

function readPage(raw: string | null): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

async function fetchAudit(params: {
  action: string;
  entityType: string;
  page: number;
}): Promise<AuditList> {
  let response;
  try {
    response = await listAuditLog({
      action: params.action || undefined,
      entityType: params.entityType || undefined,
      page: params.page,
      pageSize: PAGE_SIZE,
    });
  } catch {
    throw new Error('无法读取审计，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  if (response.status === 403) throw new ForbiddenError();
  throw new Error(`审计加载失败（HTTP ${response.status}）`);
}

export function AdminAuditPage() {
  const { me, isLoading } = useAuth();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const action = searchParams.get('action') ?? '';
  const entityType = searchParams.get('entityType') ?? '';
  const page = readPage(searchParams.get('page'));

  const [draftAction, setDraftAction] = useState(action);
  const [draftEntity, setDraftEntity] = useState(entityType);

  const query = useQuery({
    queryKey: ['admin', 'audit', action, entityType, page],
    queryFn: () => fetchAudit({ action, entityType, page }),
    enabled: Boolean(me),
    retry: false,
  });

  if (isLoading) return <Skeleton lines={5} />;
  if (!me) {
    return (
      <Navigate to={`/login${returnToParam(`${location.pathname}${location.search}`)}`} replace />
    );
  }

  return (
    <section className="mx-auto w-full max-w-5xl px-4 py-8">
      <header className="mb-4">
        <h1 className="text-2xl font-semibold">审计</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          最近发生的动作，倒序。列表不带改前 / 改后快照，点进去看。
        </p>
      </header>

      <form
        className="mb-4 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const params = new URLSearchParams(searchParams);
          if (draftAction.trim()) params.set('action', draftAction.trim());
          else params.delete('action');
          if (draftEntity.trim()) params.set('entityType', draftEntity.trim());
          else params.delete('entityType');
          params.delete('page');
          setSearchParams(params);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          动作
          <Input
            value={draftAction}
            onChange={(event) => setDraftAction(event.target.value)}
            placeholder="如 role_set"
            aria-label="按动作筛选"
            maxLength={64}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          实体类型
          <Input
            value={draftEntity}
            onChange={(event) => setDraftEntity(event.target.value)}
            placeholder="如 account"
            aria-label="按实体类型筛选"
            maxLength={64}
          />
        </label>
        <Button type="submit">筛选</Button>
      </form>

      {query.isPending ? <Skeleton lines={5} lineHeight="h-10" /> : null}

      {query.isError && query.error instanceof ForbiddenError ? (
        <p className="text-sm text-gray-700 dark:text-gray-300">这个账号没有读审计的权限。</p>
      ) : null}

      {query.isError && !(query.error instanceof ForbiddenError) ? (
        <ErrorState
          title="审计加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}

      {query.data && query.data.items.length === 0 ? (
        <EmptyState
          title="没有匹配的审计"
          description="换个动作名或实体类型，或者清掉筛选。"
          action={
            <Button
              type="button"
              onClick={() => {
                setDraftAction('');
                setDraftEntity('');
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
                <th className="py-1 pr-3 font-normal">时间</th>
                <th className="py-1 pr-3 font-normal">动作</th>
                <th className="py-1 pr-3 font-normal">对象</th>
                <th className="py-1 pr-3 font-normal">操作者</th>
                <th className="py-1 font-normal">说明</th>
              </tr>
            </thead>
            <tbody>
              {query.data.items.map((entry: AuditEntry) => (
                <tr key={entry.id} className="border-t border-gray-200 dark:border-gray-800">
                  <td className="py-1 pr-3 align-top text-gray-600 dark:text-gray-300">
                    <Link className="underline" to={`/admin/audit/${entry.id}`}>
                      {new Date(entry.createdAt).toLocaleString('zh-CN')}
                    </Link>
                  </td>
                  <td className="py-1 pr-3 align-top">{entry.action}</td>
                  <td className="py-1 pr-3 align-top">
                    {entry.entityType} #{entry.entityId}
                  </td>
                  <td className="py-1 pr-3 align-top">
                    {entry.actorId == null ? 'system' : `#${entry.actorId} · ${entry.actorRole}`}
                  </td>
                  <td className="py-1 align-top text-gray-600 dark:text-gray-300">
                    {entry.reason || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-4 flex items-center justify-between">
            <span className="text-sm text-gray-500 dark:text-gray-400">
              共 {query.data.total} 条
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
