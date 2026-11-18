import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';

import { Skeleton } from '@/components/ui';
import { listAnnouncements, listClassifications, listDemos, listModels } from '@/api';

/**
 * 关于本站（信息架构 §4.1 的 `/about`）。
 *
 * # 为什么统计是「现算的」而不是一个统计端点
 *
 * 作品数就在 `GET /demos` 的 `total` 里，模型数与分类数是两张受控的小表。
 * 为三个数字加一个端点，等于让「站点概况」有第二份事实源——列表口径一变，
 * 这里就会开始说谎。聚合在前端做，数字永远跟着列表走。
 *
 * # 为什么不写「已有 N 位作者」
 *
 * 账号列表还没有公开端点，编不出来。缺一项就少写一项，不拿「若干」糊过去。
 *
 * # 这一页也不该变成营销页
 *
 * 写清楚三件事就够了：这里有什么、规则是什么、数据从哪来。
 */

async function countDemos(): Promise<number> {
  const response = await listDemos({ page: 1, pageSize: 1 });
  if (response.status !== 200) throw new Error(`作品数读取失败（HTTP ${response.status}）`);
  return response.data.total;
}

async function countModels(): Promise<number> {
  const response = await listModels();
  if (response.status !== 200) throw new Error(`模型数读取失败（HTTP ${response.status}）`);
  return response.data.items.length;
}

async function fetchAnnouncements() {
  const response = await listAnnouncements();
  if (response.status !== 200) throw new Error(`公告读取失败（HTTP ${response.status}）`);
  return response.data.items.slice(0, 3);
}

async function countClassifications(): Promise<number> {
  const response = await listClassifications();
  if (response.status !== 200) throw new Error(`分类数读取失败（HTTP ${response.status}）`);
  return response.data.items.length;
}

export function AboutPage() {
  const demos = useQuery({
    queryKey: ['about', 'demos'],
    queryFn: countDemos,
    staleTime: 60 * 1000,
  });
  const models = useQuery({
    queryKey: ['about', 'models'],
    queryFn: countModels,
    staleTime: 5 * 60 * 1000,
  });
  const classifications = useQuery({
    queryKey: ['about', 'classifications'],
    queryFn: countClassifications,
    staleTime: 5 * 60 * 1000,
  });
  const announcements = useQuery({
    queryKey: ['about', 'announcements'],
    queryFn: fetchAnnouncements,
    staleTime: 60 * 1000,
  });

  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">关于本站</h1>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
          DeepDemos 展示托管可运行的作品：网页作品或压缩包，审核通过后公开。
          可以按形态、技术、题材与模型筛选作品库，看排行榜；登录后能投稿和评分。
        </p>
      </header>

      <section className="mt-8" aria-labelledby="about-stats">
        <h2 id="about-stats" className="text-lg font-semibold">
          站点概况
        </h2>
        {demos.isPending && models.isPending && classifications.isPending ? (
          <Skeleton lines={2} />
        ) : null}
        <dl className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Stat label="公开作品" value={demos.data} suffix="件" failed={demos.isError} />
          <Stat label="模型目录" value={models.data} suffix="个" failed={models.isError} />
          <Stat
            label="分类词条"
            value={classifications.data}
            suffix="条"
            failed={classifications.isError}
          />
        </dl>
        <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
          数字跟着列表实时走，没有单独的统计接口；作者数与访问量暂无公开端点，所以不列。
        </p>
      </section>

      {announcements.data && announcements.data.length > 0 ? (
        <section className="mt-8" aria-labelledby="about-announcements">
          <h2 id="about-announcements" className="text-lg font-semibold">
            站点公告
          </h2>
          <ul className="mt-3 list-none space-y-3 p-0">
            {announcements.data.map((item) => (
              <li key={item.id}>
                <p className="text-sm font-medium">{item.title}</p>
                {item.publishedAt ? (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {new Date(item.publishedAt).toLocaleDateString('zh-CN')}
                  </p>
                ) : null}
                {item.body ? (
                  <p className="mt-1 text-sm whitespace-pre-line text-gray-700 dark:text-gray-300">
                    {item.body}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {announcements.isError ? (
        <p className="mt-8 text-xs text-gray-500 dark:text-gray-400">
          公告暂时读不到，其余内容不受影响。
        </p>
      ) : null}

      <section className="mt-8" aria-labelledby="about-rules">
        <h2 id="about-rules" className="text-lg font-semibold">
          规则
        </h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-gray-700 dark:text-gray-300">
          <li>投稿先进入待审核队列；通过并不等于发布，发布之后才会出现在作品库里。</li>
          <li>评分一人一票，可以改，也可以撤销；平均分与榜单只统计已经有人评分的作品。</li>
          <li>作品可以下架、重新上架、删除；删除后对外立刻不可见，恢复期内可以恢复。</li>
          <li>模型声明是作者自述，平台没有逐条核验；模型页上的状态才是平台这边的判断。</li>
          <li>改稿产生新版本并进入复审，复审期间线上仍然是上一个通过审核的版本。</li>
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="about-stack">
        <h2 id="about-stack" className="text-lg font-semibold">
          数据从哪来
        </h2>
        <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">
          页面与接口同域：Nginx 托管静态文件并把 <code>/api/</code>、<code>/preview/</code>、
          <code>/download/</code> 反代给 Go 服务，数据在 PostgreSQL 里。接口契约写在仓库的
          <code>api/openapi.yaml</code>，前后端都从它生成。
        </p>
        <p className="mt-3 text-sm">
          <Link className="underline" to="/demos">
            去作品库
          </Link>
          <span className="mx-2 text-gray-400">·</span>
          <Link className="underline" to="/rankings">
            看排行榜
          </Link>
          <span className="mx-2 text-gray-400">·</span>
          <Link className="underline" to="/models">
            模型目录
          </Link>
          <span className="mx-2 text-gray-400">·</span>
          <Link className="underline" to="/benchmarks">
            第三方基准
          </Link>
        </p>
      </section>
    </section>
  );
}

/**
 * 一个数字。读不到时显示「—」而不是 0——0 是一个结论，读失败不是。
 */
function Stat({
  label,
  value,
  suffix,
  failed,
}: {
  label: string;
  value: number | undefined;
  suffix: string;
  failed: boolean;
}) {
  return (
    <div>
      <dt className="text-xs text-gray-500 dark:text-gray-400">{label}</dt>
      <dd className="mt-1 text-xl font-semibold">
        {failed || value === undefined ? '—' : `${value} ${suffix}`}
      </dd>
    </div>
  );
}
