import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  deleteCollection,
  getMyCollection,
  listCollectionItems,
  removeCollectionItem,
  updateCollection,
} from '@/api';
import { CollectionDetailPage } from './CollectionDetailPage';

vi.mock('@/api', () => ({
  getMyCollection: vi.fn(),
  listCollectionItems: vi.fn(),
  updateCollection: vi.fn(),
  removeCollectionItem: vi.fn(),
  deleteCollection: vi.fn(),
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

function renderAt(id: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/me/collections/' + id]}>
        <Routes>
          <Route path="/me/collections/:id" element={<CollectionDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function collection(over: Record<string, unknown> = {}) {
  return {
    id: 3,
    name: '待看',
    description: '攒着想看的',
    isPublic: false,
    isDefault: false,
    itemCount: 1,
    createdAt: '2026-11-19T00:00:00Z',
    updatedAt: '2026-11-19T00:00:00Z',
    ...over,
  };
}

beforeEach(() => {
  auth.me = { username: 'alice', displayName: 'Alice', role: 'user' };
  vi.mocked(getMyCollection).mockResolvedValue({ status: 200, data: collection() } as never);
  vi.mocked(listCollectionItems).mockResolvedValue({
    status: 200,
    data: {
      items: [
        {
          demoSlug: 'piano-roll',
          title: '钢琴卷帘',
          coverUrl: null,
          addedAt: '2026-11-19T00:00:00Z',
        },
      ],
    },
  } as never);
  vi.mocked(updateCollection).mockResolvedValue({ status: 200, data: collection() } as never);
  vi.mocked(removeCollectionItem).mockResolvedValue({ status: 204, data: undefined } as never);
  vi.mocked(deleteCollection).mockResolvedValue({ status: 204, data: undefined } as never);
});

describe('CollectionDetailPage', () => {
  test('显示夹子与其中作品', async () => {
    renderAt('3');

    expect(await screen.findByRole('heading', { name: '待看' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '钢琴卷帘' })).toHaveAttribute(
      'href',
      '/demos/piano-roll',
    );
  });

  test('改名按保存提交', async () => {
    renderAt('3');
    await screen.findByRole('heading', { name: '待看' });

    fireEvent.change(screen.getByLabelText('收藏夹名字'), { target: { value: '周末看' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(vi.mocked(updateCollection)).toHaveBeenCalledWith(3, {
        name: '周末看',
        description: '攒着想看的',
        isPublic: false,
      }),
    );
  });

  test('移除条目调用接口', async () => {
    renderAt('3');
    await screen.findByRole('link', { name: '钢琴卷帘' });

    fireEvent.click(screen.getByRole('button', { name: '移除' }));

    await waitFor(() =>
      expect(vi.mocked(removeCollectionItem)).toHaveBeenCalledWith(3, 'piano-roll'),
    );
  });

  test('默认夹：不能改名、不能删', async () => {
    vi.mocked(getMyCollection).mockResolvedValue({
      status: 200,
      data: collection({ isDefault: true, name: '默认' }),
    } as never);
    renderAt('3');

    await screen.findByRole('heading', { name: '默认收藏夹' });
    expect(screen.queryByRole('button', { name: '删除这个收藏夹' })).toBeNull();
    expect(screen.getByLabelText('收藏夹名字')).toBeDisabled();
  });

  test('不是自己的夹子：给「没有这个收藏夹」', async () => {
    vi.mocked(getMyCollection).mockResolvedValue({ status: 404, data: undefined } as never);
    renderAt('3');

    expect(await screen.findByText('没有这个收藏夹')).toBeInTheDocument();
  });
});
