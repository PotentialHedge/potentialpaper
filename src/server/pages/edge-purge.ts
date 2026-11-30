import { siteUrl } from '../site';

/** Paths the edge keeps by path alone, query strings dropped (Cloudflare's cache rule for `/s/`). */
const SHORT_PATH = /^\/s\/\d{1,12}$/;
/** What one purge call may name, of files or of prefixes. */
const PER_CALL = 30;
/**
 * At most one purge call this often, per process. Cloudflare's Free plan allows a few prefix purges a minute, and
 * the imports commit a page every few seconds; a purge each answered 429 hundreds of times an hour, and the pages
 * stayed stale at the edge. The app, the worker and ingest each send their own.
 */
const INTERVAL_MS = 30_000;
/** The longest wait after Cloudflare answers 429 or fails, doubling from `INTERVAL_MS`. */
const MAX_BACKOFF_MS = 10 * 60_000;

/**
 * What is waiting to be purged, prefixes (`host/s/<n>`) and files (whole URLs) each once, and when the last call went.
 * On `globalThis`, as Next may load this module more than once in a process, and one queue keeps it to one call.
 */
interface Queue {
  prefixes: Set<string>;
  files: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
  sending: boolean;
  lastSent: number;
  backoff: number;
}
const queue: Queue = ((globalThis as { __edgePurgeQueue?: Queue }).__edgePurgeQueue ??= {
  prefixes: new Set(),
  files: new Set(),
  timer: null,
  sending: false,
  lastSent: 0,
  backoff: 0,
});

/**
 * Drops pages from Cloudflare's cache, when production has a purge token (`CLOUDFLARE_PURGE_TOKEN`, cache purge on this
 * zone only). A paper's page at its short address is kept under its path alone, so `?ref=acceptodds` and the rest share
 * it, and a purge by URL doesn't reach that key: it is purged by prefix, which also drops the pages whose numbers
 * start with its own (`/s/1997` takes `/s/19970` with it), a render each, no harm.
 *
 * The paths wait, gathered, for this process's next purge call (`INTERVAL_MS`), so it returns at once; a page refreshed
 * twice meanwhile is purged once. The timer holds a script open until the call is sent. Never throws.
 */
export function purgeEdge(paths: readonly string[]): void {
  if (!process.env.CLOUDFLARE_PURGE_TOKEN || !process.env.CLOUDFLARE_ZONE_ID || paths.length === 0) return;
  const site = siteUrl();
  const host = new URL(site).host;
  for (const path of paths) {
    if (SHORT_PATH.test(path)) queue.prefixes.add(`${host}${path}`);
    else queue.files.add(`${site}${path}`);
  }
  schedule();
}

/** Sends everything waiting now, a call after another, until Cloudflare refuses one: for tests and scripts. */
export async function flushEdgePurge(): Promise<void> {
  if (queue.timer) clearTimeout(queue.timer);
  queue.timer = null;
  while (size() > 0 && (await send()));
  schedule();
}

function size(): number {
  return queue.prefixes.size + queue.files.size;
}

function schedule(): void {
  if (queue.timer || queue.sending || size() === 0) return;
  const wait = Math.max(0, queue.lastSent + (queue.backoff || INTERVAL_MS) - Date.now());
  queue.timer = setTimeout(() => {
    queue.timer = null;
    void send().finally(schedule);
  }, wait);
}

/** One call for up to `PER_CALL` prefixes, and one for up to `PER_CALL` files; false when one is to be tried again. */
async function send(): Promise<boolean> {
  queue.sending = true;
  queue.lastSent = Date.now();
  let ok = true;
  try {
    for (const kind of ['prefixes', 'files'] as const) {
      const list = [...queue[kind]].slice(0, PER_CALL);
      if (list.length === 0) continue;
      for (const item of list) queue[kind].delete(item);
      if ((await post({ [kind]: list })) === 'retry') {
        for (const item of list) queue[kind].add(item);
        ok = false;
      }
    }
  } finally {
    queue.sending = false;
  }
  if (ok) queue.backoff = 0;
  else {
    queue.backoff = Math.min(MAX_BACKOFF_MS, queue.backoff ? queue.backoff * 2 : INTERVAL_MS * 2);
    console.error(`edge purge: refused for now; ${size()} paths wait ${queue.backoff / 1000} s`);
  }
  return ok;
}

/** 'retry' when it may go through later (429, 5xx, no answer); a refusal for its content is logged and dropped. */
async function post(body: Record<string, string[]>): Promise<'done' | 'retry'> {
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/zones/${process.env.CLOUDFLARE_ZONE_ID}/purge_cache`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_PURGE_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (res.ok) return 'done';
    if (res.status === 429 || res.status >= 500) return 'retry';
    console.error('edge purge', res.status, (await res.text()).slice(0, 200));
    return 'done';
  } catch (err) {
    console.error('edge purge', err instanceof Error ? err.message : err);
    return 'retry';
  }
}
