import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createAnnouncement, listAdminAnnouncements, updateAnnouncement } from '@/api';
import { AdminAnnouncementsPage } from './AdminAnnouncementsPage';

vi.mock('@/api', () => ({
  listAdminAnnouncements: vi.fn(),
  createAnnouncement: vi.fn(),
  updateAnnouncement: vi.fn(),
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
      <MemoryRouter initialEntries={['/admin/announcements']}>
        <Routes>
          <Route path="/admin/announcements" element={<AdminAnnouncementsPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'demo-admin', displayName: '验收管理员', role: 'admin' };
  vi.mocked(listAdminAnnouncements).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          id: 4,
          title: '维护通知',
          body: '今晚维护',
          status: 'draft',
          publishedAt: null,
          createdAt: '2026-11-19T00:00:00Z',
          updatedAt: '2026-11-19T00:00:00Z',
        },
      ],
      page: 1,
      pageSize: 100,
      total: 1,
    },
  } as never);
  vi.mocked(createAnnouncement).mockResolvedValue({ status: 201, data: {} } as never);
  vi.mocked(updateAnnouncement).mockResolvedValue({ status: 200, data: {} } as never);
});

describe('AdminAnnouncementsPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(
      await screen.findByText(/登录页 \?return_to=%2Fadmin%2Fannouncements/),
    ).toBeInTheDocument();
    expect(vi.mocked(listAdminAnnouncements)).not.toHaveBeenCalled();
  });

  test('列出公告并显示状态', async () => {
    renderPage();

    expect(await screen.findByLabelText('公告 4 的标题')).toHaveProperty('value', '维护通知');
    // 「草稿」同时出现在状态筛选的下拉与行状态里：这里只要确认行状态存在。
    expect(screen.getAllByText('草稿').length).toBeGreaterThan(1);
  });

  test('新建草稿提交标题与正文', async () => {
    renderPage();
    await screen.findByLabelText('公告 4 的标题');

    fireEvent.change(screen.getByLabelText('公告标题'), { target: { value: '新公告' } });
    fireEvent.change(screen.getByLabelText('公告正文'), { target: { value: '一句话' } });
    fireEvent.click(screen.getByRole('button', { name: '新建草稿' }));

    await waitFor(() =>
      expect(vi.mocked(createAnnouncement)).toHaveBeenCalledWith({
        title: '新公告',
        body: '一句话',
      }),
    );
  });

  test('发布调用 PATCH status=published', async () => {
    renderPage();
    await screen.findByLabelText('公告 4 的标题');

    fireEvent.click(screen.getByRole('button', { name: '发布' }));

    await waitFor(() =>
      expect(vi.mocked(updateAnnouncement)).toHaveBeenCalledWith(4, { status: 'published' }),
    );
  });

  test('保存正文不传状态', async () => {
    renderPage();
    await screen.findByLabelText('公告 4 的标题');

    fireEvent.change(screen.getByLabelText('公告 4 的标题'), {
      target: { value: '维护通知（改）' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(vi.mocked(updateAnnouncement)).toHaveBeenCalledWith(4, {
        title: '维护通知（改）',
        body: '今晚维护',
      }),
    );
  });

  test('没有权限时说清是权限问题', async () => {
    vi.mocked(listAdminAnnouncements).mockResolvedValue({ status: 403, data: undefined } as never);
    renderPage();

    expect(await screen.findByText('这个账号没有发布公告的权限。')).toBeInTheDocument();
  });
});
