import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';

import { Button, EmptyState, Input, Skeleton } from '@/components/ui';
import {
  listClassifications,
  listDemos,
  listModels,
  type Classification,
  type ClassificationCatalog,
  type DemoList,
  type Model,
} from '@/api';

/**
 * 全站搜索（信息架构 §8.1 的 v1 口径）。
 *
 * # 为什么没有 `/search` 端点
 *
 * v1 是**前端聚合**：作品走 `/demos?q=`（服务端已经有子串匹配与 `matchedIn`），
 * 模型与分类是「受控的少量行」，全量拉下来本地过滤。契约里加一个统一搜索端点，
 * 会先把「跨类型怎么排序」这个还没有依据的问题冻结进接口——IA 把这件事留到 v2。
 *
 * # 为什么三组各发各的请求
 *
 * 失败必须只影响那一组（IA §8.3）：一个模型目录读不到，不该让作品结果也消失。
 * 所以三组各自有查询、各自的错误提示与重试，而不是先 Promise.all 再一起渲染。
 *
 * # 为什么空关键词不发请求
 *
 * `?q=` 为空时搜索没有意义；发出去只会让缓存里多一个空结果，也让「刚进页面就出现
 * 没有找到」这种误读出现。
 */

const TYPE_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'demos', label: '作品' },
  { value: 'models', label: '模型' },
  { value: 'classifications', label: '分类' },
] as const;

type SearchType = (typeof TYPE_OPTIONS)[number]['value'];

const GROUP_LIMIT = 10;

function readType(raw: string | null): SearchType {
  return TYPE_OPTIONS.some((option) => option.value === raw) ? (raw as SearchType) : 'all';
}

async function searchDemos(q: string): Promise<DemoList> {
  const response = await listDemos({ q, page: 1, pageSize: GROUP_LIMIT });
  if (response.status !== 200) throw new Error(`作品搜索失败（HTTP ${response.status}）`);
  return response.data;
}

async function fetchModels(): Promise<Model[]> {
  const response = await listModels();
  if (response.status !== 200) throw new Error(`模型目录加载失败（HTTP ${response.status}）`);
  return response.data.items;
}

async function fetchCatalog(): Promise<ClassificationCatalog> {
  const response = await listClassifications();
  if (response.status !== 200) throw new Error(`分类目录加载失败（HTTP ${response.status}）`);
  return response.data;
}

function matchText(value: string, needle: string): boolean {
  return value.toLowerCase().includes(needle);
}

export function SearchPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const q = (searchParams.get('q') ?? '').trim();
  const type = readType(searchParams.get('type'));
  const enabled = q !== '';
  const needle = q.toLowerCase();
  const [draft, setDraft] = useState(q);

  const demos = useQuery({
    queryKey: ['search', 'demos', q],
    queryFn: () => searchDemos(q),
    enabled,
    staleTime: 60 * 1000,
  });

  // 模型与分类的缓存与搜索词无关：目录是受控的少量行，一次取回反复过滤。
  const models = useQuery({
    queryKey: ['search', 'models'],
    queryFn: fetchModels,
    // 没有搜索词时也拦一下：目录是「全量拉一次」，不该在空页面白拉三份。
    enabled,
    staleTime: 5 * 60 * 1000,
  });

  const catalog = useQuery({
    queryKey: ['search', 'classifications'],
    queryFn: fetchCatalog,
    enabled,
    staleTime: 5 * 60 * 1000,
  });

  const modelHits = useMemo(() => {
    if (!enabled) return [];
    return (models.data ?? []).filter((model) =>
      [model.slug, model.name, model.vendor, ...model.aliases].some((value) =>
        matchText(value, needle),
      ),
    );
  }, [enabled, models.data, needle]);

  const classHits = useMemo(() => {
    if (!enabled) return [];
    return (catalog.data?.items ?? []).filter((item) =>
      [item.slug, item.label, ...(item.aliases ?? [])].some((value) => matchText(value, needle)),
    );
  }, [catalog.data, enabled, needle]);

  const demoItems = demos.data?.items ?? [];

  const shown = {
    demos: type === 'all' || type === 'demos' ? demoItems.length : 0,
    models: type === 'all' || type === 'models' ? modelHits.length : 0,
    classifications: type === 'all' || type === 'classifications' ? classHits.length : 0,
  };
  const shownTotal = shown.demos + shown.models + shown.classifications;

  const pending =
    enabled && (demos.isPending || (type !== 'demos' && (models.isPending || catalog.isPending)));
  const anyError =
    demos.isError ||
    ((type === 'all' || type === 'models') && models.isError) ||
    ((type === 'all' || type === 'classifications') && catalog.isError);

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    const next = draft.trim();
    if (next === '') return;
    const params = new URLSearchParams(searchParams);
    params.set('q', next);
    setSearchParams(params);
  }

  function switchType(next: SearchType) {
    const params = new URLSearchParams(searchParams);
    if (next === 'all') params.delete('type');
    else params.set('type', next);
    setSearchParams(params);
  }

  return (
    <section className="mx-auto w-full max-w-4xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">{q === '' ? '搜索' : `搜索「${q}」`}</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          作品按标题与简介匹配；模型按名称、别名与厂商；分类按名称与别名。
        </p>
        <form className="mt-4 flex max-w-xl items-end gap-2" onSubmit={submitSearch} role="search">
          <label className="flex flex-1 flex-col gap-1 text-sm">
            关键词
            <Input
              type="search"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="作品、模型或分类"
              maxLength={100}
              aria-label="搜索关键词"
            />
          </label>
          <Button type="submit">搜索</Button>
        </form>
      </header>

      {q === '' ? (
        <EmptyState
          title="还没有搜索词"
          description="在页面顶部的搜索框里输入关键词；作品、模型与分类会分组列出来。"
        />
      ) : null}

      {q !== '' ? (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {TYPE_OPTIONS.map((option) => (
            <Button
              key={option.value}
              type="button"
              primary={type === option.value}
              aria-pressed={type === option.value}
              onClick={() => switchType(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : null}

      {pending ? <Skeleton lines={4} /> : null}

      {(type === 'all' || type === 'demos') && enabled && demos.isError ? (
        <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">
          作品这一组没加载出来。
          <Button type="button" inline onClick={() => void demos.refetch()}>
            重试
          </Button>
        </p>
      ) : null}

      {(type === 'all' || type === 'models') && enabled && models.isError ? (
        <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">
          模型这一组没加载出来。
          <Button type="button" inline onClick={() => void models.refetch()}>
            重试
          </Button>
        </p>
      ) : null}

      {(type === 'all' || type === 'classifications') && enabled && catalog.isError ? (
        <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">
          分类这一组没加载出来。
          <Button type="button" inline onClick={() => void catalog.refetch()}>
            重试
          </Button>
        </p>
      ) : null}

      {enabled && type === 'all' && !pending && !anyError && shownTotal === 0 ? (
        <EmptyState
          title="没有找到匹配的内容"
          description="换个词试试，或者从下面三个不会落空的地方进去。"
          action={
            <span className="flex flex-wrap gap-3">
              <Link className="text-sm underline" to="/demos">
                作品库
              </Link>
              <Link className="text-sm underline" to="/rankings">
                排行榜
              </Link>
              <Link className="text-sm underline" to="/models">
                模型目录
              </Link>
            </span>
          }
        />
      ) : null}

      {(type === 'all' || type === 'demos') && demoItems.length > 0 ? (
        <section className="mt-6">
          <h2 className="text-lg font-semibold">作品（{demoItems.length}）</h2>
          <ul className="mt-2 list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
            {demoItems.map((demo) => (
              <li key={demo.slug} className="flex flex-wrap items-baseline gap-x-2 py-2">
                <Link
                  className="font-medium underline-offset-2 hover:underline"
                  to={`/demos/${encodeURIComponent(demo.slug)}`}
                >
                  {demo.title ?? '（无标题）'}
                </Link>
                {demo.matchedIn === 'description' ? (
                  <span className="text-xs text-amber-700 dark:text-amber-500">简介命中</span>
                ) : null}
              </li>
            ))}
          </ul>
          {demos.data && demos.data.total > demoItems.length ? (
            <p className="mt-2 text-sm">
              <Link className="underline" to={`/demos?q=${encodeURIComponent(q)}`}>
                在作品库里继续看（共 {demos.data.total} 件）→
              </Link>
            </p>
          ) : null}
        </section>
      ) : null}

      {(type === 'all' || type === 'models') && modelHits.length > 0 ? (
        <section className="mt-6">
          <h2 className="text-lg font-semibold">模型（{modelHits.length}）</h2>
          <ul className="mt-2 list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
            {modelHits.slice(0, GROUP_LIMIT).map((model) => (
              <li key={model.slug} className="flex flex-wrap items-baseline gap-x-2 py-2">
                <Link
                  className="font-medium underline-offset-2 hover:underline"
                  to={`/models/${encodeURIComponent(model.slug)}`}
                >
                  {model.name}
                </Link>
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {model.vendor || '厂商未知'}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm">
            <Link className="underline" to={`/models?q=${encodeURIComponent(q)}`}>
              去模型目录继续看 →
            </Link>
          </p>
        </section>
      ) : null}

      {(type === 'all' || type === 'classifications') && classHits.length > 0 ? (
        <section className="mt-6">
          <h2 className="text-lg font-semibold">分类（{classHits.length}）</h2>
          <ul className="mt-2 list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
            {classHits.slice(0, GROUP_LIMIT).map((item) => (
              <li
                key={`${item.dimension}:${item.slug}`}
                className="flex flex-wrap items-baseline gap-x-2 py-2"
              >
                <Link
                  className="font-medium underline-offset-2 hover:underline"
                  to={`/classifications/${item.dimension}/${encodeURIComponent(item.slug)}`}
                >
                  {item.label}
                </Link>
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {dimensionLabel(item)} · {item.demoCount} 件作品
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {enabled && type !== 'all' && !pending && !anyError ? (
        <TypeEmpty
          label={TYPE_OPTIONS.find((option) => option.value === type)?.label ?? ''}
          total={
            type === 'demos'
              ? demoItems.length
              : type === 'models'
                ? modelHits.length
                : classHits.length
          }
        />
      ) : null}
    </section>
  );
}

function dimensionLabel(item: Classification): string {
  const labels: Record<Classification['dimension'], string> = {
    genre: '形态',
    technique: '技术',
    subject: '题材',
  };
  return labels[item.dimension] ?? item.dimension;
}

/**
 * 某一类筛选下没有结果时的出口。
 *
 * 与「全部为空」分开写：用户已经点过「作品」这一档，这时候再给一句
 * 「没有找到匹配的内容」会让他以为搜索坏了——其实只是这一类没有。
 */
function TypeEmpty({ label, total }: { label: string; total: number }) {
  if (total > 0) return null;
  return (
    <div className="mt-6">
      <EmptyState
        title={`这一类里没有匹配的${label}`}
        description="换个关键词，或者切回「全部」看看别组有没有。"
        action={
          <Link className="text-sm underline" to="/demos">
            去作品库看看
          </Link>
        }
      />
    </div>
  );
}
