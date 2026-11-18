import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getUserProfile, listDemos, type PublicProfile } from '@/api';
import { AuthorPage } from './AuthorPage';

vi.mock('@/api', () => ({ getUserProfile: vi.fn(), listDemos: vi.fn() }));

function profile(over: Partial<PublicProfile> = {}): PublicProfile {
  return {
    username: 'alice',
    displayName: 'Alice',
    bio: '做一点小工具。',
    avatarUrl: null,
    joinedAt: '2026-08-01T00:00:00Z',
    ...over,
  };
}

function demo(slug: string, title: string) {
  return {
    slug,
    title,
    classifications: [],
    coverUrl: null,
    createdAt: '2026-08-21T00:00:00Z',
    lifecycleState: 'published' as const,
    matchedIn: 'title' as const,
  };
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/u/:username" element={<AuthorPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(getUserProfile).mockResolvedValue({ status: 200, data: profile() } as never);
  vi.mocked(listDemos).mockResolvedValue({
    status: 200,
    data: { items: [demo('demo-a', '第一件作品')], page: 1, pageSize: 12, total: 1 },
  } as never);
});

describe('AuthorPage', () => {
  test('抬头显示昵称、用户名与加入时间，作品链到详情', async () => {
    renderAt('/u/alice');

    expect(await screen.findByRole('heading', { name: 'Alice' })).toBeInTheDocument();
    expect(screen.getByText(/@alice/)).toBeInTheDocument();
    expect(screen.getByText('做一点小工具。')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: '第一件作品' })).toHaveAttribute(
      'href',
      '/demos/demo-a',
    );
    // 作品列表必须按作者筛，而不是把全站列表端上来。
    expect(vi.mocked(listDemos)).toHaveBeenCalledWith(
      expect.objectContaining({ author: 'alice', page: 1 }),
    );
  });

  test('没传头像时用首字占位，不拿裂图冒充', async () => {
    renderAt('/u/alice');
    await screen.findByRole('heading', { name: 'Alice' });

    // 占位块是装饰性的（aria-hidden），页面上不该出现 img。
    expect(document.querySelector('img')).toBeNull();
  });

  test('作者不存在时给「没有这位作者」，不白屏', async () => {
    vi.mocked(getUserProfile).mockResolvedValue({ status: 404, data: undefined } as never);

    renderAt('/u/nobody');

    expect(await screen.findByText('没有这位作者')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '去作品库' })).toHaveAttribute('href', '/demos');
    // 没有抬头就不该再问「他的作品」。
    expect(vi.mocked(listDemos)).not.toHaveBeenCalled();
  });

  test('还没有公开作品时给一句内容说明', async () => {
    vi.mocked(listDemos).mockResolvedValue({
      status: 200,
      data: { items: [], page: 1, pageSize: 12, total: 0 },
    } as never);

    renderAt('/u/alice');

    expect(await screen.findByText('还没有公开作品')).toBeInTheDocument();
  });

  test('资料读失败时给错误与重试', async () => {
    vi.mocked(getUserProfile).mockResolvedValue({ status: 503, data: undefined } as never);

    renderAt('/u/alice');

    expect(await screen.findByText('作者资料加载失败')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
