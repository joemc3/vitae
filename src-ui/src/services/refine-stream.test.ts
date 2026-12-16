import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { refineProfile } from '@/services/api';

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function run(response: Response | Error) {
  vi.stubGlobal('fetch', response instanceof Error ? vi.fn().mockRejectedValue(response) : vi.fn().mockResolvedValue(response));
  const events: [string, unknown][] = [];
  const errors: string[] = [];
  refineProfile({ provider: 'anthropic', instruction: 'Shorten it' }, (e, p) => events.push([e, p]), (m) => errors.push(m));
  await vi.waitFor(() => expect(events.length + errors.length).toBeGreaterThan(0));
  await new Promise((r) => setTimeout(r, 10));
  return { events, errors };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => 'token' });
});
afterEach(() => vi.unstubAllGlobals());

describe('refineProfile stream', () => {
  it('posts the provider and the instruction to the refine address', async () => {
    const fetchMock = vi.fn().mockResolvedValue(streamResponse(['event: proposal\ndata: {"base": {}, "sections": {}, "note": null}\n\n']));
    vi.stubGlobal('fetch', fetchMock);
    refineProfile({ provider: 'openrouter', instruction: 'Shorten it' }, () => {}, () => {});
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][0]).toBe('/api/profile/refine');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ provider: 'openrouter', instruction: 'Shorten it' });
  });

  it('reads status and proposal, ignoring keepalives and a split event', async () => {
    const { events, errors } = await run(
      streamResponse([
        'event: status\ndata: {"message": "Asking"}\n\n: keepalive\n\nevent: proposal\n',
        'data: {"base": {}, "sections": {"awards": []}, "note": "none"}\n\n',
      ])
    );
    expect(events).toEqual([
      ['status', { message: 'Asking' }],
      ['proposal', { base: {}, sections: { awards: [] }, note: 'none' }],
    ]);
    expect(errors).toEqual([]);
  });

  it('says a stream that just ends was cut off, and that nothing was changed', async () => {
    const { errors } = await run(streamResponse(['event: status\ndata: {"message": "Asking"}\n\n']));
    expect(errors).toEqual(['The connection closed before the proposal came. Nothing was changed.']);
  });

  it('gives the refusal in the server\'s words, or a sentence for a proxy page or a lost connection', async () => {
    let r = await run(new Response(JSON.stringify({ detail: 'Write what should change.' }), { status: 422 }));
    expect(r.errors).toEqual(['Write what should change.']);
    r = await run(new Response('<html>502 Bad Gateway</html>', { status: 502 }));
    expect(r.errors).toEqual(['The request failed (HTTP 502). Nothing was changed.']);
    r = await run(new TypeError('Failed to fetch'));
    expect(r.errors).toEqual(['The connection to the server was lost. Nothing was changed.']);
  });
});
