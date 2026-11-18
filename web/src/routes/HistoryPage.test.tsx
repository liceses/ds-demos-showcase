import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listMyHistory } from '@/api';
import { HistoryPage } from './HistoryPage';

vi.mock('@/api', () => ({ listMyHistory: vi.fn() }));

const auth = vi.hoisted(() => ({
  me: null as null | { username: string; displayName: string; role: string },
}));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({
    me: auth.me,
    isLoading: false,
    isError: false,
    setMe: vi.fn(),
    signOut: vi.fn(),
  }),
}));

function LoginProbe() {
  const location = useLocation();
  return <p>登录页 {location.search}</p>;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/me/history']}>
        <Routes>
          <Route path="/me/history" element={<HistoryPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'alice', displayName: 'Alice', role: 'user' };
  vi.mocked(listMyHistory).mockResolvedValue({
    status: 200,
    data: {
      items: [
        { slug: 'piano-roll', title: '钢琴卷帘', coverUrl: null, viewedAt: '2026-11-19T08:30:00Z' },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    },
  } as never);
});

describe('HistoryPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(await screen.findByText(/登录页 \?return_to=%2Fme%2Fhistory/)).toBeInTheDocument();
    expect(vi.mocked(listMyHistory)).not.toHaveBeenCalled();
  });

  test('列出看过的作品并链到详情', async () => {
    renderPage();

    expect(await screen.findByRole('link', { name: '钢琴卷帘' })).toHaveAttribute(
      'href',
      '/demos/piano-roll',
    );
    expect(vi.mocked(listMyHistory)).toHaveBeenCalledWith(expect.objectContaining({ page: 1 }));
  });

  test('没有记录时给一句怎么才会有', async () => {
    vi.mocked(listMyHistory).mockResolvedValue({
      status: 200,
      data: { items: [], page: 1, pageSize: 20, total: 0 },
    } as never);

    renderPage();

    expect(await screen.findByText('还没有浏览记录')).toBeInTheDocument();
  });

  test('读失败时给错误与重试', async () => {
    vi.mocked(listMyHistory).mockResolvedValue({ status: 503, data: undefined } as never);

    renderPage();

    expect(await screen.findByText('浏览历史加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
