import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SettingsPage from '@/pages/settings';
import * as api from '@/services/api';

vi.mock('@/services/api', () => ({ getUsername: vi.fn(), setUsername: vi.fn() }));
vi.mock('@/hooks/use-settings', () => ({
  useApiKeyStatuses: () => ({ data: [] }),
  useModels: () => ({ data: undefined }),
  useSaveApiKey: () => ({}),
  useDeleteApiKey: () => ({}),
  useSelectModel: () => ({}),
  useTestConnection: () => ({}),
}));

const getUsername = vi.mocked(api.getUsername);
const setUsername = vi.mocked(api.setUsername);
const flush = () => act(() => new Promise((r) => setTimeout(r, 20)));
const box = () => screen.getByPlaceholderText('your-username') as HTMLInputElement;
const save = () => screen.getAllByRole('button', { name: 'Save' })[0];

function renderPage(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const view = render(
    <QueryClientProvider client={client}>
      <SettingsPage />
    </QueryClientProvider>
  );
  return { client, view };
}

beforeEach(() => {
  getUsername.mockReset();
  setUsername.mockReset();
});

describe('Settings, Username', () => {
  it('shows the saved username and keeps Save off until it is changed', async () => {
    getUsername.mockResolvedValue({ username: 'jane' });
    renderPage();
    await flush();
    expect(box().value).toBe('jane');
    expect(save()).toBeDisabled();
    fireEvent.change(box(), { target: { value: 'jane-doe' } });
    expect(save()).toBeEnabled();
  });

  it('never overwrites what the person typed with a later answer', async () => {
    getUsername.mockResolvedValue({ username: 'jane' });
    const { client } = renderPage();
    await flush();
    fireEvent.change(box(), { target: { value: 'typed' } });
    act(() => client.setQueryData(['username'], { username: 'other' }));
    expect(box().value).toBe('typed');
  });

  it('says the name could not be loaded, and still lets a name be typed and saved', async () => {
    getUsername.mockRejectedValue(new Error('Network Error'));
    setUsername.mockResolvedValue({ username: 'jane' });
    renderPage();
    await flush();
    expect(screen.getByText(/saved username could not be loaded/)).toBeInTheDocument();
    fireEvent.change(box(), { target: { value: 'jane' } });
    fireEvent.click(save());
    await flush();
    expect(setUsername).toHaveBeenCalledWith({ username: 'jane' });
  });

  it('says it is loading while the answer is on its way', () => {
    getUsername.mockImplementation(() => new Promise(() => {}));
    renderPage();
    expect(screen.getByText(/Loading your saved username/)).toBeInTheDocument();
  });

  it('puts the new name in the query after Save, so coming back shows it', async () => {
    getUsername.mockResolvedValue({ username: 'jane' });
    setUsername.mockResolvedValue({ username: 'jane-doe' });
    const { client, view } = renderPage();
    await flush();
    fireEvent.change(box(), { target: { value: 'jane-doe' } });
    fireEvent.click(save());
    await flush();
    expect(client.getQueryData(['username'])).toEqual({ username: 'jane-doe' });
    expect(save()).toBeDisabled();
    view.unmount();
    render(
      <QueryClientProvider client={client}>
        <SettingsPage />
      </QueryClientProvider>
    );
    expect(box().value).toBe('jane-doe');
  });

  it('keeps the new name when the answer already on its way arrives after Save', async () => {
    let late!: (answer: { username: string | null }) => void;
    getUsername.mockImplementation(() => new Promise((resolve) => (late = resolve)));
    setUsername.mockResolvedValue({ username: 'jane' });
    renderPage();
    fireEvent.change(box(), { target: { value: 'jane' } });
    fireEvent.click(save());
    await flush();
    await act(async () => late({ username: null }));
    await flush();
    expect(box().value).toBe('jane');
  });

  it.each([
    ['no answer', new Error('Network Error')],
    ['a proxy that got none', { response: { status: 504, data: '<html>' } }],
  ])('says the name is set when the answer was lost but the name was saved: %s', async (_, lost) => {
    getUsername.mockResolvedValueOnce({ username: null });
    setUsername.mockRejectedValue(lost);
    renderPage();
    await flush();
    getUsername.mockResolvedValue({ username: 'jane' });
    fireEvent.change(box(), { target: { value: 'jane' } });
    fireEvent.click(save());
    await flush();
    expect(screen.getByText('Username set to "jane"')).toBeInTheDocument();
    expect(screen.queryByText('Failed to set username')).toBeNull();
    expect(save()).toBeDisabled();
  });

  it('says it failed when the answer was lost and the name was not saved', async () => {
    getUsername.mockResolvedValue({ username: null });
    setUsername.mockRejectedValue(new Error('Network Error'));
    renderPage();
    await flush();
    fireEvent.change(box(), { target: { value: 'jane' } });
    fireEvent.click(save());
    await flush();
    expect(screen.getByText('Failed to set username')).toBeInTheDocument();
    expect(box().value).toBe('jane');
    expect(save()).toBeEnabled();
  });

  it('keeps what is typed while an earlier name is being saved', async () => {
    getUsername.mockResolvedValue({ username: null });
    let saved!: (answer: { username: string }) => void;
    setUsername.mockImplementation(() => new Promise((resolve) => (saved = resolve)));
    renderPage();
    await flush();
    fireEvent.change(box(), { target: { value: 'jane' } });
    fireEvent.click(save());
    fireEvent.change(box(), { target: { value: 'jane-doe' } });
    await act(async () => saved({ username: 'jane' }));
    await flush();
    expect(box().value).toBe('jane-doe');
  });

  it('does not say the name could not be loaded when only a later refresh failed', async () => {
    getUsername.mockResolvedValueOnce({ username: 'jane' });
    const { client } = renderPage();
    await flush();
    getUsername.mockRejectedValue(new Error('Network Error'));
    await act(() => client.refetchQueries({ queryKey: ['username'] }));
    expect(getUsername).toHaveBeenCalledTimes(2);
    await flush();
    expect(client.getQueryState(['username'])?.status).toBe('error');
    expect(box().value).toBe('jane');
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
  });

  it('says a new username applies only to targeted sites made after the change', () => {
    getUsername.mockResolvedValue({ username: null });
    renderPage();
    expect(screen.getByText(/portfolio keeps the\s+address it was first made with/)).toBeInTheDocument();
    expect(screen.getByText(/3-50 characters/)).toBeInTheDocument();
  });
});
