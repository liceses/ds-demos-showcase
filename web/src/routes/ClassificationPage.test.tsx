import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  listClassifications,
  listDemos,
  type Classification,
  type ClassificationCatalog,
} from '@/api';
import { ClassificationPage } from './ClassificationPage';

vi.mock('@/api', () => ({ listClassifications: vi.fn(), listDemos: vi.fn() }));

function classification(
  over: Partial<Classification> & Pick<Classification, 'dimension' | 'slug' | 'label'>,
): Classification {
  return {
    dimension: over.dimension,
    slug: over.slug,
    label: over.label,
    demoCount: over.demoCount ?? 0,
    description: over.description,
    parentSlug: over.parentSlug,
    aliases: over.aliases,
  };
}

function catalog(): ClassificationCatalog {
  return {
    dimensions: [
      { dimension: 'genre', label: '形态', mode: 'fixed', description: '' },
      { dimension: 'technique', label: '技术', mode: 'fixed', description: '' },
      { dimension: 'subject', label: '题材', mode: 'open', description: '' },
    ],
    items: [
      classification({
        dimension: 'genre',
        slug: 'game',
        label: '游戏',
        demoCount: 2,
        description: '可以玩的都算。',
      }),
      classification({
        dimension: 'genre',
        slug: 'fps',
        label: 'FPS',
        demoCount: 1,
        parentSlug: 'game',
      }),
      classification({
        dimension: 'subject',
        slug: '钢琴',
        label: '钢琴',
        demoCount: 1,
        aliases: ['钢琴卷帘'],
      }),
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

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/classifications/:dimension/:slug" element={<ClassificationPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(listClassifications).mockResolvedValue({ status: 200, data: catalog() } as never);
  vi.mocked(listDemos).mockResolvedValue({
    status: 200,
    data: { items: [demo('piano-roll', '钢琴卷帘')], page: 1, pageSize: 12, total: 1 },
  } as never);
});

describe('ClassificationPage', () => {
  test('列出这一项的作品，带上说明与下级分类', async () => {
    renderAt('/classifications/genre/game');

    expect(await screen.findByRole('heading', { name: '游戏' })).toBeInTheDocument();
    expect(screen.getByText(/形态分类 · 2 件公开作品/)).toBeInTheDocument();
    expect(screen.getByText('可以玩的都算。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'FPS' })).toHaveAttribute(
      'href',
      '/classifications/genre/fps',
    );
    expect(await screen.findByRole('link', { name: '钢琴卷帘' })).toHaveAttribute(
      'href',
      '/demos/piano-roll',
    );
    // 维度决定参数名：genre 页只能发 genre，不能把 slug 塞进 subject。
    expect(vi.mocked(listDemos)).toHaveBeenCalledWith(
      expect.objectContaining({ genre: ['game'], page: 1 }),
    );
  });

  test('题材页把别名与原词都交代清楚，请求走 subject', async () => {
    renderAt('/classifications/subject/' + encodeURIComponent('钢琴'));

    expect(await screen.findByRole('heading', { name: '钢琴' })).toBeInTheDocument();
    expect(screen.getByText('也叫：钢琴卷帘')).toBeInTheDocument();
    expect(vi.mocked(listDemos)).toHaveBeenCalledWith(
      expect.objectContaining({ subject: ['钢琴'] }),
    );
  });

  test('未知维度与未知词条都落到「没有这个分类」，且不发列表请求', async () => {
    renderAt('/classifications/foo/whatever');
    expect(await screen.findByText('没有这个分类')).toBeInTheDocument();

    expect(vi.mocked(listDemos)).not.toHaveBeenCalled();
  });

  test('词条不存在时也是「没有这个分类」，不是「没有作品」', async () => {
    renderAt('/classifications/genre/nope');

    expect(await screen.findByText('没有这个分类')).toBeInTheDocument();
    expect(screen.queryByText('这个分类下还没有公开作品')).toBeNull();
    expect(vi.mocked(listDemos)).not.toHaveBeenCalled();
  });

  test('分类存在但还没有作品时，说清楚是内容没来', async () => {
    vi.mocked(listDemos).mockResolvedValue({
      status: 200,
      data: { items: [], page: 1, pageSize: 12, total: 0 },
    } as never);

    renderAt('/classifications/genre/game');

    expect(await screen.findByText('这个分类下还没有公开作品')).toBeInTheDocument();
    expect(screen.queryByText('没有这个分类')).toBeNull();
  });

  test('列表读失败时给错误与重试', async () => {
    vi.mocked(listDemos).mockResolvedValue({ status: 503, data: undefined } as never);

    renderAt('/classifications/genre/game');

    expect(await screen.findByText('这个分类下的作品加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
