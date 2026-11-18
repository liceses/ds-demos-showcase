import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listAuditLog } from '@/api';
import { AdminAuditPage } from './AdminAuditPage';

vi.mock('@/api', () => ({ listAuditLog: vi.fn() }));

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
      <MemoryRouter initialEntries={['/admin/audit']}>
        <Routes>
          <Route path="/admin/audit" element={<AdminAuditPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'demo-admin', displayName: '验收管理员', role: 'admin' };
  vi.mocked(listAuditLog).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          id: 42,
          actorType: 'user',
          actorId: 7,
          actorRole: 'admin',
          action: 'role_set',
          entityType: 'account',
          entityId: 4242,
          reason: '误操作',
          createdAt: '2026-11-19T00:50:00Z',
        },
        {
          id: 41,
          actorType: 'system',
          actorId: null,
          actorRole: 'system',
          action: 'status_set',
          entityType: 'account',
          entityId: 4243,
          reason: '',
          createdAt: '2026-11-19T00:49:00Z',
        },
      ],
      page: 1,
      pageSize: 50,
      total: 2,
    },
  } as never);
});

describe('AdminAuditPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(await screen.findByText(/登录页 \?return_to=%2Fadmin%2Faudit/)).toBeInTheDocument();
    expect(vi.mocked(listAuditLog)).not.toHaveBeenCalled();
  });

  test('列出审计，行链到详情；没有操作者写 system', async () => {
    renderPage();

    expect(await screen.findByText('role_set')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /2026/ })[0]).toHaveAttribute(
      'href',
      '/admin/audit/42',
    );
    expect(screen.getByText('system')).toBeInTheDocument();
  });

  test('筛选按按钮提交', async () => {
    renderPage();
    await screen.findByText('role_set');

    fireEvent.change(screen.getByLabelText('按动作筛选'), { target: { value: 'role_set' } });
    fireEvent.click(screen.getByRole('button', { name: '筛选' }));

    await waitFor(() =>
      expect(vi.mocked(listAuditLog)).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'role_set' }),
      ),
    );
  });

  test('没有 audit.read 时说清是权限问题', async () => {
    vi.mocked(listAuditLog).mockResolvedValue({ status: 403, data: undefined } as never);
    renderPage();

    expect(await screen.findByText('这个账号没有读审计的权限。')).toBeInTheDocument();
  });
});
