import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listClassifications, listDemos, listModels, type Classification, type Model } from '@/api';
import { SearchPage } from './SearchPage';

vi.mock('@/api', () => ({
  listDemos: vi.fn(),
  listModels: vi.fn(),
  listClassifications: vi.fn(),
}));

function model(over: Partial<Model> & Pick<Model, 'slug' | 'name'>): Model {
  return {
    slug: over.slug,
    name: over.name,
    vendor: over.vendor ?? '',
    status: over.status ?? 'active',
    resolution: over.resolution ?? 'exact',
    mergedIntoSlug: over.mergedIntoSlug ?? '',
    source: over.source ?? 'manual',
    aliases: over.aliases ?? [],
    description: over.description ?? '',
  };
}

function classification(
  over: Partial<Classification> & Pick<Classification, 'slug' | 'label'>,
): Classification {
  return {
    dimension: over.dimension ?? 'subject',
    slug: over.slug,
    label: over.label,
    demoCount: over.demoCount ?? 0,
    aliases: over.aliases ?? [],
  };
}

const DEMO = {
  slug: 'piano-roll',
  title: '钢琴卷帘',
  classifications: [],
  coverUrl: null,
  createdAt: '2026-08-21T00:00:00Z',
  lifecycleState: 'published' as const,
  matchedIn: 'title' as const,
};

function renderAt(initialPath: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <SearchPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(listDemos).mockResolvedValue({
    status: 200,
    data: { items: [DEMO], page: 1, pageSize: 10, total: 1 },
  } as never);
  vi.mocked(listModels).mockResolvedValue({
    status: 200,
    data: { items: [model({ slug: 'deepseek-chat', name: 'DeepSeek Chat', vendor: 'DeepSeek' })] },
  } as never);
  vi.mocked(listClassifications).mockResolvedValue({
    status: 200,
    data: {
      dimensions: [],
      items: [classification({ slug: '钢琴', label: '钢琴', demoCount: 3 })],
    },
  } as never);
});

describe('SearchPage', () => {
  test('没有搜索词时不发请求，给一句怎么开始', async () => {
    renderAt('/search');

    expect(await screen.findByText('还没有搜索词')).toBeInTheDocument();
    expect(vi.mocked(listDemos)).not.toHaveBeenCalled();
    expect(vi.mocked(listModels)).not.toHaveBeenCalled();
    expect(vi.mocked(listClassifications)).not.toHaveBeenCalled();
  });

  test('三组各列各的，作品标出「简介命中」，组尾给继续看的入口', async () => {
    vi.mocked(listDemos).mockResolvedValue({
      status: 200,
      data: {
        items: [{ ...DEMO, matchedIn: 'description' }],
        page: 1,
        pageSize: 10,
        total: 37,
      },
    } as never);

    vi.mocked(listModels).mockResolvedValue({
      status: 200,
      data: { items: [model({ slug: 'piano-model', name: '钢琴识别', vendor: '社区' })] },
    } as never);

    renderAt('/search?q=钢');

    expect(await screen.findByRole('link', { name: '钢琴卷帘' })).toHaveAttribute(
      'href',
      '/demos/piano-roll',
    );
    expect(screen.getByText('简介命中')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '钢琴识别' })).toHaveAttribute(
      'href',
      '/models/piano-model',
    );
    expect(screen.getByRole('link', { name: '钢琴' })).toHaveAttribute(
      'href',
      '/classifications/subject/%E9%92%A2%E7%90%B4',
    );
    expect(screen.getByRole('link', { name: /在作品库里继续看/ })).toHaveAttribute(
      'href',
      '/demos?q=%E9%92%A2',
    );
  });

  test('切到「模型」这一档时只渲染模型组', async () => {
    renderAt('/search?q=deep&type=models');

    expect(await screen.findByRole('link', { name: 'DeepSeek Chat' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '钢琴卷帘' })).toBeNull();
    expect(screen.queryByRole('link', { name: '钢琴' })).toBeNull();
  });

  test('三组都空时给一个不会落空的出口集合', async () => {
    vi.mocked(listDemos).mockResolvedValue({
      status: 200,
      data: { items: [], page: 1, pageSize: 10, total: 0 },
    } as never);
    vi.mocked(listModels).mockResolvedValue({ status: 200, data: { items: [] } } as never);
    vi.mocked(listClassifications).mockResolvedValue({
      status: 200,
      data: { dimensions: [], items: [] },
    } as never);

    renderAt('/search?q=不存在的词');

    expect(await screen.findByText('没有找到匹配的内容')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '作品库' })).toHaveAttribute('href', '/demos');
    expect(screen.getByRole('link', { name: '排行榜' })).toHaveAttribute('href', '/rankings');
    expect(screen.getByRole('link', { name: '模型目录' })).toHaveAttribute('href', '/models');
  });

  test('一组失败只影响那一组，别的照常显示', async () => {
    vi.mocked(listModels).mockRejectedValue(new Error('boom'));

    renderAt('/search?q=钢');

    await waitFor(() => expect(screen.getByText('模型这一组没加载出来。')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: '钢琴卷帘' })).toBeInTheDocument();
    expect(screen.queryByText('没有找到匹配的内容')).toBeNull();
  });
});
