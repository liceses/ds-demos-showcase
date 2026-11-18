import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getAdminInbox } from '@/api';
import { AdminInboxPage } from './AdminInboxPage';

vi.mock('@/api', () => ({ getAdminInbox: vi.fn() }));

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
      <MemoryRouter initialEntries={['/admin/inbox']}>
        <Routes>
          <Route path="/admin/inbox" element={<AdminInboxPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'demo-admin', displayName: '验收管理员', role: 'admin' };
  vi.mocked(getAdminInbox).mockResolvedValue({
    status: 200,
    data: { pendingReviews: 2, openReports: 1, pendingGc: 3, generatedAt: '2026-11-19T00:00:00Z' },
  } as never);
});

describe('AdminInboxPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(await screen.findByText(/登录页 \?return_to=%2Fadmin%2Finbox/)).toBeInTheDocument();
    expect(vi.mocked(getAdminInbox)).not.toHaveBeenCalled();
  });

  test('三个队列各自一个数字，待审可点进队列', async () => {
    renderPage();

    expect(await screen.findByRole('link', { name: '待审作品' })).toHaveAttribute(
      'href',
      '/admin/reviews',
    );
    expect(screen.getByText('未处理举报')).toBeInTheDocument();
    expect(screen.getByText('待清理对象')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  test('没有权限时说清是权限问题，不当成加载失败', async () => {
    vi.mocked(getAdminInbox).mockResolvedValue({ status: 403, data: undefined } as never);
    renderPage();

    expect(await screen.findByText('这个账号没有管理权限。')).toBeInTheDocument();
    expect(screen.queryByText('收件箱加载失败')).toBeNull();
  });

  test('读失败时给错误与重试', async () => {
    vi.mocked(getAdminInbox).mockResolvedValue({ status: 503, data: undefined } as never);
    renderPage();

    expect(await screen.findByText('收件箱加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
