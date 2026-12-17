import { and, eq, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { getDb } from '@/db';
import { pages, paperIdentifiers } from '@/db/schema';
import { type PageAddress, type PageKind, pagePath } from '@/lib/kinds';
import { paperPath, type PaperId } from '@/lib/paper-ids';
import { revalidateInApp } from '../internal';
import { purgeEdge } from './edge-purge';
import { warmSoon } from './warm';
import type { Reader } from './repo';

/**
 * After a commit, makes the paper's pages show it: Next renders them again on their next request, and
 * Cloudflare drops its copies (`edge-purge.ts`). Never fails the commit, which
 * has happened by now.
 *
 * `revalidatePath` only works inside a Next request. Outside one (the SSH server, scripts) the app is asked to
 * do it (`revalidateInApp`), when `APP_INTERNAL_URL` says where it is; tests have none. Inside one, it must be called
 * before the route answers or in `after`: Next applies a route's revalidations when its handler returns, and drops,
 * silently, any made while the response body streams (a git push over HTTP, `git/http.ts`).
 */
export async function refreshPaperPages(identifiers: readonly PaperId[]): Promise<void> {
  await refreshPaths(await paperPaths(getDb(), identifiers));
}

/**
 * A paper's addresses: each identifier's, whose route renders it, and its short one, `/s/<n>`, where it is shown and
 * the edge keeps it.
 */
async function paperPaths(db: Reader, identifiers: readonly PaperId[]): Promise<string[]> {
  const paths = identifiers.map(paperPath);
  const [first] = identifiers;
  if (!first) return paths;
  const rows = await db
    .select({ shortId: pages.shortId })
    .from(paperIdentifiers)
    .innerJoin(pages, eq(pages.id, paperIdentifiers.paperId))
    .where(and(eq(paperIdentifiers.scheme, first.scheme), eq(paperIdentifiers.value, first.value)));
  return [...paths, ...rows.map((row) => `/s/${row.shortId}`)];
}

/** The same for a page of any kind: a paper's at each of its addresses, any other at its address. */
export async function refreshPages(address: PageAddress, identifiers: readonly PaperId[] = []): Promise<void> {
  await refreshPaths(address.kind === 'paper' ? await paperPaths(getDb(), identifiers) : [pagePath(address)]);
}

/**
 * The same for pages by id, of any kind: what a commit elsewhere changed, such as the links to them. Their paths are
 * read in one query. `warm: false` leaves them to be rendered when next asked for, for refreshes that touch many pages
 * nobody may read soon (`server/paper-fields.ts`).
 */
export async function refreshPageIds(
  db: Reader,
  ids: Iterable<string>,
  { warm = true }: { warm?: boolean } = {},
): Promise<void> {
  const list = [...new Set(ids)];
  if (list.length === 0) return;
  const { rows } = await db.execute<{ kind: PageKind; key: string; short_id: number; identifiers: PaperId[] | null }>(
    sql`select pg.kind, pg.key, pg.short_id,
               (select json_agg(json_build_object('scheme', i.scheme, 'value', i.value))
                  from paper_identifiers i where i.paper_id = pg.id) as identifiers
          from pages pg where pg.id = any(${sql.param(list)}::uuid[])`,
  );
  const paths = rows.flatMap((row) =>
    row.kind === 'paper'
      ? [...(row.identifiers ?? []).map(paperPath), `/s/${row.short_id}`]
      : [pagePath({ kind: row.kind, key: row.key } as PageAddress)],
  );
  if (paths.length > 0) await refreshPaths(paths, warm);
}

async function refreshPaths(paths: readonly string[], warm = true): Promise<void> {
  const outside: string[] = [];
  for (const path of paths) {
    try {
      revalidatePath(path);
    } catch {
      outside.push(path);
    }
  }
  if (outside.length) await revalidateInApp(outside);
  else if (warm) warmSoon(paths);
  purgeEdge(paths);
}
