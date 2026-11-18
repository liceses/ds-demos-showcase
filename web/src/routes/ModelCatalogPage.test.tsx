import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, test, vi } from 'vitest';
import { listModels, type Model } from '@/api';
import { ModelCatalogPage } from './ModelCatalogPage';

vi.mock('@/api', () => ({ listModels: vi.fn() }));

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

const CATALOG: Model[] = [
  model({ slug: 'deepseek-chat', name: 'DeepSeek Chat', vendor: 'DeepSeek' }),
  model({
    slug: 'rubiks',
    name: '魔方',
    vendor: '社区',
    status: 'candidate',
    aliases: ['魔方模拟器', '三阶魔方'],
  }),
  model({
    slug: 'old-model',
    name: '旧模型',
    vendor: 'DeepSeek',
    status: 'deprecated',
    mergedIntoSlug: 'deepseek-chat',
  }),
];

function renderAt(initialPath: string, items: Model[] = CATALOG) {
  vi.mocked(listModels).mockResolvedValue({ status: 200, data: { items } } as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <ModelCatalogPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ModelCatalogPage', () => {
  test('列出目录项，名称链到模型详情', async () => {
    renderAt('/models');

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'DeepSeek Chat' })).toHaveAttribute(
        'href',
        '/models/deepseek-chat',
      );
    });
    expect(screen.getByText('共 3 个模型')).toBeInTheDocument();
  });

  /**
   * 别名是解析入口：作者投稿时写「魔方模拟器」，目录里那一条叫「魔方」。
   * 只搜 name 会让这个词什么都找不到。
   */
  test('关键词能命中别名', async () => {
    renderAt('/models');

    await waitFor(() => expect(screen.getByRole('link', { name: '魔方' })).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('搜索模型'), { target: { value: '模拟器' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));

    await waitFor(() => {
      expect(screen.getByRole('link', { name: '魔方' })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'DeepSeek Chat' })).toBeNull();
    });
  });

  test('厂商筛选只留这家厂商', async () => {
    renderAt('/models');
    await waitFor(() => expect(screen.getByRole('link', { name: '魔方' })).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('厂商'), { target: { value: 'DeepSeek' } });

    await waitFor(() => {
      expect(screen.queryByRole('link', { name: '魔方' })).toBeNull();
      expect(screen.getByRole('link', { name: 'DeepSeek Chat' })).toBeInTheDocument();
    });
  });

  test('状态筛选把已退役的挑出来', async () => {
    renderAt('/models');
    await waitFor(() => expect(screen.getByRole('link', { name: '旧模型' })).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('状态'), { target: { value: 'deprecated' } });

    await waitFor(() => {
      expect(screen.getByRole('link', { name: '旧模型' })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'DeepSeek Chat' })).toBeNull();
    });
  });

  test('筛选无结果的空态与「目录为空」不是同一句，且能从空态清掉筛选', async () => {
    renderAt('/models?q=不存在的模型');

    await waitFor(() => expect(screen.getByText('没有匹配的模型')).toBeInTheDocument());
    expect(screen.queryByText('目录还是空的')).toBeNull();

    // 工具栏和空态各有一个「清除筛选」，点哪个都该回到全量。这里取空态那个。
    const clearButtons = screen.getAllByRole('button', { name: '清除筛选' });
    fireEvent.click(clearButtons[clearButtons.length - 1]);

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'DeepSeek Chat' })).toBeInTheDocument();
      expect(screen.queryByText('没有匹配的模型')).toBeNull();
    });
  });

  test('目录为空时说「目录还是空的」', async () => {
    renderAt('/models', []);

    await waitFor(() => expect(screen.getByText('目录还是空的')).toBeInTheDocument());
    expect(screen.queryByText('没有匹配的模型')).toBeNull();
  });

  test('已退役的模型给出合并归宿', async () => {
    renderAt('/models?status=deprecated');
    await waitFor(() => expect(screen.getByRole('link', { name: '旧模型' })).toBeInTheDocument());

    expect(screen.getByRole('link', { name: 'deepseek-chat' })).toHaveAttribute(
      'href',
      '/models/deepseek-chat',
    );
  });

  test('接口失败时给出错误态与重试', async () => {
    vi.mocked(listModels).mockResolvedValue({ status: 503, data: undefined } as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/models']}>
          <ModelCatalogPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText('模型目录加载失败')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
