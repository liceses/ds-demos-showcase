import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listAdminClassifications, updateAdminClassification } from '@/api';
import { AdminClassificationsPage } from './AdminClassificationsPage';

vi.mock('@/api', () => ({
  listAdminClassifications: vi.fn(),
  updateAdminClassification: vi.fn(),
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
      <MemoryRouter initialEntries={['/admin/classifications']}>
        <Routes>
          <Route path="/admin/classifications" element={<AdminClassificationsPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'demo-admin', displayName: '验收管理员', role: 'admin' };
  vi.mocked(listAdminClassifications).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          id: 11,
          dimension: 'genre',
          slug: 'piano-roll',
          label: '钢琴卷帘',
          description: '键盘演奏可视化',
          sort: 3,
          status: 'active',
          demoCount: 2,
        },
      ],
      page: 1,
      pageSize: 50,
      total: 1,
    },
  } as never);
  vi.mocked(updateAdminClassification).mockResolvedValue({ status: 200, data: {} } as never);
});

describe('AdminClassificationsPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(
      await screen.findByText(/登录页 \?return_to=%2Fadmin%2Fclassifications/),
    ).toBeInTheDocument();
    expect(vi.mocked(listAdminClassifications)).not.toHaveBeenCalled();
  });

  test('列出分类项：显示名可改、引用数可见', async () => {
    renderPage();

    expect(await screen.findByText('piano-roll')).toBeInTheDocument();
    expect(screen.getByLabelText('piano-roll 的显示名')).toHaveProperty('value', '钢琴卷帘');
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  test('按维度筛选会带进查询', async () => {
    renderPage();
    await screen.findByText('piano-roll');

    fireEvent.change(screen.getByLabelText('按维度筛选'), { target: { value: 'technique' } });

    await waitFor(() =>
      expect(vi.mocked(listAdminClassifications)).toHaveBeenCalledWith(
        expect.objectContaining({ dimension: 'technique' }),
      ),
    );
  });

  test('保存把三项一起提交', async () => {
    renderPage();
    await screen.findByText('piano-roll');

    fireEvent.change(screen.getByLabelText('piano-roll 的显示名'), {
      target: { value: '钢琴卷帘（改）' },
    });
    fireEvent.change(screen.getByLabelText('piano-roll 的排序'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(vi.mocked(updateAdminClassification)).toHaveBeenCalledWith(11, {
        label: '钢琴卷帘（改）',
        description: '键盘演奏可视化',
        sort: 7,
      }),
    );
  });

  test('没有 classification.edit 时说清是权限问题', async () => {
    vi.mocked(listAdminClassifications).mockResolvedValue({
      status: 403,
      data: undefined,
    } as never);
    renderPage();

    expect(await screen.findByText('这个账号没有改分类词表的权限。')).toBeInTheDocument();
  });
});
