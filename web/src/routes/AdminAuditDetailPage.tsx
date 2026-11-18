import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';

import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { getAuditLog, type AuditEntryDetail } from '@/api';

/**
 * 一条审计（`/admin/audit/:id`）。
 *
 * 快照按 JSON 原样摆出来，不翻译成表格：审计的读者要看到**库里到底写了什么**，
 * 而不是我们二次解释过的版本。
 */

class NotFoundError extends Error {}

async function fetchEntry(id: number): Promise<AuditEntryDetail> {
  let response;
  try {
    response = await getAuditLog(id);
  } catch {
    throw new Error('无法读取这条审计，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  if (response.status === 404) throw new NotFoundError();
  throw new Error(`审计加载失败（HTTP ${response.status}）`);
}

export function AdminAuditDetailPage() {
  const { id = '' } = useParams();
  const numericId = Number(id);
  const valid = Number.isInteger(numericId) && numericId > 0;

  const query = useQuery({
    queryKey: ['admin', 'audit', numericId],
    queryFn: () => fetchEntry(numericId),
    enabled: valid,
    retry: false,
  });

  if (!valid) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <EmptyState title="地址不对" description="审计 id 应该是正整数。" />
      </div>
    );
  }

  if (query.isPending) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <Skeleton lines={6} />
      </div>
    );
  }

  if (query.isError) {
    if (query.error instanceof NotFoundError) {
      return (
        <div className="mx-auto w-full max-w-3xl px-4 py-10">
          <EmptyState
            title="没有这条审计"
            description="链接可能过期了，或者 id 写错了。"
            action={
              <Link className="text-sm underline" to="/admin/audit">
                回审计列表
              </Link>
            }
          />
        </div>
      );
    }
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <ErrorState
          title="审计加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </div>
    );
  }

  const entry = query.data;
  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-8">
      <p className="mb-4 text-sm">
        <Link className="underline" to="/admin/audit">
          ← 回审计列表
        </Link>
      </p>

      <header className="mb-4">
        <h1 className="text-2xl font-semibold">审计 #{entry.id}</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          {new Date(entry.createdAt).toLocaleString('zh-CN')}
        </p>
      </header>

      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-sm">
        <dt className="text-gray-500 dark:text-gray-400">动作</dt>
        <dd className="m-0">{entry.action}</dd>
        <dt className="text-gray-500 dark:text-gray-400">对象</dt>
        <dd className="m-0">
          {entry.entityType} #{entry.entityId}
        </dd>
        <dt className="text-gray-500 dark:text-gray-400">操作者</dt>
        <dd className="m-0">
          {entry.actorId == null ? 'system' : `#${entry.actorId} · ${entry.actorRole}`}
        </dd>
        <dt className="text-gray-500 dark:text-gray-400">说明</dt>
        <dd className="m-0">{entry.reason || '—'}</dd>
      </dl>

      <h2 className="mt-6 text-lg font-semibold">改前</h2>
      <pre className="overflow-x-auto rounded border border-gray-200 p-2 text-xs dark:border-gray-800">
        {entry.before == null ? '（没有快照）' : JSON.stringify(entry.before, null, 2)}
      </pre>

      <h2 className="mt-4 text-lg font-semibold">改后</h2>
      <pre className="overflow-x-auto rounded border border-gray-200 p-2 text-xs dark:border-gray-800">
        {entry.after == null ? '（没有快照）' : JSON.stringify(entry.after, null, 2)}
      </pre>
    </section>
  );
}
