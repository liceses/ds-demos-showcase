import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listBenchmarks } from '@/api';
import { BenchmarkListPage } from './BenchmarkListPage';

vi.mock('@/api', () => ({ listBenchmarks: vi.fn() }));

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BenchmarkListPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(listBenchmarks).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          slug: 'mmlu',
          name: 'MMLU',
          publisher: '测试出版社',
          category: 'general',
          description: '',
          versionCount: 2,
          modelCount: 6,
          latestVersion: '2026-11',
        },
        {
          slug: 'empty-bench',
          name: '还没导数据的榜',
          publisher: '',
          category: '',
          description: '',
          versionCount: 0,
          modelCount: 0,
          latestVersion: '',
        },
      ],
    },
  } as never);
});

describe('BenchmarkListPage', () => {
  test('列出基准，链到单榜详情', async () => {
    renderPage();

    expect(await screen.findByRole('link', { name: 'MMLU' })).toHaveAttribute(
      'href',
      '/benchmarks/mmlu',
    );
    expect(screen.getByRole('link', { name: '还没导数据的榜' })).toHaveAttribute(
      'href',
      '/benchmarks/empty-bench',
    );
  });

  test('零版本的行也列出来，并说清是没导数据', async () => {
    renderPage();
    await screen.findByRole('link', { name: '还没导数据的榜' });

    expect(screen.getByText('还没有录入版本')).toBeInTheDocument();
  });

  test('目录为空时给一句怎么才会有', async () => {
    vi.mocked(listBenchmarks).mockResolvedValue({ status: 200, data: { items: [] } } as never);
    renderPage();

    expect(await screen.findByText('还没有收录基准')).toBeInTheDocument();
  });

  test('读失败时给错误与重试', async () => {
    vi.mocked(listBenchmarks).mockResolvedValue({ status: 503, data: undefined } as never);
    renderPage();

    expect(await screen.findByText('基准目录加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
