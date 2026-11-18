import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listAnnouncements, listClassifications, listDemos, listModels } from '@/api';
import { AboutPage } from './AboutPage';

vi.mock('@/api', () => ({
  listDemos: vi.fn(),
  listModels: vi.fn(),
  listClassifications: vi.fn(),
  listAnnouncements: vi.fn(),
}));

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AboutPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(listDemos).mockResolvedValue({
    status: 200,
    data: { items: [], page: 1, pageSize: 1, total: 26 },
  } as never);
  vi.mocked(listModels).mockResolvedValue({ status: 200, data: { items: [{}, {}, {}] } } as never);
  vi.mocked(listAnnouncements).mockResolvedValue({ status: 200, data: { items: [] } } as never);
  vi.mocked(listClassifications).mockResolvedValue({
    status: 200,
    data: { dimensions: [], items: Array.from({ length: 92 }, () => ({})) },
  } as never);
});

describe('AboutPage', () => {
  test('三个数字跟着列表走', async () => {
    renderPage();

    expect(await screen.findByText('26 件')).toBeInTheDocument();
    expect(screen.getByText('3 个')).toBeInTheDocument();
    expect(screen.getByText('92 条')).toBeInTheDocument();
  });

  test('读不到的那个数字显示「—」，不是 0', async () => {
    vi.mocked(listModels).mockResolvedValue({ status: 503, data: undefined } as never);

    renderPage();

    expect(await screen.findByText('—')).toBeInTheDocument();
    expect(screen.queryByText('0 个')).toBeNull();
  });

  test('规则里写明三件容易被误解的事', () => {
    renderPage();

    expect(screen.getByText(/通过并不等于发布/)).toBeInTheDocument();
    expect(screen.getByText(/模型声明是作者自述/)).toBeInTheDocument();
    expect(screen.getByText(/复审期间线上仍然是上一个通过审核的版本/)).toBeInTheDocument();
  });
});
