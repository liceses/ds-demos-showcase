import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { describe, expect, test, vi } from 'vitest';
import { AppLayout } from './AppLayout';

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({
    me: null,
    isLoading: false,
    isError: false,
    setMe: vi.fn(),
    signOut: vi.fn(),
  }),
}));

function LocationProbe() {
  const location = useLocation();
  return <p>搜索页 {location.search}</p>;
}

function renderLayout() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<p>首页内容</p>} />
          <Route path="/search" element={<LocationProbe />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('AppLayout', () => {
  test('顶栏有常驻入口', () => {
    renderLayout();
    expect(screen.getByRole('link', { name: '作品库' })).toHaveAttribute('href', '/demos');
    expect(screen.getByRole('link', { name: '排行榜' })).toHaveAttribute('href', '/rankings');
  });

  /**
   * 搜索是顶栏的工具（IA D2）：一次输入产生一个结果页，不是一级入口。
   * 空输入必须停在原地——跳到 /search 空页等于把「没输入」也当成一次搜索。
   */
  test('提交关键词跳到搜索页，空输入不跳', () => {
    renderLayout();

    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    expect(screen.getByText('首页内容')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('全站搜索'), { target: { value: '魔方' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));

    expect(screen.getByText('搜索页 ?q=%E9%AD%94%E6%96%B9')).toBeInTheDocument();
  });
});
