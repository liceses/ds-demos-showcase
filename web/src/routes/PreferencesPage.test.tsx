import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listMyPreferences, updateMyPreference, type Preference } from '@/api';
import { PreferencesPage } from './PreferencesPage';

vi.mock('@/api', () => ({ listMyPreferences: vi.fn(), updateMyPreference: vi.fn() }));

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

function preferences(): Preference[] {
  return [
    {
      key: 'collection.public_default',
      valueType: 'boolean',
      description: '新建收藏夹默认公开',
      value: false,
    },
    { key: 'history.record', valueType: 'boolean', description: '浏览历史', value: true },
    {
      key: 'notify.retention_days',
      valueType: 'number',
      description: '通知保留天数',
      value: 90,
    },
  ];
}

function LoginProbe() {
  const location = useLocation();
  return <p>登录页 {location.search}</p>;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/me/settings/preferences']}>
        <Routes>
          <Route path="/me/settings/preferences" element={<PreferencesPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'alice', displayName: 'Alice', role: 'user' };
  vi.mocked(listMyPreferences).mockResolvedValue({
    status: 200,
    data: { items: preferences() },
  } as never);
  vi.mocked(updateMyPreference).mockResolvedValue({
    status: 200,
    data: preferences()[2],
  } as never);
});

describe('PreferencesPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(
      await screen.findByText(/登录页 \?return_to=%2Fme%2Fsettings%2Fpreferences/),
    ).toBeInTheDocument();
    expect(vi.mocked(listMyPreferences)).not.toHaveBeenCalled();
  });

  test('按 valueType 选控件：布尔是开关，数字是输入框', async () => {
    renderPage();

    expect(await screen.findByText('浏览历史')).toBeInTheDocument();
    // 两个布尔项各一个开关，数字项一个输入框。
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.getByLabelText('notify.retention_days 的取值')).toHaveProperty('value', '90');
  });

  test('点开关立刻提交，值取反后的结果', async () => {
    renderPage();
    await screen.findByText('浏览历史');

    // 开关的可访问名就是它的中文说明（description）。
    fireEvent.click(screen.getByRole('checkbox', { name: '浏览历史' }));

    await waitFor(() =>
      expect(vi.mocked(updateMyPreference)).toHaveBeenCalledWith({
        key: 'history.record',
        value: false,
      }),
    );
  });

  test('数字项按保存才提交，且转成数字', async () => {
    renderPage();
    await screen.findByText('通知保留天数');

    fireEvent.change(screen.getByLabelText('notify.retention_days 的取值'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(vi.mocked(updateMyPreference)).toHaveBeenCalledWith({
        key: 'notify.retention_days',
        value: 30,
      }),
    );
  });

  test('服务端拒绝时把中文说明挂在对应那一项下面', async () => {
    vi.mocked(updateMyPreference).mockResolvedValue({
      status: 400,
      data: { code: 'invalid_param', message: '这一项不能超过站点值 90' },
    } as never);

    renderPage();
    await screen.findByText('通知保留天数');
    fireEvent.change(screen.getByLabelText('notify.retention_days 的取值'), {
      target: { value: '1000' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('这一项不能超过站点值 90');
  });
});
