import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';

import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { getBenchmark, type BenchmarkDetail } from '@/api';

/**
 * 单榜详情：最新一个 active 版本的 primary 指标与名次。
 *
 * # 为什么名次表只取 primary 指标
 *
 * 一张榜可能有多个指标（准确率、耗时、成本），但「第几名」只对主指标成立。
 * 把三个指标的名次混进一张表，读者会以为那是同一个排序。
 *
 * # 为什么没匹配到站内模型的行也显示
 *
 * 用原始名（externalName）显示。藏掉它们，名次表就会有空洞，
 * 而「这个模型我们还没收录」恰恰是运营要看的信息——点进去才知道缺哪条。
 */

class NotFoundError extends Error {}

async function fetchBenchmark(slug: string): Promise<BenchmarkDetail> {
  let response;
  try {
    response = await getBenchmark(slug);
  } catch {
    throw new Error('无法读取这个基准，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  if (response.status === 404) throw new NotFoundError();
  throw new Error(`基准加载失败（HTTP ${response.status}）`);
}

export function BenchmarkDetailPage() {
  const { slug = '' } = useParams();

  const query = useQuery({
    queryKey: ['benchmark', slug],
    queryFn: () => fetchBenchmark(slug),
    enabled: slug !== '',
    retry: false,
  });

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
            title="没有这个基准"
            description="链接可能过期了，或者这张榜已经退役。"
            action={
              <Link className="text-sm underline" to="/benchmarks">
                去基准目录
              </Link>
            }
          />
        </div>
      );
    }
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-10">
        <ErrorState
          title="基准加载失败"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </div>
    );
  }

  const bench = query.data;
  const primary = bench.metrics.find((metric) => metric.isPrimary) ?? null;

  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-8">
      <p className="mb-4 text-sm">
        <Link className="underline" to="/benchmarks">
          ← 返回基准目录
        </Link>
      </p>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold">{bench.name}</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          {bench.publisher || '来源未注明'} · {bench.category || 'general'}
          {bench.version ? ` · 版本 ${bench.version}` : ''}
          {bench.asOf ? ` · 截至 ${bench.asOf}` : ''}
          {bench.participantCount != null ? ` · 参赛 ${bench.participantCount}` : ''}
        </p>
        {bench.description ? (
          <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">{bench.description}</p>
        ) : null}
        {bench.homepageUrl ? (
          <p className="mt-2 text-sm">
            <a className="underline" href={bench.homepageUrl} target="_blank" rel="noreferrer">
              榜单主页
            </a>
          </p>
        ) : null}
      </header>

      {bench.version === null ? (
        <EmptyState
          title="这个基准还没有录入版本"
          description="词条已经在目录里；等有版本与名次之后，这里会显示榜单。"
        />
      ) : null}

      {bench.metrics.length > 0 ? (
        <section aria-labelledby="benchmark-metrics" className="mt-4">
          <h2 id="benchmark-metrics" className="text-lg font-semibold">
            这张榜量什么
          </h2>
          <ul className="mt-2 list-none p-0 text-sm">
            {bench.metrics.map((metric) => (
              <li key={metric.key} className="flex flex-wrap items-baseline gap-x-2 py-1">
                <span>{metric.label}</span>
                <code className="text-xs text-gray-500 dark:text-gray-400">{metric.key}</code>
                {metric.unit ? (
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    单位 {metric.unit}
                  </span>
                ) : null}
                {metric.isPrimary ? (
                  <span className="text-xs text-gray-600 dark:text-gray-300">主指标</span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {bench.scores.length > 0 ? (
        <section aria-labelledby="benchmark-scores" className="mt-6">
          <h2 id="benchmark-scores" className="text-lg font-semibold">
            {primary ? `名次 · ${primary.label}` : '名次'}
          </h2>
          <table className="mt-2 w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 dark:text-gray-400">
                <th className="py-1 pr-3 font-normal">#</th>
                <th className="py-1 pr-3 font-normal">模型</th>
                <th className="py-1 font-normal">分数</th>
              </tr>
            </thead>
            <tbody>
              {bench.scores.map((score) => (
                <tr
                  key={`${score.externalName}-${score.rank ?? 'x'}`}
                  className="border-t border-gray-200 dark:border-gray-800"
                >
                  <td className="py-1 pr-3 align-top text-gray-500 dark:text-gray-400">
                    {score.rank ?? '—'}
                  </td>
                  <td className="py-1 pr-3 align-top">
                    {score.modelSlug ? (
                      <Link
                        className="underline"
                        to={`/models/${encodeURIComponent(score.modelSlug)}`}
                      >
                        {score.modelName || score.externalName}
                      </Link>
                    ) : (
                      <span title="站内还没有收录这个名字">{score.externalName}</span>
                    )}
                  </td>
                  <td className="py-1 align-top">
                    {score.score}
                    {primary?.unit ? ` ${primary.unit}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </section>
  );
}
