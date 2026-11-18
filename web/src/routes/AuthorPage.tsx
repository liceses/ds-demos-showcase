import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';

import { EmptyState, ErrorState, Pagination, Skeleton } from '@/components/ui';
import { getUserProfile, listDemos, type DemoList, type PublicProfile } from '@/api';

/**
 * 作者公开页（信息架构 §4.1 的 `/u/:username`）。
 *
 * # 为什么抬头与作品是两条请求
 *
 * 抬头 404 时作品列表没有意义（没有作者就谈不上「他的作品」），所以作品查询
 * 等到抬头拿到之后才发。反过来，作品多了要翻页，而抬头与页码无关——合成一条请求
 * 会让「翻到第 3 页」把「这个人是谁」也重新取一遍。
 *
 * # 为什么作者注销后这一页是 404 而不是「已注销」的墓碑
 *
 * 墓碑是给**内容**的（作品下架、被移除）。人注销之后，站内已经没有可声明的资料；
 * 留一个空壳页面只会让读者对着一片空白猜发生了什么。作品本身仍按各自的状态处理。
 *
 * # 头像为什么给占位而不是猜一张图
 *
 * 契约里 `avatarUrl` 可空。没有头像时用一个中性圆点 + 首字，是「这个人没传头像」，
 * 而不是「图片裂了」。
 */

const PAGE_SIZE = 12;

class NotFoundError extends Error {}

function readPage(raw: string | null): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

async function fetchProfile(username: string): Promise<PublicProfile> {
  let response;
  try {
    response = await getUserProfile(username);
  } catch {
    // 客户端解析失败也走这里：网关/旧服务可能回一段纯文本 404，
    // 把 "Unexpected non-whitespace character after JSON" 甩给读者等于没说。
    throw new Error('无法读取作者资料，请刷新后重试');
  }
  if (response.status === 200) return response.data;
  if (response.status === 404) throw new NotFoundError();
  throw new Error(`作者资料加载失败（HTTP ${response.status}）`);
}

async function fetchDemos(username: string, page: number): Promise<DemoList> {
  let response;
  try {
    response = await listDemos({ author: username, page, pageSize: PAGE_SIZE });
  } catch {
    throw new Error('无法读取作品列表，请刷新后重试');
  }
  if (response.status !== 200) {
    throw new Error(`作者的作品加载失败（HTTP ${response.status}）`);
  }
  return response.data;
}

export function AuthorPage() {
  const { username = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const page = readPage(searchParams.get('page'));

  const profile = useQuery({
    queryKey: ['author', username],
    queryFn: () => fetchProfile(username),
    enabled: username !== '',
    retry: false,
  });

  const demos = useQuery({
    queryKey: ['author-demos', username, page],
    queryFn: () => fetchDemos(username, page),
    enabled: profile.data !== undefined,
  });

  if (profile.isPending) {
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-10">
        <Skeleton lines={6} />
      </div>
    );
  }

  if (profile.isError) {
    if (profile.error instanceof NotFoundError) {
      return (
        <div className="mx-auto w-full max-w-4xl px-4 py-10">
          <EmptyState
            title="没有这位作者"
            description="链接可能过期了，或者这个账号已经注销。"
            action={
              <Link className="text-sm underline" to="/demos">
                去作品库
              </Link>
            }
          />
        </div>
      );
    }
    return (
      <div className="mx-auto w-full max-w-4xl px-4 py-10">
        <ErrorState
          title="作者资料加载失败"
          description={profile.error instanceof Error ? profile.error.message : undefined}
          onRetry={() => void profile.refetch()}
          retrying={profile.isFetching}
        />
      </div>
    );
  }

  const author = profile.data;
  const pageCount = demos.data ? Math.max(1, Math.ceil(demos.data.total / demos.data.pageSize)) : 1;

  return (
    <section className="mx-auto w-full max-w-4xl px-4 py-8">
      <header className="flex flex-wrap items-start gap-4">
        {author.avatarUrl ? (
          <img
            src={author.avatarUrl}
            alt=""
            className="h-16 w-16 flex-none rounded-full object-cover"
          />
        ) : (
          <div
            aria-hidden
            className="flex h-16 w-16 flex-none items-center justify-center rounded-full bg-gray-100 text-xl text-gray-500 dark:bg-gray-800 dark:text-gray-300"
          >
            {(author.displayName || author.username).slice(0, 1)}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold">{author.displayName || author.username}</h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            @{author.username} · 加入于 {new Date(author.joinedAt).toLocaleDateString('zh-CN')}
          </p>
          {author.bio ? (
            <p className="mt-2 whitespace-pre-line text-sm text-gray-700 dark:text-gray-300">
              {author.bio}
            </p>
          ) : null}
        </div>
      </header>

      <section className="mt-8" aria-labelledby="author-demos">
        <h2 id="author-demos" className="text-lg font-semibold">
          公开作品
        </h2>

        {demos.isPending ? <Skeleton lines={4} lineHeight="h-10" /> : null}

        {demos.isError ? (
          <ErrorState
            title="作者的作品加载失败"
            description={demos.error instanceof Error ? demos.error.message : undefined}
            onRetry={() => void demos.refetch()}
            retrying={demos.isFetching}
          />
        ) : null}

        {demos.data && demos.data.items.length === 0 ? (
          <EmptyState title="还没有公开作品" description="作者发布并通过审核的作品会出现在这里。" />
        ) : null}

        {demos.data && demos.data.items.length > 0 ? (
          <>
            <ul className="mt-3 list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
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
    </section>
  );
}
