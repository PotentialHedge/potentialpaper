import { sql, type SQL } from 'drizzle-orm';
import { getDb, type Database } from '@/db';
import { pageHref } from '@/lib/page-hrefs';
import { fillMarkdown, fillMarkers, markdownFieldHrefs, markerHrefs, type PaperFieldValues } from '@/lib/paper-fields';
import type { SubmissionStatus } from '@/lib/submissions';
import { findPageByAddress } from './pages/kinds';
import type { Reader } from './pages/repo';
import { siteUrl } from './site';

/**
 * The fields after a link to a paper (`lib/paper-fields.ts`): looked up when a page is drawn, in one read for all of a
 * page's links, so a page with many costs what one with a few does. Pages are cached (Next, a day; the edge), so this
 * runs once per render, not per reader. When a paper's reviews or decision change, the pages showing its fields are
 * refreshed (`fieldReferrers`, from `page_current.field_refs`).
 */

/** Past this many links with fields, a page's rest show none. */
const MAX_LINKS = 500;

/**
 * A paper's newest submission, as `{ venue, status }` JSON (`Newest`): the one whose first note is newest, else the one
 * fetched last. Home rows and the fields after a link to a paper (below) read it the same way.
 */
export function newestSubmissionSql(paperId: SQL): SQL {
  return sql`(select json_build_object('venue', v.name, 'status', s.status)
      from submissions s join venues v on v.id = s.venue_id
     where s.paper_id = ${paperId}
     order by (select min(n.created_at) from submission_notes n where n.submission_id = s.id) desc nulls last,
              s.fetched_at desc
     limit 1)`;
}

/** The paper each href names, by href: its page id (the survivor, if merged). Links to anything else are left out. */
export async function resolveFieldTargets(db: Reader, hrefs: readonly string[]): Promise<Map<string, string>> {
  const origin = siteUrl();
  const byShortId = new Map<number, string[]>();
  const targets = new Map<string, string>();
  for (const href of new Set(hrefs)) {
    const target = pageHref(href, origin);
    if (!target) continue;
    if ('shortId' in target) {
      byShortId.set(target.shortId, [...(byShortId.get(target.shortId) ?? []), href]);
    } else if (target.address.kind === 'paper') {
      const page = await findPageByAddress(db, target.address);
      if (page) targets.set(href, page.id);
    }
  }
  if (byShortId.size > 0) {
    const { rows } = await db.execute<{ short_id: number; paper_id: string }>(sql`
      select pg.short_id, coalesce(p.merged_into, p.id) as paper_id
        from pages pg join papers p on p.id = pg.id
       where pg.short_id = any(${sql.param([...byShortId.keys()])}::int[])
    `);
    for (const row of rows) for (const href of byShortId.get(row.short_id) ?? []) targets.set(href, row.paper_id);
  }
  return targets;
}

/** The values of the papers the hrefs name, by href. */
export async function paperFieldValues(
  hrefs: readonly string[],
  database: Database = getDb(),
): Promise<Map<string, PaperFieldValues>> {
  const targets = await resolveFieldTargets(database, [...new Set(hrefs)].slice(0, MAX_LINKS));
  const ids = [...new Set(targets.values())];
  if (ids.length === 0) return new Map();
  const { rows } = await database.execute<{
    id: string;
    newest: { venue: string; status: SubmissionStatus | null } | null;
    score: number | null;
  }>(sql`
    select p.id, ${newestSubmissionSql(sql`p.id`)} as newest, r.mean as score
      from papers p left join paper_ratings r on r.paper_id = p.id
     where p.id = any(${sql.param(ids)}::uuid[])
  `);
  const byId = new Map(
    rows.map((r): [string, PaperFieldValues] => [
      r.id,
      { status: r.newest?.status ?? null, venue: r.newest?.venue ?? null, score: r.score },
    ]),
  );
  const values = new Map<string, PaperFieldValues>();
  for (const [href, id] of targets) {
    const found = byId.get(id);
    if (found) values.set(href, found);
  }
  return values;
}

/** The page's rendered parts with their fields filled, in one lookup. `null` and empty parts stay as they are. */
export async function fillPageFields<T extends readonly (string | null | undefined)[]>(
  htmls: T,
  database?: Database,
): Promise<{ [K in keyof T]: T[K] }> {
  const hrefs = htmls.flatMap((html) => (html ? markerHrefs(html) : []));
  if (hrefs.length === 0) return htmls;
  const values = await paperFieldValues(hrefs, database);
  return htmls.map((html) => (html ? fillMarkers(html, values) : html)) as { [K in keyof T]: T[K] };
}

/** The same for Markdown, as the agent page gives a page's parts. */
export async function fillMarkdownFields<T extends readonly (string | null | undefined)[]>(
  texts: T,
  database?: Database,
): Promise<{ [K in keyof T]: T[K] }> {
  const hrefs = texts.flatMap((text) => (text ? markdownFieldHrefs(text) : []));
  if (hrefs.length === 0) return texts;
  const values = await paperFieldValues(hrefs, database);
  const origin = siteUrl();
  const isPageLink = (href: string) => pageHref(href, origin) !== null;
  return texts.map((text) => (text ? fillMarkdown(text, values, isPageLink) : text)) as { [K in keyof T]: T[K] };
}

/** The pages that show fields of any of these papers, for refreshing when the papers' reviews or decisions change. */
export async function fieldReferrers(paperIds: readonly string[], database: Database = getDb()): Promise<string[]> {
  if (paperIds.length === 0) return [];
  const { rows } = await database.execute<{ page_id: string }>(sql`
    select page_id from page_current where field_refs && ${sql.param([...new Set(paperIds)])}::uuid[]
  `);
  return rows.map((r) => r.page_id);
}
