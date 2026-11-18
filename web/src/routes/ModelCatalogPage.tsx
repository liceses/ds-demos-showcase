import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';

import { Button, EmptyState, ErrorState, Input, Select, Skeleton } from '@/components/ui';
import { listModels, type Model } from '@/api';

/**
 * 模型目录。
 *
 * # 为什么筛选在**前端**做
 *
 * 契约明确本期没有分页：模型目录是「受控的少量行」，真到几百行再加。所以一次取全量、
 * 本地过滤，是这张表当前形态下最短的路——多一个服务端筛选参数，就等于在契约里
 * 承诺一个还没有必要的分页语义。
 *
 * # 为什么搜索词同时匹配别名
 *
 * 作者投稿时填的是「手上用的那个写法」，同一个模型常常有多个名字（`model_aliases`）。
 * 只搜 name 会让「魔方模拟器」搜不到「魔方」。别名在这里是**解析入口**，
 * 与投稿时的模型解析同一套口径。
 *
 * # 为什么状态用「候选 / 未核实 / 已退役」而不是三个字
 *
 * 状态是给人看的判断依据：`candidate` 是作者手建、还没人确认；`unverified` 是认领了
 * 上游条目但来源可疑；`deprecated` 已退役、可能并到了别的模型。只写英文枚举，
 * 读者得去翻代码才知道「这个能不能用」。枚举本身以契约为准，页面只负责翻译。
 */

type StatusFilter = Model['status'] | '';

const STATUS_LABEL: Record<Model['status'], string> = {
  active: '可用',
  candidate: '候选（等人确认）',
  unverified: '未核实',
  deprecated: '已退役',
};

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'active', label: '可用' },
  { value: 'candidate', label: '候选' },
  { value: 'unverified', label: '未核实' },
  { value: 'deprecated', label: '已退役' },
] as const;

async function fetchModels(): Promise<Model[]> {
  const response = await listModels();
  if (response.status !== 200) {
    throw new Error(`模型目录加载失败（HTTP ${response.status}）`);
  }
  return response.data.items;
}

/** 非法值一律回落「全部」：URL 是用户能改的，不能假设它干净。 */
function readStatus(raw: string | null): StatusFilter {
  return STATUS_OPTIONS.some((option) => option.value !== '' && option.value === raw)
    ? (raw as Model['status'])
    : '';
}

function matches(model: Model, q: string, vendor: string, status: StatusFilter): boolean {
  if (status !== '' && model.status !== status) return false;
  if (vendor !== '' && model.vendor !== vendor) return false;
  if (q === '') return true;
  const needle = q.toLowerCase();
  // slug 也参与匹配：站内链接里出现的是 slug，用户常常直接把它贴进搜索框。
  return [model.slug, model.name, model.vendor, ...model.aliases].some((value) =>
    value.toLowerCase().includes(needle),
  );
}

export function ModelCatalogPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const q = (searchParams.get('q') ?? '').trim();
  const vendor = (searchParams.get('vendor') ?? '').trim();
  const status = readStatus(searchParams.get('status'));
  const [draft, setDraft] = useState(q);

  // URL 变了（后退、点链接、清空筛选）就把输入框同步过来，否则它会停在旧词上。
  useEffect(() => {
    setDraft(q);
  }, [q]);

  const { data, isPending, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['models', 'catalog'],
    queryFn: fetchModels,
    // 目录是低频变更的受控数据：同一分钟内反复进出不必重取。
    staleTime: 5 * 60 * 1000,
  });

  const vendors = useMemo(() => {
    const seen = new Map<string, number>();
    for (const model of data ?? []) {
      if (model.vendor === '') continue;
      seen.set(model.vendor, (seen.get(model.vendor) ?? 0) + 1);
    }
    return [...seen.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'));
  }, [data]);

  const visible = useMemo(
    () => (data ?? []).filter((model) => matches(model, q, vendor, status)),
    [data, q, vendor, status],
  );

  const filtering = q !== '' || vendor !== '' || status !== '';

  function patch(next: Record<string, string | null>) {
    const params = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(next)) {
      if (value === null || value === '') params.delete(key);
      else params.set(key, value);
    }
    setSearchParams(params);
  }

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    const next = draft.trim();
    patch({ q: next === '' ? null : next });
  }

  function clearFilters() {
    setDraft('');
    patch({ q: null, vendor: null, status: null });
  }

  return (
    <section className="mx-auto w-full max-w-4xl px-4 py-8">
      <p className="mb-4">
        <Link className="text-sm underline" to="/demos">
          ← 返回作品库
        </Link>
      </p>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold">模型目录</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          按投稿时作者声明的模型汇总。状态是平台这边的判断，作者声明本身不代表核验。
        </p>
      </header>

      <form className="flex max-w-xl items-end gap-2" onSubmit={submitSearch} role="search">
        <label className="flex flex-1 flex-col gap-1 text-sm">
          关键词
          <Input
            type="search"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="名称、别名或厂商"
            maxLength={64}
            aria-label="搜索模型"
          />
        </label>
        <Button type="submit">搜索</Button>
        {q !== '' ? (
          <Button type="button" onClick={() => patch({ q: null })}>
            清除
          </Button>
        ) : null}
      </form>

      <div className="mt-4 flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1 text-sm" htmlFor="models-vendor">
          厂商
          <Select
            id="models-vendor"
            value={vendor}
            options={[
              { value: '', label: '全部厂商' },
              ...vendors.map(([name, count]) => ({ value: name, label: `${name}（${count}）` })),
            ]}
            onChange={(next) => patch({ vendor: next === '' ? null : next })}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor="models-status">
          状态
          <Select
            id="models-status"
            value={status}
            options={[...STATUS_OPTIONS]}
            onChange={(next) => patch({ status: next === '' ? null : next })}
          />
        </label>
        {filtering ? (
          <Button type="button" onClick={clearFilters}>
            清除筛选
          </Button>
        ) : null}
      </div>

      {isPending ? <Skeleton lines={5} lineHeight="h-10" /> : null}

      {isError ? (
        <ErrorState
          title="模型目录加载失败"
          description={error instanceof Error ? error.message : undefined}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      ) : null}

      {data && data.length === 0 ? (
        <EmptyState
          title="目录还是空的"
          description="作者在投稿时声明使用模型，声明过的模型会出现在这里。"
        />
      ) : null}

      {data && data.length > 0 && visible.length === 0 ? (
        <EmptyState
          title="没有匹配的模型"
          description="换个关键词，或者把厂商与状态筛选清掉看全部。"
          action={
            <Button type="button" onClick={clearFilters}>
              清除筛选
            </Button>
          }
        />
      ) : null}

      {data && visible.length > 0 ? (
        <>
          <p className="mt-6 text-sm text-gray-500 dark:text-gray-400" role="status">
            共 {visible.length} 个模型
            {filtering ? `（目录里共 ${data.length} 个）` : ''}
          </p>
          <ul className="mt-3 list-none divide-y divide-gray-200 p-0 dark:divide-gray-800">
            {visible.map((model) => (
              <li key={model.slug} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3">
                <Link
                  to={`/models/${encodeURIComponent(model.slug)}`}
                  className="text-base font-medium text-gray-900 underline-offset-2 hover:underline dark:text-gray-100"
                >
                  {model.name}
                </Link>
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {model.vendor || '厂商未知'} · {STATUS_LABEL[model.status]}
                </span>
                {model.aliases.length > 0 ? (
                  <span className="w-full text-xs text-gray-400 dark:text-gray-500">
                    别名：{model.aliases.join('、')}
                  </span>
                ) : null}
                {model.status === 'deprecated' && model.mergedIntoSlug !== '' ? (
                  <span className="w-full text-sm text-amber-700 dark:text-amber-400">
                    本页只保留历史，已合并到{' '}
                    <Link
                      className="underline"
                      to={`/models/${encodeURIComponent(model.mergedIntoSlug)}`}
                    >
                      {model.mergedIntoSlug}
                    </Link>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
