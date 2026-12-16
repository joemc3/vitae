import { expect, it, vi } from 'vitest';
import axios, { type AxiosAdapter } from 'axios';

// The list request has a time limit, so that one that hangs does not hold the page's polling up.
it('asks for the site list with a 10 second limit', async () => {
  // Node's own half-made localStorage gets in the way.
  vi.stubGlobal('localStorage', { getItem: () => null });
  const seen: (number | undefined)[] = [];
  const adapter: AxiosAdapter = async (config) => {
    seen.push(config.timeout);
    return { data: [], status: 200, statusText: 'OK', headers: {}, config };
  };
  axios.defaults.adapter = adapter; // the client made by the module below takes it over
  const { getSites } = await import('@/services/api');
  await getSites();
  expect(seen).toEqual([10_000]);
});
