import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getBenchmark, type BenchmarkDetail } from '@/api';
import { BenchmarkDetailPage } from './BenchmarkDetailPage';

vi.mock('@/api', () => ({ getBenchmark: vi.fn() }));

function detail(over: Partial<BenchmarkDetail> = {}): BenchmarkDetail {
  return {
    slug: 'mmlu',
    name: 'MMLU',
    publisher: '测试出版社',
    category: 'general',
    description: '一段说明',
    homepageUrl: '',
    version: '2026-11',
    asOf: '2026-11-01',
    participantCount: 3,
    sourceUrl: '',
    metrics: [{ key: 'acc', label: '准确率', unit: '%', higherIsBetter: true, isPrimary: true }],
    scores: [
      {
        rank: 1,
        score: 88.5,
        modelSlug: 'deepseek-chat',
        modelName: 'DeepSeek Chat',
        externalName: 'DeepSeek Chat',
      },
      { rank: 2, score: 80, modelSlug: '', modelName: '', externalName: '外部模型' },
    ],
    ...over,
  };
}

function renderAt(slug: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/benchmarks/' + slug]}>
        <Routes>
          <Route path="/benchmarks/:slug" element={<BenchmarkDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(getBenchmark).mockResolvedValue({ status: 200, data: detail() } as never);
});

describe('BenchmarkDetailPage', () => {
  test('显示版本、指标与名次；匹配到的模型链到模型页', async () => {
    renderAt('mmlu');

    expect(await screen.findByRole('heading', { name: 'MMLU' })).toBeInTheDocument();
    expect(screen.getByText(/版本 2026-11 · 截至 2026-11-01 · 参赛 3/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'DeepSeek Chat' })).toHaveAttribute(
      'href',
      '/models/deepseek-chat',
    );
  });

  test('没匹配到站内模型的行用原始名显示，不消失', async () => {
    renderAt('mmlu');

    expect(await screen.findByText('外部模型')).toBeInTheDocument();
  });

  test('没有版本时给空态，而不是 404', async () => {
    vi.mocked(getBenchmark).mockResolvedValue({
      status: 200,
      data: detail({ version: null, asOf: null, participantCount: null, metrics: [], scores: [] }),
    } as never);
    renderAt('empty');

    expect(await screen.findByText('这个基准还没有录入版本')).toBeInTheDocument();
    expect(screen.queryByText('没有这个基准')).toBeNull();
  });

  test('未知基准给「没有这个基准」并给出口', async () => {
    vi.mocked(getBenchmark).mockResolvedValue({ status: 404, data: undefined } as never);
    renderAt('nope');

    expect(await screen.findByText('没有这个基准')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '去基准目录' })).toHaveAttribute('href', '/benchmarks');
  });
});
