import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from '@/contexts/auth-context';
import App from '@/App';
import LoginPage from '@/pages/login';
import RegisterPage from '@/pages/register';
import * as api from '@/services/api';

vi.mock('@/layouts/app-layout', async () => {
  const { useAuth } = await import('@/contexts/auth-context');
  return { AppLayout: () => <p>{useAuth().user?.email}</p> };
});
vi.mock('@/services/api', () => ({
  login: vi.fn(),
  getMe: vi.fn(),
  changePerson: vi.fn(),
  getPublicConfig: vi.fn().mockResolvedValue({ registration_enabled: true }),
}));
const { login, getMe, changePerson } = vi.mocked(api);
const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));

function SignOut() {
  const auth = useAuth();
  return <button onClick={auth.logout}>out</button>;
}

async function open(token: string | null, address = '/login') {
  vi.stubGlobal('localStorage', { getItem: () => token });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[address]}>
        <AuthProvider>
          <SignOut />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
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
  for (const f of [login, getMe, changePerson]) f.mockReset();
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

it('signing out hands over to a new page at once', async () => {
  await open('token');
  fireEvent.click(screen.getByText('out'));
  expect(changePerson).toHaveBeenCalledWith(null);
});

it('an explicit log out takes the kept Profile forms with it', async () => {
  sessionStorage.setItem('vitae.profile-forms.1', '{}');
  sessionStorage.setItem('unrelated', 'stays');
  await open('token');
  fireEvent.click(screen.getByText('out'));
  expect(sessionStorage.getItem('vitae.profile-forms.1')).toBeNull();
  expect(sessionStorage.getItem('unrelated')).toBe('stays');
});

it('an explicit log out takes the kept drafts with it', async () => {
  sessionStorage.setItem('vitae.draft.1.resume.r1', '{}');
  await open('token');
  fireEvent.click(screen.getByText('out'));
  expect(sessionStorage.getItem('vitae.draft.1.resume.r1')).toBeNull();
});

it('the sign-in page takes a person who is signed in to the app', async () => {
  await open('token');
  expect(screen.getByText('the app')).toBeInTheDocument();
});

it('keeps a person signed in while the server does not answer, and says so', async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal('localStorage', { getItem: () => 'token' });
    getMe.mockRejectedValue({ response: { status: 502 } });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/app/elsewhere']}>
          <AuthProvider>
            <App />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText(/You are still signed in/)).toBeInTheDocument();
    expect(changePerson).not.toHaveBeenCalled();

    getMe.mockResolvedValue({ id: '1', email: 'jane@example.com' });
    await act(() => vi.advanceTimersByTimeAsync(3100));
    expect(screen.getByText('jane@example.com')).toBeInTheDocument();
    const asked = getMe.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(getMe.mock.calls.length).toBe(asked);
  } finally {
    vi.useRealTimers();
  }
});

// Another person signed in on another tab since; this tab logged out and was sent here.
it('does not open the app for the token it finds when told so in its address', async () => {
  await open('others-token', '/login?elsewhere=1');
  expect(getMe).not.toHaveBeenCalled();
  expect(screen.queryByText('the app')).toBeNull();
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
});

it('keeps that through the register page and back', async () => {
  await open('others-token', '/login?elsewhere=1');
  fireEvent.click(screen.getByRole('link', { name: 'Create one' }));
  await settle();
  expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument();
  expect(screen.queryByText('the app')).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'Sign in' }));
  await settle();
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  expect(screen.queryByText('the app')).toBeNull();
});

it('still lets the person sign in on that page', async () => {
  await open('others-token', '/login?elsewhere=1');
  login.mockResolvedValue({ access_token: 'mine', token_type: 'bearer' });
  await signIn();
  expect(changePerson).toHaveBeenCalledWith('mine');
});

it('opens the app on the plain sign-in page as before', async () => {
  await open('token', '/login');
  expect(screen.getByText('the app')).toBeInTheDocument();
});

it('ends on the sign-in page, not on a spinner, when the token is refused', async () => {
  vi.stubGlobal('localStorage', { getItem: () => 'token' });
  getMe.mockRejectedValue({ response: { status: 401 } });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/app/documents']}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  await settle();
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
});

it('gives the waiting screen a Log out that needs no server', async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal('localStorage', { getItem: () => 'token' });
    getMe.mockRejectedValue({ response: { status: 502 } });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/app/elsewhere']}>
          <AuthProvider>
            <App />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(changePerson).toHaveBeenCalledWith(null);
  } finally {
    vi.useRealTimers();
  }
});
