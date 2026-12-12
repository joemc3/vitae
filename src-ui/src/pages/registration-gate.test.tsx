import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import LoginPage from '@/pages/login';
import RegisterPage from '@/pages/register';
import * as api from '@/services/api';

vi.mock('@/services/api', () => ({
  getPublicConfig: vi.fn(),
}));

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ login: vi.fn(), register: vi.fn() }),
}));

const getPublicConfig = vi.mocked(api.getPublicConfig);

function config(registration_enabled: boolean) {
  return { registration_enabled, upload_extensions: ['.pdf'], max_upload_size_mb: 10 };
}

function renderAt(path: string) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  getPublicConfig.mockReset();
});

describe('sign-in page', () => {
  it('shows "Create one" when registration is enabled', async () => {
    getPublicConfig.mockResolvedValue(config(true));
    renderAt('/login');
    expect(await screen.findByRole('link', { name: 'Create one' })).toBeInTheDocument();
  });

  it('hides "Create one" when registration is disabled', async () => {
    getPublicConfig.mockResolvedValue(config(false));
    renderAt('/login');
    await waitFor(() => expect(getPublicConfig).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Sign in' });
    // Let the resolved response reach the hook before asserting, so this cannot
    // pass merely because the link is absent while still loading.
    await act(async () => {
      await getPublicConfig.mock.results[0].value;
    });
    expect(screen.queryByText('Create one')).not.toBeInTheDocument();
  });

  it('hides "Create one" when the config request fails', async () => {
    getPublicConfig.mockRejectedValue(new Error('network'));
    renderAt('/login');
    await waitFor(() => expect(getPublicConfig).toHaveBeenCalled());
    await screen.findByRole('button', { name: 'Sign in' });
    expect(screen.queryByText('Create one')).not.toBeInTheDocument();
  });

  it('does not flash the link while the config is still loading', () => {
    getPublicConfig.mockReturnValue(new Promise(() => {}));
    renderAt('/login');
    expect(screen.queryByText('Create one')).not.toBeInTheDocument();
  });
});

describe('register route', () => {
  it('shows the form when registration is enabled', async () => {
    getPublicConfig.mockResolvedValue(config(true));
    renderAt('/register');
    expect(await screen.findByRole('button', { name: 'Create account' })).toBeInTheDocument();
  });

  it('redirects to sign-in and never shows the form when registration is disabled', async () => {
    getPublicConfig.mockResolvedValue(config(false));
    renderAt('/register');
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create account' })).not.toBeInTheDocument();
  });

  it('redirects to sign-in when the config request fails', async () => {
    getPublicConfig.mockRejectedValue(new Error('network'));
    renderAt('/register');
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create account' })).not.toBeInTheDocument();
  });
});
