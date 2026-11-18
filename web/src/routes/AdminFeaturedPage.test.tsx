import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listFeatured, setDemoFeatured } from '@/api';
import { AdminFeaturedPage } from './AdminFeaturedPage';

vi.mock('@/api', () => ({ listFeatured: vi.fn(), setDemoFeatured: vi.fn() }));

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
      <MemoryRouter initialEntries={['/admin/featured']}>
        <Routes>
          <Route path="/admin/featured" element={<AdminFeaturedPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'demo-admin', displayName: '验收管理员', role: 'admin' };
  vi.mocked(listFeatured).mockResolvedValue({
    status: 200,
    data: {
      items: [
        { slug: 'piano-roll', title: '钢琴卷帘', channel: 'deep', featuredOrder: 1, curatedBy: 7 },
      ],
    },
  } as never);
  vi.mocked(setDemoFeatured).mockResolvedValue({ status: 200, data: {} } as never);
});

describe('AdminFeaturedPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(await screen.findByText(/登录页 \?return_to=%2Fadmin%2Ffeatured/)).toBeInTheDocument();
    expect(vi.mocked(listFeatured)).not.toHaveBeenCalled();
  });

  test('列出精选，链到作品', async () => {
    renderPage();

    expect(await screen.findByRole('link', { name: '钢琴卷帘' })).toHaveAttribute(
      'href',
      '/demos/piano-roll',
    );
    expect(screen.getByLabelText('piano-roll 的顺序')).toHaveProperty('value', '1');
  });

  test('加入精选提交 slug 与顺序', async () => {
    renderPage();
    await screen.findByRole('link', { name: '钢琴卷帘' });

    fireEvent.change(screen.getByLabelText('要加入精选的作品 slug'), {
      target: { value: 'new-demo' },
    });
    fireEvent.change(screen.getByLabelText('精选顺序'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: '加入精选' }));

    await waitFor(() =>
      expect(vi.mocked(setDemoFeatured)).toHaveBeenCalledWith('new-demo', {
        featured: true,
        order: 4,
      }),
    );
  });

  test('移出精选', async () => {
    renderPage();
    await screen.findByRole('link', { name: '钢琴卷帘' });

    fireEvent.click(screen.getByRole('button', { name: '移出' }));

    await waitFor(() =>
      expect(vi.mocked(setDemoFeatured)).toHaveBeenCalledWith('piano-roll', { featured: false }),
    );
  });

  test('保存顺序', async () => {
    renderPage();
    await screen.findByRole('link', { name: '钢琴卷帘' });

    fireEvent.change(screen.getByLabelText('piano-roll 的顺序'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: '保存顺序' }));

    await waitFor(() =>
      expect(vi.mocked(setDemoFeatured)).toHaveBeenCalledWith('piano-roll', {
        featured: true,
        order: 3,
      }),
    );
  });

  test('没有权限时说清是权限问题', async () => {
    vi.mocked(listFeatured).mockResolvedValue({ status: 403, data: undefined } as never);
    renderPage();

    expect(await screen.findByText('这个账号没有精选的权限。')).toBeInTheDocument();
  });
});
