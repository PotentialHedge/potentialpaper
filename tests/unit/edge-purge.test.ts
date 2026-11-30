import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushEdgePurge, purgeEdge } from '@/server/pages/edge-purge';

describe('purgeEdge', () => {
  // An hour apart, so no test waits out the one before's last call.
  let clock = Date.UTC(2026, 0, 1);
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime((clock += 3_600_000));
    vi.stubEnv('CLOUDFLARE_PURGE_TOKEN', 'token');
    vi.stubEnv('CLOUDFLARE_ZONE_ID', 'zone');
    vi.stubEnv('APP_URL', 'https://potentialpaper.com');
  });

  afterEach(async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => new Response('{"success":true}')),
    );
    await flushEdgePurge();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function answering(...statuses: number[]) {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('{}', { status: statuses.shift() ?? 200 }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }
  const bodies = (fetchMock: ReturnType<typeof answering>) =>
    fetchMock.mock.calls.map(([, init]) => JSON.parse(init?.body as string));

  it('purges a short address by prefix, so its ?ref= copies go too, and other pages by URL, 30 a call', async () => {
    const fetchMock = answering();
    const shorts = Array.from({ length: 31 }, (_, i) => `/s/${i + 1}`);
    purgeEdge([...shorts, '/openreview/abc']);
    await flushEdgePurge();
    expect(bodies(fetchMock)).toEqual([
      { prefixes: shorts.slice(0, 30).map((p) => `potentialpaper.com${p}`) },
      { files: ['https://potentialpaper.com/openreview/abc'] },
      { prefixes: ['potentialpaper.com/s/31'] },
    ]);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.cloudflare.com/client/v4/zones/zone/purge_cache');
  });

  it('sends at once after a quiet spell, then gathers what comes in into one call each interval', async () => {
    const fetchMock = answering();
    purgeEdge(['/s/9']);
    await vi.advanceTimersByTimeAsync(0);
    expect(bodies(fetchMock)).toEqual([{ prefixes: ['potentialpaper.com/s/9'] }]);
    purgeEdge(['/s/1']);
    purgeEdge(['/s/2', '/s/1']);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bodies(fetchMock).slice(1)).toEqual([{ prefixes: ['potentialpaper.com/s/1', 'potentialpaper.com/s/2'] }]);
  });

  it('keeps the paths when Cloudflare answers 429, and tries again later', async () => {
    const fetchMock = answering(429);
    purgeEdge(['/s/7']);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bodies(fetchMock)).toEqual([
      { prefixes: ['potentialpaper.com/s/7'] },
      { prefixes: ['potentialpaper.com/s/7'] },
    ]);
  });

  it('does nothing without a token', async () => {
    vi.stubEnv('CLOUDFLARE_PURGE_TOKEN', '');
    const fetchMock = answering();
    purgeEdge(['/s/1']);
    await flushEdgePurge();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
