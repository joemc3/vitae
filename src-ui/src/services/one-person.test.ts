import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import axios, { AxiosError, type AxiosAdapter } from 'axios';

// One page, one person: whatever an old page still does must not happen in the next one's name.
const A = 'token-of-a';
const B = 'token-of-b';
let stored: string | null;
let sent: string[];
let refuse = false;
// Holds every answer back until it is opened.
let gate: Promise<void> | null = null;
// Decides an answer where a test needs more than all-or-nothing; `config` is what was sent.
let answer: ((config: { url?: string; headers: { Authorization?: unknown }; data?: unknown }) => number) | null = null;
const replace = vi.fn();
const reload = vi.fn();
let pageshow: (event: { persisted: boolean }) => void;

async function freshPage() {
  vi.resetModules();
  const adapter: AxiosAdapter = async (config) => {
    sent.push(`${config.url} ${config.headers.Authorization ?? 'nobody'}`);
    if (gate) await gate;
    const status = answer ? answer(config) : refuse ? 401 : 200;
    const response = { data: [], status, statusText: '', headers: {}, config };
    if (status === 401) throw new AxiosError('refused', undefined, config, null, response);
    return response;
  };
  axios.defaults.adapter = adapter;
  return import('@/services/api');
}

beforeEach(() => {
  stored = A;
  sent = [];
  refuse = false;
  answer = null;
  gate = null;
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
  api.changePerson(null); // Log out on the old tab
  expect(stored).toBe(B);
  // The sign-in page is told not to open the app for B's token.
  expect(replace).toHaveBeenCalledWith('/login?elsewhere=1');
});

it('logs out as before when nobody else has signed in', async () => {
  const api = await freshPage();
  await api.getSites();
  api.changePerson(null);
  expect(stored).toBeNull();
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

const token = (sub: string, exp: number) => `h.${btoa(JSON.stringify({ sub, exp })).replace(/=/g, '')}.s`;

// The same person signs in again on another tab while a request is on its way and is refused.
it('sends a request once more with the newer token of the same person, and signs nobody out', async () => {
  stored = token('jane', 1);
  const newer = token('jane', 2);
  const api = await freshPage();
  await api.getSites();
  answer = (config) => {
    if (config.headers.Authorization === `Bearer ${token('jane', 1)}`) {
      stored = newer; // signed in again elsewhere meanwhile
      return 401;
    }
    return 200;
  };
  await expect(api.getSites()).resolves.toEqual([]);
  expect(sent.slice(1)).toEqual([`/api/sites Bearer ${token('jane', 1)}`, `/api/sites Bearer ${newer}`]);
  expect(stored).toBe(newer);
  expect(replace).not.toHaveBeenCalled();
});

it('sends a file upload again whole', async () => {
  stored = token('jane', 1);
  const api = await freshPage();
  await api.getSites();
  const bodies: unknown[] = [];
  answer = (config) => {
    bodies.push(config.data);
    if (config.headers.Authorization === `Bearer ${token('jane', 1)}`) {
      stored = token('jane', 2);
      return 401;
    }
    return 200;
  };
  await api.uploadDocuments([new File(['x'], 'cv.txt')]);
  expect(bodies).toHaveLength(2);
  for (const body of bodies) expect((body as FormData).getAll('files')).toHaveLength(1);
  expect(replace).not.toHaveBeenCalled();
});

it('sends once more at most: a newer token that is refused too signs the person out', async () => {
  stored = token('jane', 1);
  const api = await freshPage();
  await api.getSites();
  answer = () => {
    stored = token('jane', Date.now());
    return 401;
  };
  await expect(api.getSites()).rejects.toThrow();
  expect(sent).toHaveLength(3);
  expect(stored).toBeNull();
  expect(replace).toHaveBeenCalledWith('/login');
});

it('does not resend in the name of another person: the page starts again as them', async () => {
  stored = token('jane', 1);
  const api = await freshPage();
  await api.getSites();
  answer = () => {
    stored = token('john', 1);
    return 401;
  };
  await expect(api.getSites()).rejects.toThrow();
  expect(sent).toHaveLength(2);
  expect(stored).toBe(token('john', 1));
  expect(replace).toHaveBeenCalledWith('/login');
});

it('goes to the sign-in page when nothing is stored any more', async () => {
  stored = token('jane', 1);
  const api = await freshPage();
  await api.getSites();
  answer = () => {
    stored = null;
    return 401;
  };
  await expect(api.getSites()).rejects.toThrow();
  expect(sent).toHaveLength(2);
  expect(replace).toHaveBeenCalledWith('/login');
});

// The sign-in form is done and the browser is loading /app when the old check is refused.
async function refusedAfterSignIn(signedIn: string) {
  stored = token('jane', 1);
  const api = await freshPage();
  await api.getSites();
  let open: () => void = () => {};
  gate = new Promise((r) => (open = r));
  answer = () => 401;
  const old = api.getSites().catch(() => {});
  await new Promise((r) => setTimeout(r, 0)); // the request is out
  api.changePerson(signedIn);
  open();
  await old;
}

it('does not undo the sign-in just made when the same person\'s old request is refused late', async () => {
  const mine = token('jane', 2);
  await refusedAfterSignIn(mine);
  expect(stored).toBe(mine);
  expect(replace).toHaveBeenCalledTimes(1);
  expect(replace).toHaveBeenLastCalledWith('/app');
});

it('does not undo the sign-in of somebody else either', async () => {
  const theirs = token('john', 2);
  await refusedAfterSignIn(theirs);
  expect(stored).toBe(theirs);
  expect(replace).toHaveBeenCalledTimes(1);
  expect(replace).toHaveBeenLastCalledWith('/app');
});
