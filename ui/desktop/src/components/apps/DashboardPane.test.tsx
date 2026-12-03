// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { AppResourcePin } from '../../types/apps';
import { DashboardPane, DashboardProvider, useDashboard } from './DashboardPane';

vi.mock('../McpApps/McpAppRenderer', () => ({
  default: ({ resourceUri }: { resourceUri: string }) => (
    <iframe title="MCP app" data-resource-uri={resourceUri} />
  ),
}));

const app = {
  extensionName: 'dashboarddemo',
  resourceUri: 'ui://dashboard/main',
  title: 'Dashboard Demo',
};

function Surface() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const dashboard = useDashboard()!;
  return (
    <>
      <button onClick={() => dashboard.open(app)}>Launch resource</button>
      <button onClick={() => navigate('/pair')}>Switch chat</button>
      <button onClick={() => navigate('/dashboard')}>Show dashboard</button>
      <DashboardPane visible={pathname === '/dashboard'} />
    </>
  );
}

function launch() {
  return render(
    <IntlTestWrapper>
      <MemoryRouter>
        <DashboardProvider>
          <Surface />
        </DashboardProvider>
      </MemoryRouter>
    </IntlTestWrapper>
  );
}

afterEach(() => vi.restoreAllMocks());

it('pins the resource, preserves the view across chat routes, restores it on startup, and unpins it', async () => {
  let saved: AppResourcePin | null = null;
  vi.spyOn(window.electron, 'getSetting').mockImplementation(async () => saved);
  vi.spyOn(window.electron, 'setSetting').mockImplementation(async (key, value) => {
    if (key === 'pinnedApp') saved = value as AppResourcePin | null;
  });

  const first = launch();
  fireEvent.click(screen.getByText('Launch resource'));
  fireEvent.click(screen.getByRole('button', { name: /^Pin$/ }));
  await screen.findByRole('button', { name: 'Unpin' });
  expect(saved).toEqual(app);
  const iframe = screen.getByTitle('MCP app');
  fireEvent.click(screen.getByText('Switch chat'));
  expect(iframe).not.toBeVisible();
  fireEvent.click(screen.getByText('Show dashboard'));
  expect(screen.getByTitle('MCP app')).toBe(iframe);
  first.unmount();

  launch();
  await screen.findByRole('heading', { name: app.title });
  expect(screen.getByTitle('MCP app')).not.toBe(iframe);
  fireEvent.click(screen.getByRole('button', { name: 'Unpin' }));
  await waitFor(() => expect(saved).toBeNull());
});
