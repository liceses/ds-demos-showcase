import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listAdminUsers, setAdminUserRole, setAdminUserStatus } from '@/api';
import { AdminUsersPage } from './AdminUsersPage';

vi.mock('@/api', () => ({
  listAdminUsers: vi.fn(),
  setAdminUserRole: vi.fn(),
  setAdminUserStatus: vi.fn(),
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
      <MemoryRouter initialEntries={['/admin/users']}>
        <Routes>
          <Route path="/admin/users" element={<AdminUsersPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'demo-admin', displayName: '验收管理员', role: 'admin' };
  vi.mocked(setAdminUserRole).mockResolvedValue({ status: 200, data: {} } as never);
  vi.mocked(setAdminUserStatus).mockResolvedValue({ status: 200, data: {} } as never);
  vi.mocked(listAdminUsers).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          sub: 'AAAAAAAAAAAAAAAAAAAAAAAAAA',
          username: 'demo-author',
          displayName: '验收作者',
          email: 'author@demo.local',
          role: 'user',
          status: 'active',
          level: 0,
          createdAt: '2026-11-18T02:42:00Z',
        },
        {
          sub: 'BBBBBBBBBBBBBBBBBBBBBBBBBB',
          username: 'demo-admin',
          displayName: '验收管理员',
          email: null,
          role: 'admin',
          status: 'suspended',
          level: 0,
          createdAt: '2026-11-18T02:43:00Z',
        },
      ],
      page: 1,
      pageSize: 50,
      total: 2,
    },
  } as never);
});

describe('AdminUsersPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(await screen.findByText(/登录页 \?return_to=%2Fadmin%2Fusers/)).toBeInTheDocument();
    expect(vi.mocked(listAdminUsers)).not.toHaveBeenCalled();
  });

  test('列出账号；没有资料/邮箱的行不消失', async () => {
    renderPage();

    expect(await screen.findByText('验收作者')).toBeInTheDocument();
    expect(screen.getByText('author@demo.local')).toBeInTheDocument();
    // 没邮箱的账号用「—」占位，而不是空行。
    expect(screen.getByText('—')).toBeInTheDocument();
    // 自己那行不给操作按钮。
    expect(screen.getByText('当前账号')).toBeInTheDocument();
  });

  test('筛选按按钮提交，带进查询参数', async () => {
    renderPage();
    await screen.findByText('验收作者');

    fireEvent.change(screen.getByLabelText('搜索账号'), { target: { value: 'demo-author' } });
    fireEvent.click(screen.getByRole('button', { name: '筛选' }));

    await waitFor(() =>
      expect(vi.mocked(listAdminUsers)).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'demo-author' }),
      ),
    );
  });

  test('封禁按钮提交 status=banned；自己的行只显示「当前账号」', async () => {
    renderPage();
    await screen.findByText('验收作者');

    fireEvent.click(screen.getByRole('button', { name: '封禁' }));

    await waitFor(() =>
      expect(vi.mocked(setAdminUserStatus)).toHaveBeenCalledWith('AAAAAAAAAAAAAAAAAAAAAAAAAA', {
        status: 'banned',
      }),
    );
    expect(screen.getByText('当前账号')).toBeInTheDocument();
  });

  test('改角色要先选再点保存', async () => {
    renderPage();
    await screen.findByText('验收作者');

    fireEvent.change(screen.getByLabelText('demo-author 的角色'), {
      target: { value: 'moderator' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存角色' }));

    await waitFor(() =>
      expect(vi.mocked(setAdminUserRole)).toHaveBeenCalledWith('AAAAAAAAAAAAAAAAAAAAAAAAAA', {
        role: 'moderator',
      }),
    );
  });

  test('没有 user.read 时说清是权限问题', async () => {
    vi.mocked(listAdminUsers).mockResolvedValue({ status: 403, data: undefined } as never);
    renderPage();

    expect(await screen.findByText('这个账号没有查看账号的权限。')).toBeInTheDocument();
    expect(screen.queryByText('账号列表加载失败')).toBeNull();
  });

  test('读失败时给错误与重试', async () => {
    vi.mocked(listAdminUsers).mockResolvedValue({ status: 503, data: undefined } as never);
    renderPage();

    expect(await screen.findByText('账号列表加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
