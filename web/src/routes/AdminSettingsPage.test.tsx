import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listSiteSettings, updateSiteSetting } from '@/api';
import { AdminSettingsPage } from './AdminSettingsPage';

vi.mock('@/api', () => ({ listSiteSettings: vi.fn(), updateSiteSetting: vi.fn() }));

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
      <MemoryRouter initialEntries={['/admin/settings']}>
        <Routes>
          <Route path="/admin/settings" element={<AdminSettingsPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'demo-admin', displayName: '验收管理员', role: 'admin' };
  vi.mocked(listSiteSettings).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          key: 'page.default_size',
          valueType: 'number',
          description: '默认每页条数',
          value: 20,
        },
        {
          key: 'cache.revalidate_seconds',
          valueType: 'number',
          description: '缓存刷新秒数',
          value: 60,
        },
        {
          key: 'notify.retention_days',
          valueType: 'number',
          description: '通知默认保留天数',
          value: 90,
        },
      ],
    },
  } as never);
  vi.mocked(updateSiteSetting).mockResolvedValue({ status: 200, data: {} } as never);
});

describe('AdminSettingsPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(await screen.findByText(/登录页 \?return_to=%2Fadmin%2Fsettings/)).toBeInTheDocument();
    expect(vi.mocked(listSiteSettings)).not.toHaveBeenCalled();
  });

  test('按 valueType 出控件：数字项是输入框', async () => {
    renderPage();

    expect(await screen.findByText('默认每页条数')).toBeInTheDocument();
    expect(screen.getByLabelText('page.default_size 的取值')).toHaveProperty('value', '20');
  });

  test('数字项按保存才提交，且转成数字', async () => {
    renderPage();
    await screen.findByText('默认每页条数');

    fireEvent.change(screen.getByLabelText('page.default_size 的取值'), {
      target: { value: '50' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: '保存' })[0]);

    await waitFor(() =>
      expect(vi.mocked(updateSiteSetting)).toHaveBeenCalledWith('page.default_size', { value: 50 }),
    );
  });

  test('服务端拒绝时把中文说明挂在那一项下面', async () => {
    vi.mocked(updateSiteSetting).mockResolvedValue({
      status: 400,
      data: { code: 'invalid_param', message: '这一项是整数' },
    } as never);

    renderPage();
    await screen.findByText('通知默认保留天数');
    fireEvent.change(screen.getByLabelText('notify.retention_days 的取值'), {
      target: { value: '1.5' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: '保存' })[2]);

    expect(await screen.findByRole('alert')).toHaveTextContent('这一项是整数');
  });

  test('没有 setting.write 时说清是权限问题', async () => {
    vi.mocked(listSiteSettings).mockResolvedValue({ status: 403, data: undefined } as never);
    renderPage();

    expect(await screen.findByText('这个账号没有改站点参数的权限。')).toBeInTheDocument();
  });
});
