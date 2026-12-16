import { expect, it, vi } from 'vitest';
import axios, { type AxiosAdapter } from 'axios';

// List requests have a time limit, so that one that hangs does not hold the page's polling up.
const seen: (number | undefined)[] = [];

async function client() {
  // Node's own half-made localStorage gets in the way.
  vi.stubGlobal('localStorage', { getItem: () => null });
  const adapter: AxiosAdapter = async (config) => {
    seen.push(config.timeout);
    return { data: [], status: 200, statusText: 'OK', headers: {}, config };
  };
  axios.defaults.adapter = adapter; // the client made by the module below takes it over
  return import('@/services/api');
}

it('asks for the site list with a 10 second limit', async () => {
  seen.length = 0;
  await (await client()).getSites();
  expect(seen).toEqual([10_000]);
});

it('asks for the document list with a 10 second limit', async () => {
  seen.length = 0;
  await (await client()).getDocuments();
  expect(seen).toEqual([10_000]);
});

it('asks for the profile with a 10 second limit and saves a section with a 20 second one', async () => {
  seen.length = 0;
  const api = await client();
  await api.getProfile();
  await api.saveProfileSection('basics', {}, {});
  expect(seen).toEqual([10_000, 20_000]);
});
