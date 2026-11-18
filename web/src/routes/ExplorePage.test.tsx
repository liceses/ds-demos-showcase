import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  listClassifications,
  listDemos,
  type Classification,
  type ClassificationCatalog,
} from '@/api';
import { ExplorePage } from './ExplorePage';

vi.mock('@/api', () => ({ listClassifications: vi.fn(), listDemos: vi.fn() }));

function classification(
  over: Partial<Classification> & Pick<Classification, 'dimension' | 'slug' | 'label'>,
): Classification {
  return {
    dimension: over.dimension,
    slug: over.slug,
    label: over.label,
    demoCount: over.demoCount ?? 0,
    parentSlug: over.parentSlug,
  };
}

function catalog(): ClassificationCatalog {
  return {
    dimensions: [
      { dimension: 'genre', label: '形态', mode: 'fixed' },
      { dimension: 'technique', label: '技术', mode: 'fixed' },
      { dimension: 'subject', label: '题材', mode: 'open' },
    ],
    items: [
      classification({ dimension: 'genre', slug: 'game', label: '游戏', demoCount: 2 }),
      classification({
        dimension: 'genre',
        slug: 'fps',
        label: 'FPS',
        demoCount: 0,
        parentSlug: 'game',
      }),
      classification({ dimension: 'subject', slug: '钢琴', label: '钢琴', demoCount: 1 }),
    ],
  };
}

function demo(slug: string, title: string) {
  return {
    slug,
    title,
    classifications: [],
    coverUrl: null,
    createdAt: '2026-08-21T00:00:00Z',
    lifecycleState: 'published' as const,
    matchedIn: 'title' as const,
  };
}

function page(items: ReturnType<typeof demo>[]) {
  return { items, page: 1, pageSize: 6, total: items.length };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ExplorePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(listClassifications).mockResolvedValue({ status: 200, data: catalog() } as never);
  vi.mocked(listDemos).mockImplementation(((params?: { sort?: string }) =>
    Promise.resolve({
      status: 200,
      data:
        params?.sort === 'hot'
          ? page([demo('hot-one', '热门作品')])
          : page([demo('new-one', '新作品')]),
    })) as never);
});

describe('ExplorePage', () => {
  test('分类只列有作品的项，点进去落到分类页', async () => {
    renderPage();

    expect(await screen.findByRole('link', { name: '游戏' })).toHaveAttribute(
      'href',
      '/classifications/genre/game',
    );
    expect(screen.getByRole('link', { name: '钢琴' })).toHaveAttribute(
      'href',
      '/classifications/subject/%E9%92%A2%E7%90%B4',
    );
    // demoCount = 0 的项不出现：点进去是一间空屋子。
    expect(screen.queryByRole('link', { name: 'FPS' })).toBeNull();
    // technique 维度没有一条有作品，整组不渲染。
    expect(screen.queryByRole('heading', { name: '技术' })).toBeNull();
  });

  test('两张短列表各用自己的排序，热度那组给完整榜单的出口', async () => {
    renderPage();

    expect(await screen.findByRole('link', { name: '新作品' })).toHaveAttribute(
      'href',
      '/demos/new-one',
    );
    expect(screen.getByRole('link', { name: '热门作品' })).toHaveAttribute(
      'href',
      '/demos/hot-one',
    );
    expect(screen.getByRole('link', { name: '看完整榜单 →' })).toHaveAttribute('href', '/rankings');
    expect(vi.mocked(listDemos)).toHaveBeenCalledWith(expect.objectContaining({ sort: 'latest' }));
    expect(vi.mocked(listDemos)).toHaveBeenCalledWith(expect.objectContaining({ sort: 'hot' }));
  });

  test('分类一条都没被用时不白屏，给出去作品库的路', async () => {
    vi.mocked(listClassifications).mockResolvedValue({
      status: 200,
      data: { dimensions: catalog().dimensions, items: [] },
    } as never);

    renderPage();

    expect(await screen.findByText(/还没有作品打过分类/)).toBeInTheDocument();
  });

  test('一段失败不影响另一段', async () => {
    vi.mocked(listDemos).mockImplementation(((params?: { sort?: string }) => {
      if (params?.sort === 'latest') {
        return Promise.resolve({ status: 503, data: undefined });
      }
      return Promise.resolve({ status: 200, data: page([demo('hot-one', '热门作品')]) });
    }) as never);

    renderPage();

    expect(await screen.findByText('这一段没加载出来')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '热门作品' })).toBeInTheDocument();
  });
});
