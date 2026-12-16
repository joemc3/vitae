import { expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '@/contexts/auth-context';

vi.mock('@/services/api', () => ({ logout: vi.fn().mockResolvedValue(undefined), getMe: vi.fn() }));

it('empties the query cache when signing out', async () => {
  // Node's own half-made localStorage gets in the way.
  vi.stubGlobal('localStorage', { getItem: () => null, removeItem: () => {}, setItem: () => {} });
  const client = new QueryClient();
  client.setQueryData(['username'], { username: 'jane' });
  let logout!: () => Promise<void>;
  function Grab() {
    logout = useAuth().logout;
    return null;
  }
  render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <Grab />
      </AuthProvider>
    </QueryClientProvider>
  );
  await act(async () => logout());
  expect(client.getQueryData(['username'])).toBeUndefined();
});
