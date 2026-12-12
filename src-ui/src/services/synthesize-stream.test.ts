import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { synthesizeProfile } from '@/services/api';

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

async function run(response: Response) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  const events: [string, unknown][] = [];
  const errors: string[] = [];
  synthesizeProfile({ provider: 'anthropic' }, (e, p) => events.push([e, p]), (m) => errors.push(m));
  await vi.waitFor(() => expect(events.length + errors.length).toBeGreaterThan(0));
  await new Promise((r) => setTimeout(r, 10));
  return { events, errors };
}

beforeEach(() => {
  // Node's own experimental localStorage can shadow jsdom's; the client only reads the token.
  vi.stubGlobal('localStorage', { getItem: () => 'token' });
});
afterEach(() => vi.unstubAllGlobals());

describe('synthesizeProfile stream', () => {
  it('sends the provider', async () => {
    const fetchMock = vi.fn().mockResolvedValue(streamResponse(['event: complete\ndata: {"profile_id": "p"}\n\n']));
    vi.stubGlobal('fetch', fetchMock);
    synthesizeProfile({ provider: 'openrouter' }, () => {}, () => {});
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ provider: 'openrouter' });
  });

  it('keeps an event whose lines arrive in different chunks, and ignores keepalives', async () => {
    const { events, errors } = await run(
      streamResponse([
        'event: status\ndata: {"message": "Synthesizing profile..."}\n\n: keepalive\n\n',
        'event: error\n',
        'data: {"message": "Synthesis failed: bad key"}\n\n',
      ])
    );
    expect(events).toEqual([
      ['status', { message: 'Synthesizing profile...' }],
      ['error', { message: 'Synthesis failed: bad key' }],
    ]);
    expect(errors).toEqual([]);
  });

  it('reports a stream that stops without complete or error', async () => {
    const { errors } = await run(streamResponse(['event: status\ndata: {"message": "Analyzing"}\n\n']));
    expect(errors).toEqual(['The connection closed before synthesis finished. Try again.']);
  });

  it('reports a refused request by its detail, or by status for a proxy page', async () => {
    let r = await run(new Response(JSON.stringify({ detail: 'Not authenticated' }), { status: 401 }));
    expect(r.errors).toEqual(['Not authenticated']);
    r = await run(new Response('<html>502 Bad Gateway</html>', { status: 502 }));
    expect(r.errors).toEqual(['Synthesis request failed (HTTP 502)']);
  });
});
