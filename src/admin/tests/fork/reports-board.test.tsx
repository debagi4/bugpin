// fork: kanban view of the Reports page (src/admin/fork/ReportsBoard.tsx).
import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { renderWithProviders } from '../utils';
import { Reports } from '../../pages/workspace/Reports';

describe('Reports board view (fork)', () => {
  beforeEach(() => localStorage.clear());

  it('switches to a board with one column per status and remembers the choice', async () => {
    const user = userEvent.setup();
    const { unmount } = renderWithProviders(<Reports />);

    await user.click(await screen.findByRole('button', { name: /board/i }));

    const open = await screen.findByRole('region', { name: 'Open' });
    await waitFor(() => expect(within(open).getByText('Button not working')).toBeInTheDocument());
    expect(within(open).getByText('Form validation issue')).toBeInTheDocument();
    const inProgress = screen.getByRole('region', { name: 'In Progress' });
    await waitFor(() =>
      expect(within(inProgress).getByText('Page layout broken')).toBeInTheDocument()
    );
    expect(screen.getByRole('region', { name: 'Resolved' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Closed' })).toBeInTheDocument();
    // The list is hidden with CSS classes (jsdom applies no styles).
    expect(screen.getByRole('table').parentElement?.parentElement).not.toHaveClass('md:block');

    unmount();
    renderWithProviders(<Reports />);
    expect(await screen.findByRole('region', { name: 'Open' })).toBeInTheDocument();
  });

  it('shows only the filtered status column and passes filters to the API', async () => {
    localStorage.setItem('bugpin.reportsView', 'board');
    const requests: URLSearchParams[] = [];
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname === '/api/reports') requests.push(url.searchParams);
    });

    renderWithProviders(<Reports />, { initialEntries: ['/?status=open&priority=high'] });

    expect(await screen.findByRole('region', { name: 'Open' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Closed' })).not.toBeInTheDocument();
    await waitFor(() => expect(requests.length).toBeGreaterThan(0));
    // Only board column requests: the list query is disabled in board view.
    for (const params of requests) {
      expect(params.get('status')).toBe('open');
      expect(params.get('priority')).toBe('high');
      expect(params.get('limit')).toBe('100');
    }
    server.events.removeAllListeners();
  });

  it('shows how many reports did not fit into a column', async () => {
    localStorage.setItem('bugpin.reportsView', 'board');
    server.use(
      http.get('/api/reports', ({ request }) => {
        const status = new URL(request.url).searchParams.get('status');
        const data =
          status === 'open'
            ? [{ id: 'r1', title: 'Only loaded', status: 'open', priority: 'low' }]
            : [];
        return HttpResponse.json({ success: true, data, total: status === 'open' ? 101 : 0 });
      })
    );

    renderWithProviders(<Reports />);

    const open = await screen.findByRole('region', { name: 'Open' });
    expect(await within(open).findByText(/\+100 more/)).toBeInTheDocument();
    expect(within(open).getByText('101')).toBeInTheDocument();
  });
});
