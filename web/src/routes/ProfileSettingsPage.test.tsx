import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getMyProfile, updateMyProfile, type PublicProfile } from '@/api';
import { ProfileSettingsPage } from './ProfileSettingsPage';

vi.mock('@/api', () => ({ getMyProfile: vi.fn(), updateMyProfile: vi.fn() }));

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

function profile(over: Partial<PublicProfile> = {}): PublicProfile {
  return {
    username: 'alice',
    displayName: 'Alice',
    bio: '旧简介',
    avatarUrl: null,
    joinedAt: '2026-08-01T00:00:00Z',
    ...over,
  };
}

function LoginProbe() {
  const location = useLocation();
  return <p>登录页 {location.search}</p>;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/me/settings/profile']}>
        <Routes>
          <Route path="/me/settings/profile" element={<ProfileSettingsPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'alice', displayName: 'Alice', role: 'user' };
  vi.mocked(getMyProfile).mockResolvedValue({ status: 200, data: profile() } as never);
  vi.mocked(updateMyProfile).mockResolvedValue({ status: 200, data: profile() } as never);
});

describe('ProfileSettingsPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(
      await screen.findByText(/登录页 \?return_to=%2Fme%2Fsettings%2Fprofile/),
    ).toBeInTheDocument();
    expect(vi.mocked(getMyProfile)).not.toHaveBeenCalled();
  });

  test('预填当前昵称与简介', async () => {
    renderPage();

    await waitFor(() => expect(screen.getByLabelText('昵称')).toHaveProperty('value', 'Alice'));
    expect(screen.getByLabelText('简介')).toHaveProperty('value', '旧简介');
  });

  test('改完保存，并给出成功回执', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByLabelText('昵称')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('昵称'), { target: { value: '新名字' } });
    fireEvent.change(screen.getByLabelText('简介'), { target: { value: '新简介' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(vi.mocked(updateMyProfile)).toHaveBeenCalledWith({
        displayName: '新名字',
        bio: '新简介',
      }),
    );
    expect(await screen.findByText('已保存。')).toBeInTheDocument();
  });

  test('服务端拒绝时把中文说明原样显示', async () => {
    vi.mocked(updateMyProfile).mockResolvedValue({
      status: 400,
      data: { code: 'invalid_param', message: '昵称最多 50 个字' },
    } as never);

    renderPage();
    await waitFor(() => expect(screen.getByLabelText('昵称')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('昵称最多 50 个字');
    expect(screen.queryByText('已保存。')).toBeNull();
  });

  test('资料读不到时给错误与重试', async () => {
    vi.mocked(getMyProfile).mockResolvedValue({ status: 503, data: undefined } as never);

    renderPage();

    expect(await screen.findByText('资料加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
