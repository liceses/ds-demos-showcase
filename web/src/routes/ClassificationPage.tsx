import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';

import { EmptyState, ErrorState, Pagination, Skeleton } from '@/components/ui';
import {
  listClassifications,
  listDemos,
  type ClassificationCatalog,
  type DemoList,
  type ListDemosParams,
} from '@/api';

/**
 * 分类页（信息架构 §4.1 / TAG-007）。
 *
 * # 为什么路径里必须带维度段
 *
 * `classifications` 的唯一约束是 `UNIQUE (dimension, slug)`——slug 只在维度内唯一，
 * 「钢琴」在题材里是乐器，在形态里可能是音乐类小游戏。只写 `/classifications/钢琴`
 * 会让两个维度下的同名 slug 撞在同一段地址上，谁先谁后全靠运气。
 *
 * # 为什么这一页不再自己算「有多少件作品」
 *
 * 目录项已经带 `demoCount`（口径与列表端点同源）。再发一次 `pageSize=1` 只为读 total，
 * 等于同一个数字有两个出处；分页数仍然用列表响应的 total，因为翻页那一份是活的。
 */

const PAGE_SIZE = 12;

const DIMENSIONS = ['genre', 'technique', 'subject'] as const;
type Dimension = (typeof DIMENSIONS)[number];

/**
 * 路径里的维度可能是用户手改的。只认契约里的三个值，其余一律当「没有这个分类」——
 * 拿一个陌生维度去请求列表，只会得到一份看不懂的空结果。
 */
function readDimension(raw: string | undefined): Dimension | null {
  return DIMENSIONS.find((dimension) => dimension === raw) ?? null;
}

function readPage(raw: string | null): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

async function fetchCatalog(): Promise<ClassificationCatalog> {
  const response = await listClassifications();
  if (response.status !== 200) {
    throw new Error(`分类目录加载失败（HTTP ${response.status}）`);
  }
  return response.data;
}

/** 维度 → 列表请求参数。参数名是契约固定的三个，不能按字符串拼。 */
function demoRequest(dimension: Dimension, slug: string, page: number): ListDemosParams {
  const request: ListDemosParams = { page, pageSize: PAGE_SIZE };
  switch (dimension) {
    case 'genre':
      request.genre = [slug];
      break;
    case 'technique':
      request.technique = [slug];
      break;
    case 'subject':
      request.subject = [slug];
      break;
  }
  return request;
}

async function fetchDemos(dimension: Dimension, slug: string, page: number): Promise<DemoList> {
  const response = await listDemos(demoRequest(dimension, slug, page));
  if (response.status !== 200) {
    throw new Error(`这个分类下的作品加载失败（HTTP ${response.status}）`);
  }
  return response.data;
}

export function ClassificationPage() {
  const { dimension: rawDimension = '', slug = '' } = useParams();
  const dimension = readDimension(rawDimension);
  const [searchParams, setSearchParams] = useSearchParams();
  const page = readPage(searchParams.get('page'));

  const catalog = useQuery({
    queryKey: ['classifications'],
    queryFn: fetchCatalog,
    staleTime: 5 * 60 * 1000,
  });

  const item =
    catalog.data?.items.find(
      (candidate) => candidate.dimension === dimension && candidate.slug === slug,
    ) ?? null;

  const demos = useQuery({
    queryKey: ['classification-demos', dimension, slug, page],
    queryFn: () => fetchDemos(dimension as Dimension, slug, page),
    // 词条不存在时不请求：那只会换回一份空列表，让「没有这个分类」看起来像「没有作品」。
    enabled: item !== null,
  });

  if (dimension === null) {
    return <NotFound />;
  }

  if (catalog.isPending) {
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-10">
        <Skeleton lines={6} />
      </div>
    );
  }

  if (catalog.isError) {
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-10">
        <ErrorState
          title="分类目录加载失败"
          description={catalog.error instanceof Error ? catalog.error.message : undefined}
          onRetry={() => void catalog.refetch()}
          retrying={catalog.isFetching}
        />
      </div>
    );
  }

  if (!item) {
    return <NotFound />;
  }

  const dimensionLabel =
    catalog.data?.dimensions.find((entry) => entry.dimension === dimension)?.label ?? dimension;
  const parent =
    item.parentSlug != null
      ? (catalog.data?.items.find(
          (candidate) => candidate.dimension === dimension && candidate.slug === item.parentSlug,
        ) ?? null)
      : null;
  const children = (catalog.data?.items ?? []).filter(
    (candidate) => candidate.dimension === dimension && candidate.parentSlug === slug,
  );
  const pageCount = demos.data ? Math.max(1, Math.ceil(demos.data.total / demos.data.pageSize)) : 1;

  return (
    <section className="mx-auto w-full max-w-4xl px-4 py-8">
      <p className="mb-4 text-sm">
        <Link className="underline" to={`/demos?${dimension}=${encodeURIComponent(slug)}`}>
          ← 在作品库里按这个条件筛选
        </Link>
      </p>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold">{item.label}</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          {dimensionLabel}分类 · {item.demoCount} 件公开作品
        </p>
        {item.description ? (
          <p className="mt-3 text-sm text-gray-700 dark:text-gray-300">{item.description}</p>
        ) : null}
        {parent ? (
          <p className="mt-2 text-sm">
            上级分类：
            <Link
              className="underline"
              to={`/classifications/${dimension}/${encodeURIComponent(parent.slug)}`}
            >
              {parent.label}
            </Link>
          </p>
        ) : null}
        {children.length > 0 ? (
          <div className="mt-3 text-sm">
            <p className="text-gray-500 dark:text-gray-400">下级分类</p>
            <ul className="mt-1 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
              {children.map((child) => (
                <li key={child.slug}>
                  <Link
                    className="underline"
                    to={`/classifications/${dimension}/${encodeURIComponent(child.slug)}`}
                  >
                    {child.label}
                  </Link>
                  <span className="ml-1 text-xs text-gray-500 dark:text-gray-400">
                    （{child.demoCount}）
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {item.aliases && item.aliases.length > 0 ? (
          <p className="mt-3 text-sm text-gray-500 dark:text-gray-400">
            也叫：{item.aliases.join('、')}
          </p>
        ) : null}
      </header>

      {demos.isPending ? <Skeleton lines={5} lineHeight="h-10" /> : null}

      {demos.isError ? (
        <ErrorState
          title="这个分类下的作品加载失败"
          description={demos.error instanceof Error ? demos.error.message : undefined}
          onRetry={() => void demos.refetch()}
          retrying={demos.isFetching}
        />
      ) : null}

      {demos.data && demos.data.items.length === 0 ? (
        <EmptyState
          title="这个分类下还没有公开作品"
          description="作品投稿时打上这一项，审核通过后就会出现在这里。"
        />
      ) : null}

      {demos.data && demos.data.items.length > 0 ? (
        <>
          <ul className="list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
            {demos.data.items.map((demo) => (
              <li key={demo.slug} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3">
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
          <div className="mt-4 flex items-center justify-between">
            <span className="text-sm text-gray-500 dark:text-gray-400">
              共 {demos.data.total} 件
            </span>
            <Pagination
              page={page}
              pageCount={pageCount}
              onPageChange={(next) => {
                const params = new URLSearchParams(searchParams);
                if (next <= 1) params.delete('page');
                else params.set('page', String(next));
                setSearchParams(params);
              }}
              disabled={demos.isFetching}
            />
          </div>
        </>
      ) : null}
    </section>
  );
}

/**
 * 词条不存在时的出口。
 *
 * 与「这个分类下没有作品」分开：前者是链接失效，后者是内容还没来。
 * 两种情况给同一句话，作者会以为自己打错了分类。
 */
function NotFound() {
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-10">
      <EmptyState
        title="没有这个分类"
        description="链接可能过期，或者这个词条已经合并到别处。"
        action={
          <Link className="text-sm underline" to="/demos">
            去作品库
          </Link>
        }
      />
    </div>
  );
}
