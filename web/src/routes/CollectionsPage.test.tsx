import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createCollection, listMyCollections } from '@/api';
import { CollectionsPage } from './CollectionsPage';

vi.mock('@/api', () => ({ listMyCollections: vi.fn(), createCollection: vi.fn() }));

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
      <MemoryRouter initialEntries={['/me/collections']}>
        <Routes>
          <Route path="/me/collections" element={<CollectionsPage />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.me = { username: 'alice', displayName: 'Alice', role: 'user' };
  vi.mocked(listMyCollections).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          id: 3,
          name: '待看',
          description: '',
          isPublic: false,
          isDefault: false,
          itemCount: 2,
          createdAt: '2026-11-19T00:00:00Z',
          updatedAt: '2026-11-19T00:00:00Z',
        },
      ],
    },
  } as never);
  vi.mocked(createCollection).mockResolvedValue({ status: 201, data: {} } as never);
});

describe('CollectionsPage', () => {
  test('未登录时带 return_to 跳登录', async () => {
    auth.me = null;
    renderPage();

    expect(await screen.findByText(/登录页 \?return_to=%2Fme%2Fcollections/)).toBeInTheDocument();
    expect(vi.mocked(listMyCollections)).not.toHaveBeenCalled();
  });

  test('列出收藏夹，链到详情；显示条目数', async () => {
    renderPage();

    expect(await screen.findByRole('link', { name: '待看' })).toHaveAttribute(
      'href',
      '/me/collections/3',
    );
    expect(screen.getByText('2 件')).toBeInTheDocument();
  });

  test('新建：名字与可见性一起提交', async () => {
    renderPage();
    await screen.findByRole('link', { name: '待看' });

    fireEvent.change(screen.getByLabelText('新收藏夹名字'), { target: { value: '灵感' } });
    fireEvent.click(screen.getByLabelText('公开'));
    fireEvent.click(screen.getByRole('button', { name: '新建' }));

    await waitFor(() =>
      expect(vi.mocked(createCollection)).toHaveBeenCalledWith({ name: '灵感', isPublic: true }),
    );
  });

  test('空名字不提交，给出提示', async () => {
    renderPage();
    await screen.findByRole('link', { name: '待看' });

    fireEvent.click(screen.getByRole('button', { name: '新建' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('给夹子起个名字');
    expect(vi.mocked(createCollection)).not.toHaveBeenCalled();
  });

  test('没有收藏夹时给空态', async () => {
    vi.mocked(listMyCollections).mockResolvedValue({ status: 200, data: { items: [] } } as never);
    renderPage();

    expect(await screen.findByText('还没有收藏夹')).toBeInTheDocument();
  });
});
