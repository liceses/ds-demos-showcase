import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getAuditLog } from '@/api';
import { AdminAuditDetailPage } from './AdminAuditDetailPage';

vi.mock('@/api', () => ({ getAuditLog: vi.fn() }));

function renderAt(id: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/audit/' + id]}>
        <Routes>
          <Route path="/admin/audit/:id" element={<AdminAuditDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(getAuditLog).mockResolvedValue({
    status: 200,
    data: {
      id: 42,
      actorType: 'user',
      actorId: 7,
      actorRole: 'admin',
      action: 'role_set',
      entityType: 'account',
      entityId: 4242,
      before: { role: 'user' },
      after: { role: 'moderator' },
      reason: '误操作',
      createdAt: '2026-11-19T00:50:00Z',
    },
  } as never);
});

describe('AdminAuditDetailPage', () => {
  test('快照按 JSON 原样显示', async () => {
    renderAt('42');

    expect(await screen.findByRole('heading', { name: '审计 #42' })).toBeInTheDocument();
    expect(screen.getByText(/"role": "user"/)).toBeInTheDocument();
    expect(screen.getByText(/"role": "moderator"/)).toBeInTheDocument();
  });

  test('没有快照时说「没有快照」而不是空白', async () => {
    vi.mocked(getAuditLog).mockResolvedValue({
      status: 200,
      data: {
        id: 43,
        actorType: 'system',
        actorId: null,
        actorRole: 'system',
        action: 'status_set',
        entityType: 'account',
        entityId: 1,
        before: null,
        after: null,
        reason: '',
        createdAt: '2026-11-19T00:50:00Z',
      },
    } as never);
    renderAt('43');

    expect(await screen.findAllByText('（没有快照）')).toHaveLength(2);
  });

  test('未知 id 给「没有这条审计」并给出口', async () => {
    vi.mocked(getAuditLog).mockResolvedValue({ status: 404, data: undefined } as never);
    renderAt('999');

    expect(await screen.findByText('没有这条审计')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '回审计列表' })).toHaveAttribute(
      'href',
      '/admin/audit',
    );
  });
});
