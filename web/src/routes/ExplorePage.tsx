import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';

import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { listClassifications, listDemos, type ClassificationCatalog, type DemoList } from '@/api';

/**
 * 探索页（信息架构 D1 的第二个一级入口）。
 *
 * # 这一页卖的是什么
 *
 * 不是第二个作品库：作品库是「我知道要找什么」，探索是「我不知道有什么」。
 * 所以这里不放筛选器，只放三个入口：按分类逛、最近上架、眼下最热。
 *
 * # 为什么分类只列 demoCount > 0 的
 *
 * 词表 92 条，其中大半还没有作品用过。全列出来是一面墙，读者点进去每一格都是空的。
 * 一条都没有时不白屏：给一句「等第一件带分类的作品」，并留去作品库的路。
 *
 * # 为什么精选不在这里
 *
 * 「首页精选」要一张策展表与一套排序（治理域的 demo.featured），现在只有权限键、
 * 没有数据。做一个空区块比不做更糟——读者会以为站点坏了。
 */

const SHORT_LIST = 6;
const FACETS_PER_DIMENSION = 8;

async function fetchCatalog(): Promise<ClassificationCatalog> {
  const response = await listClassifications();
  if (response.status !== 200) throw new Error(`分类目录加载失败（HTTP ${response.status}）`);
  return response.data;
}

async function fetchDemos(sort: 'latest' | 'hot'): Promise<DemoList> {
  const response = await listDemos({ sort, page: 1, pageSize: SHORT_LIST });
  if (response.status !== 200) {
    throw new Error(`作品列表加载失败（HTTP ${response.status}）`);
  }
  return response.data;
}

export function ExplorePage() {
  const catalog = useQuery({
    queryKey: ['classifications'],
    queryFn: fetchCatalog,
    staleTime: 5 * 60 * 1000,
  });
  const latest = useQuery({
    queryKey: ['explore', 'latest'],
    queryFn: () => fetchDemos('latest'),
    staleTime: 60 * 1000,
  });
  const hot = useQuery({
    queryKey: ['explore', 'hot'],
    queryFn: () => fetchDemos('hot'),
    staleTime: 60 * 1000,
  });

  const dimensions = catalog.data?.dimensions ?? [];
  const populated = dimensions
    .map((dimension) => ({
      ...dimension,
      items: (catalog.data?.items ?? [])
        .filter((item) => item.dimension === dimension.dimension && item.demoCount > 0)
        .sort((a, b) => b.demoCount - a.demoCount)
        .slice(0, FACETS_PER_DIMENSION),
    }))
    .filter((dimension) => dimension.items.length > 0);

  return (
    <section className="mx-auto w-full max-w-4xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">探索</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          不知道想看什么的时候，从这里进：按分类逛、看最近上架、看眼下最热。
        </p>
      </header>

      <section aria-labelledby="explore-classifications" className="mt-8">
        <h2 id="explore-classifications" className="text-lg font-semibold">
          按分类浏览
        </h2>
        {catalog.isPending ? <Skeleton lines={3} /> : null}
        {catalog.isError ? (
          <ErrorState
            title="分类目录加载失败"
            description={catalog.error instanceof Error ? catalog.error.message : undefined}
            onRetry={() => void catalog.refetch()}
            retrying={catalog.isFetching}
          />
        ) : null}
        {catalog.data && populated.length === 0 ? (
          <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
            还没有作品打过分类。等第一件带分类的作品通过审核，这里会按形态、技术与题材分组出现。
            也可以直接
            <Link className="ml-1 underline" to="/demos">
              去作品库
            </Link>
            看全部作品。
          </p>
        ) : null}
        {populated.map((dimension) => (
          <div key={dimension.dimension} className="mt-4">
            <h3 className="text-sm text-gray-600 dark:text-gray-300">{dimension.label}</h3>
            <ul className="mt-1 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-sm">
              {dimension.items.map((item) => (
                <li key={item.slug}>
                  <Link
                    className="underline-offset-2 hover:underline"
                    to={`/classifications/${dimension.dimension}/${encodeURIComponent(item.slug)}`}
                  >
                    {item.label}
                  </Link>
                  <span className="ml-1 text-xs text-gray-500 dark:text-gray-400">
                    （{item.demoCount}）
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      <ShortList title="最近上架" query={latest} />
      <ShortList
        title="眼下最热"
        query={hot}
        note="按浏览数 + 2 × 下载数 + 评分人数排序。"
        footer={
          <Link className="underline" to="/rankings">
            看完整榜单 →
          </Link>
        }
      />
    </section>
  );
}

/**
 * 两张短列表共用一块壳：三态、行内容、组尾出口都只有一处。
 *
 * 两张列表的口径不同（新 → 旧 / 热度），但读者看到的形状必须一样；
 * 复制一份的话，下次改行内容就得记得改两处。
 */
function ShortList({
  title,
  query,
  note,
  footer,
}: {
  title: string;
  query: {
    data?: DemoList;
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => unknown;
    isFetching: boolean;
  };
  note?: string;
  footer?: React.ReactNode;
}) {
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">{title}</h2>
      {note ? <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{note}</p> : null}
      {query.isPending ? <Skeleton lines={3} /> : null}
      {query.isError ? (
        <ErrorState
          title="这一段没加载出来"
          description={query.error instanceof Error ? query.error.message : undefined}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}
      {query.data && query.data.items.length === 0 ? (
        <EmptyState title="还没有作品" description="作品通过审核并上架后会出现在这里。" />
      ) : null}
      {query.data && query.data.items.length > 0 ? (
        <>
          <ul className="mt-2 list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
            {query.data.items.map((demo) => (
              <li key={demo.slug} className="flex flex-wrap items-baseline gap-x-3 py-2">
                <Link
                  className="text-base font-medium underline-offset-2 hover:underline"
                  to={`/demos/${encodeURIComponent(demo.slug)}`}
                >
                  {demo.title ?? '（无标题）'}
                </Link>
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {new Date(demo.createdAt).toLocaleDateString('zh-CN')}
                </span>
              </li>
            ))}
          </ul>
          {footer ? <p className="mt-2 text-sm">{footer}</p> : null}
          {!footer ? (
            <p className="mt-2 text-sm">
              <Link className="underline" to="/demos">
                去作品库看全部 →
              </Link>
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
