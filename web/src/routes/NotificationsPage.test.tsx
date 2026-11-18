import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listMyNotifications, markAllNotificationsRead, markNotificationRead } from '@/api';
import { NotificationsPage } from './NotificationsPage';

vi.mock('@/api', () => ({
  listMyNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
}));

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
      <MemoryRouter initialEntries={['/me/notifications']}>
        <Routes>
          <Route path="/me/notifications" element={<NotificationsPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'alice', displayName: 'Alice', role: 'user' };
  vi.mocked(listMyNotifications).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          id: 1,
          kind: 'review',
          title: '你的作品通过了',
          body: '钢琴卷帘 已上架',
          linkUrl: '/demos/piano-roll',
          readAt: null,
          createdAt: '2026-11-19T00:00:00Z',
        },
      ],
      page: 1,
      pageSize: 50,
      total: 1,
      unreadCount: 1,
    },
  } as never);
  vi.mocked(markNotificationRead).mockResolvedValue({ status: 204, data: undefined } as never);
  vi.mocked(markAllNotificationsRead).mockResolvedValue({ status: 204, data: undefined } as never);
});

describe('NotificationsPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(await screen.findByText(/登录页 \?return_to=%2Fme%2Fnotifications/)).toBeInTheDocument();
    expect(vi.mocked(listMyNotifications)).not.toHaveBeenCalled();
  });

  test('列出通知，标题链到目标，显示未读数', async () => {
    renderPage();

    expect(await screen.findByRole('link', { name: '你的作品通过了' })).toHaveAttribute(
      'href',
      '/demos/piano-roll',
    );
    expect(screen.getByText('1 条未读')).toBeInTheDocument();
    expect(screen.getByText('审核')).toBeInTheDocument();
  });

  test('单条标为已读', async () => {
    renderPage();
    await screen.findByRole('link', { name: '你的作品通过了' });

    fireEvent.click(screen.getByRole('button', { name: '标为已读' }));

    await waitFor(() =>
      expect(vi.mocked(markNotificationRead)).toHaveBeenCalledWith(1, { read: true }),
    );
  });

  test('全部标为已读', async () => {
    renderPage();
    await screen.findByRole('link', { name: '你的作品通过了' });

    fireEvent.click(screen.getByRole('button', { name: '全部标为已读' }));

    await waitFor(() => expect(vi.mocked(markAllNotificationsRead)).toHaveBeenCalled());
  });

  test('没有通知时给空态', async () => {
    vi.mocked(listMyNotifications).mockResolvedValue({
      status: 200,
      data: { items: [], page: 1, pageSize: 50, total: 0, unreadCount: 0 },
    } as never);
    renderPage();

    expect(await screen.findByText('没有通知')).toBeInTheDocument();
  });
});
