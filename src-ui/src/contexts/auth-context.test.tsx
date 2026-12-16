import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from '@/contexts/auth-context';
import LoginPage from '@/pages/login';
import * as api from '@/services/api';

vi.mock('@/services/api', () => ({
  login: vi.fn(),
  logout: vi.fn(),
  getMe: vi.fn(),
  changePerson: vi.fn(),
  getPublicConfig: vi.fn().mockResolvedValue({ registration_enabled: false }),
}));
const { login, logout, getMe, changePerson } = vi.mocked(api);
const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));

function SignOut() {
  const auth = useAuth();
  return <button onClick={() => void auth.logout()}>out</button>;
}

async function open(token: string | null) {
  vi.stubGlobal('localStorage', { getItem: () => token });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <SignOut />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/app" element={<p>the app</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  await settle();
}

async function signIn() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'jane@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await settle();
}

beforeEach(() => {
  for (const f of [login, logout, getMe, changePerson]) f.mockReset();
  getMe.mockResolvedValue({ id: '1', email: 'jane@example.com' });
});

it('signing in hands over to a new page and shows nothing itself', async () => {
  await open(null);
  login.mockResolvedValue({ access_token: 'new', token_type: 'bearer' });
  await signIn();
  expect(changePerson).toHaveBeenCalledWith('new');
  expect(screen.queryByText('the app')).toBeNull();
  expect(screen.getByRole('button', { name: 'Signing in...' })).toBeDisabled();
});

it('a wrong password is said on the form', async () => {
  await open(null);
  login.mockRejectedValue({ response: { status: 401, data: { detail: 'Invalid email or password' } } });
  await signIn();
  expect(screen.getByText('Invalid email or password')).toBeInTheDocument();
  expect(changePerson).not.toHaveBeenCalled();
});

it('signing out hands over to a new page, also when the server does not answer well', async () => {
  await open('token');
  logout.mockRejectedValue(new Error('Network Error'));
  fireEvent.click(screen.getByText('out'));
  await settle();
  expect(changePerson).toHaveBeenCalledWith(null);
});

it('the sign-in page takes a person who is signed in to the app', async () => {
  await open('token');
  expect(screen.getByText('the app')).toBeInTheDocument();
});
