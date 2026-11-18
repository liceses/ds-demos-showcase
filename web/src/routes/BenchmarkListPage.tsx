import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';

import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { listBenchmarks, type BenchmarkSummary } from '@/api';

/**
 * 第三方基准目录（模型域 §5.3 的读取侧）。
 *
 * # 为什么没有「综合分」一列
 *
 * 不同榜单的口径、参赛数、是否自报都不同，归一化方案在模型域里还是待定项。
 * 摆一个可比的数字出来，读者会真的拿它去比——而我们还没决定怎么比。
 *
 * # 为什么 0 版本 / 0 模型的行也列
 *
 * 那是「录了词条、还没导数据」的正常状态。隐藏它，目录看起来会比实际小，
 * 而维护者也不知道还有哪几张榜等着灌。
 */

async function fetchBenchmarks(): Promise<BenchmarkSummary[]> {
  let response;
  try {
    response = await listBenchmarks();
  } catch {
    throw new Error('无法读取基准目录，请刷新后重试');
  }
  if (response.status === 200) return response.data.items;
  throw new Error(`基准目录加载失败（HTTP ${response.status}）`);
}

export function BenchmarkListPage() {
  const query = useQuery({
    queryKey: ['benchmarks'],
    queryFn: fetchBenchmarks,
    staleTime: 5 * 60 * 1000,
  });

  return (
    <section className="mx-auto w-full max-w-4xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">第三方基准</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          模型在外部榜单上的名次。这里只摆每张榜给了什么，不合并成综合分。
        </p>
      </header>

      {query.isPending ? <Skeleton lines={5} lineHeight="h-10" /> : null}

      {query.isError ? (
        <ErrorState
          title="基准目录加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}

      {query.data && query.data.length === 0 ? (
        <EmptyState
          title="还没有收录基准"
          description="模型页上的基准数据来自这里；录入之后会按榜单分组出现。"
        />
      ) : null}

      {query.data && query.data.length > 0 ? (
        <ul className="list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
          {query.data.map((item) => (
            <li key={item.slug} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3">
              <Link
                className="text-base font-medium underline-offset-2 hover:underline"
                to={`/benchmarks/${encodeURIComponent(item.slug)}`}
              >
                {item.name}
              </Link>
              <span className="text-xs text-gray-500 dark:text-gray-400">
                {item.publisher || '来源未注明'} · {item.category || 'general'}
              </span>
              <span className="w-full text-xs text-gray-500 dark:text-gray-400">
                {item.versionCount === 0
                  ? '还没有录入版本'
                  : `${item.versionCount} 个版本 · 最新 ${item.latestVersion} · 匹配到 ${item.modelCount} 个模型`}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
