import { revalidatePath } from 'next/cache';
import { isInternalRequest, MAX_REVALIDATE_PATHS as MAX_PATHS } from '@/server/internal';
import { warmSoon } from '@/server/pages/warm';

export const dynamic = 'force-dynamic';

/**
 * A page's address, of any kind (`lib/kinds.ts`, `pagePath`): a path, without a query or a fragment. The worker refreshes
 * the pages a commit links to (`page-links.ts`), people's and categories' as well as papers'.
 */
const PAGE_PATH = /^\/[^?#\s]{0,1000}$/;
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Revalidates pages for a process outside Next (`server/internal.ts`): the SSH server after a push, the worker after
 * it indexes a commit's links, and scripts that commit. `revalidatePath` only works inside a Next request, so they
 * ask here.
 */
export async function POST(req: Request) {
  if (!isInternalRequest(req)) return new Response('Not found\n', { status: 404, headers: NO_STORE });
  const body = (await req.json().catch(() => null)) as { paths?: unknown } | null;
  const paths = body?.paths;
  if (
    !Array.isArray(paths) ||
    paths.length === 0 ||
    paths.length > MAX_PATHS ||
    !paths.every((p) => typeof p === 'string' && PAGE_PATH.test(p))
  ) {
    return Response.json({ error: `paths: 1 to ${MAX_PATHS} page paths` }, { status: 400, headers: NO_STORE });
  }
  for (const path of paths) revalidatePath(path);
  warmSoon(paths);
  return Response.json({ status: 'ok' }, { headers: NO_STORE });
}
