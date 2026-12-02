import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Fetching a PDF from its link, for the ingest service (`ingest.ts`). Links are written by anyone verified, so a
 * fetch goes only to a public `https:` address, at each hop of a redirect, never into our own network; and it is
 * polite: one request at a time per host, spaced as the host asks (arXiv: one every three seconds for bulk use),
 * with a User-Agent naming only the site.
 */

const USER_AGENT = 'potentialpaper-ingest/1 (+https://potentialpaper.com)';
/** Far larger than a paper; a link to anything bigger is not one. */
export const MAX_LINK_BYTES = 200 * 1024 * 1024;
const MAX_REDIRECTS = 5;

/** The wait between two requests to a host. Our own store of uploads needs none. */
const HOST_GAP_MS: Record<string, number> = {
  'arxiv.org': 3000,
  'export.arxiv.org': 3000,
  'openreview.net': 2000,
  'api.openreview.net': 2000,
};
const DEFAULT_GAP_MS = 1000;
const OWN_HOSTS = new Set(
  [process.env.PDF_BASE_URL ?? 'https://pdfs.potentialhedge.com'].map((base) => URL.parse(base)?.hostname),
);

const nextAt = new Map<string, number>();

/** Waits for this host's turn, and books the next one. */
export async function politely(host: string): Promise<void> {
  const gap = OWN_HOSTS.has(host) ? 0 : (HOST_GAP_MS[host.replace(/^www\./, '')] ?? DEFAULT_GAP_MS);
  const now = Date.now();
  const at = Math.max(now, nextAt.get(host) ?? 0);
  nextAt.set(host, at + gap);
  if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
}

/** Addresses that are not the public internet: loopback, private, link-local, shared, multicast and reserved. */
const NOT_PUBLIC = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const)
  NOT_PUBLIC.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['64:ff9b::', 96],
] as const)
  NOT_PUBLIC.addSubnet(net, prefix, 'ipv6');

/** Whether an IP address is on the public internet. */
export function isPublicAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return isPublicAddress(mapped);
  const family = isIP(address);
  if (family === 0) return false;
  return !NOT_PUBLIC.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** A link that is wrong rather than unlucky: not tried again in this run. */
class Refused extends Error {}

async function checkPublic(host: string): Promise<void> {
  const bare = host.replace(/^\[|\]$/g, '');
  const addresses = isIP(bare) ? [{ address: bare }] : await lookup(bare, { all: true });
  if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) {
    throw new Refused(`${host} is not a public address`);
  }
}

class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** One GET of `url` to `path`, following redirects to public `https:` addresses only. */
async function getOnce(url: string, path: string): Promise<void> {
  let address = URL.parse(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!address || address.protocol !== 'https:') throw new Refused(`${url}: only https links are fetched`);
    await checkPublic(address.hostname);
    await politely(address.hostname);
    const res = await fetch(address, {
      redirect: 'manual',
      signal: AbortSignal.timeout(120_000),
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/pdf, */*;q=0.5' },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.has('location')) {
      await res.body?.cancel();
      address = URL.parse(res.headers.get('location')!, address);
      continue;
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new HttpError(`GET ${address.href}: HTTP ${res.status}`, res.status);
    }
    const length = Number(res.headers.get('content-length') ?? 0);
    if (length > MAX_LINK_BYTES) {
      await res.body.cancel();
      throw new Refused(`${address.href}: larger than ${MAX_LINK_BYTES / 1024 / 1024} MB`);
    }
    let size = 0;
    const capped = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        done(size > MAX_LINK_BYTES ? new Error(`larger than ${MAX_LINK_BYTES / 1024 / 1024} MB`) : null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body as import('node:stream/web').ReadableStream),
      capped,
      createWriteStream(path),
    );
    return;
  }
  throw new Refused(`${url}: too many redirects`);
}

/**
 * Downloads a PDF's link to `path`: a few tries for a flaky network or a busy host, none for an answer that says
 * the link is wrong (a 4xx other than 429).
 */
export async function downloadLink(url: string, path: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await getOnce(url, path);
      return;
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 0;
      if (attempt === 3 || err instanceof Refused || (status >= 400 && status < 500 && status !== 429)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 2 ** attempt * 1000));
    }
  }
}

/** A file's SHA-256 and size, read as a stream. */
export async function hashFile(path: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

/** Whether a file starts as a PDF does: `%PDF-` in its first kilobyte. */
export async function looksLikePdf(path: string): Promise<boolean> {
  for await (const chunk of createReadStream(path, { start: 0, end: 1023 }) as AsyncIterable<Buffer>) {
    return chunk.includes('%PDF-');
  }
  return false;
}
