import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import axios, { AxiosError, type AxiosAdapter } from 'axios';

// One page, one person: whatever an old page still does must not happen in the next one's name.
const A = 'token-of-a';
const B = 'token-of-b';
let stored: string | null;
let sent: string[];
let refuse = false;
const replace = vi.fn();
const reload = vi.fn();
let pageshow: (event: { persisted: boolean }) => void;

async function freshPage() {
  vi.resetModules();
  const adapter: AxiosAdapter = async (config) => {
    sent.push(`${config.url} ${config.headers.Authorization ?? 'nobody'}`);
    const response = { data: [], status: refuse ? 401 : 200, statusText: '', headers: {}, config };
    if (refuse) throw new AxiosError('refused', undefined, config, null, response);
    return response;
  };
  axios.defaults.adapter = adapter;
  return import('@/services/api');
}

beforeEach(() => {
  stored = A;
  sent = [];
  refuse = false;
  replace.mockReset();
  reload.mockReset();
  vi.stubGlobal('localStorage', {
    getItem: () => stored,
    setItem: (_: string, value: string) => (stored = value),
    removeItem: () => (stored = null),
  });
  vi.stubGlobal('window', { location: { replace, reload }, addEventListener: (_: string, f: typeof pageshow) => (pageshow = f) });
});
afterEach(() => vi.unstubAllGlobals());

it('sends nothing more from a page whose person signed out, and opens a new page', async () => {
  const api = await freshPage();
  await api.getSites();
  api.changePerson(null);
  expect(replace).toHaveBeenCalledWith('/login');
  // The rest of a batch, while the browser is still on its way; and after the next sign-in.
  await expect(api.uploadDocuments([])).rejects.toThrow();
  stored = B;
  await expect(api.uploadDocuments([])).rejects.toThrow();
  expect(() => api.synthesizeProfile({ provider: 'x' }, () => {}, () => {})).toThrow();
  expect(sent).toEqual([`/api/sites Bearer ${A}`]);
  expect(reload).not.toHaveBeenCalled();
});

it('starts again when another tab has signed somebody else in', async () => {
  const api = await freshPage();
  await api.getSites();
  stored = B;
  await expect(api.getSites()).rejects.toThrow();
  expect(sent).toEqual([`/api/sites Bearer ${A}`]);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('signs in whoever fills in the form, also when another tab has signed somebody in since', async () => {
  stored = null;
  const api = await freshPage();
  await api.getPublicConfig();
  stored = A;
  await api.login({ email: 'b@example.com', password: 'x' });
  await api.register({ email: 'b@example.com', password: 'x' });
  expect(sent).toEqual(['/api/config nobody', '/api/auth/login nobody', '/api/auth/register nobody']);
  expect(reload).not.toHaveBeenCalled();
});

it('does not sign out the person who signed in on another tab since', async () => {
  const api = await freshPage();
  await api.getSites();
  stored = B;
  api.changePerson(null); // Log out, or a late 401, on the old tab
  expect(stored).toBe(B);
  expect(replace).toHaveBeenCalledWith('/login');
});

it('starts again when Back brings an old page out of memory, not for the same person', async () => {
  const api = await freshPage();
  await api.getSites();
  pageshow({ persisted: true });
  expect(reload).not.toHaveBeenCalled();
  stored = B;
  pageshow({ persisted: false });
  expect(reload).not.toHaveBeenCalled();
  pageshow({ persisted: true });
  expect(reload).toHaveBeenCalledTimes(1);

  // Left by signing in, and signed out again since: the token is the same as at the start.
  stored = null;
  const form = await freshPage();
  await form.getSites();
  form.changePerson(A);
  stored = null;
  pageshow({ persisted: true });
  expect(reload).toHaveBeenCalledTimes(2);
});

it('goes on for the same person who signed in again elsewhere, and signs them out at once', async () => {
  const token = (sub: string, exp: number) => `h.${btoa(JSON.stringify({ sub, exp })).replace(/=/g, '')}.s`;
  stored = token('jane', 1);
  const api = await freshPage();
  await api.getSites();
  stored = token('jane', 2);
  await api.getSites();
  expect(sent[1]).toBe(`/api/sites Bearer ${token('jane', 2)}`);
  pageshow({ persisted: true });
  expect(reload).not.toHaveBeenCalled();
  api.changePerson(null);
  expect(stored).toBeNull();

  stored = token('jane', 1);
  const other = await freshPage();
  await other.getSites();
  stored = token('john', 2);
  await expect(other.getSites()).rejects.toThrow();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('opens the app as the person who signed in', async () => {
  stored = null;
  const api = await freshPage();
  api.changePerson(B);
  expect(stored).toBe(B);
  expect(replace).toHaveBeenCalledWith('/app');
});

it('signs out on a 401, but not for a wrong password', async () => {
  refuse = true;
  stored = null;
  let api = await freshPage();
  await expect(api.login({ email: 'jane@example.com', password: 'x' })).rejects.toThrow();
  expect(replace).not.toHaveBeenCalled();

  stored = A;
  api = await freshPage();
  await expect(api.getSites()).rejects.toThrow();
  expect(stored).toBeNull();
  expect(replace).toHaveBeenCalledWith('/login');
});
