import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { getDb, getPool } from '@/db';
import { RELATED_SECTION_PATH, relatedSection } from '@/lib/related-at-venue';
import { botActor } from '@/server/bots';
import { IMPORT_RATE_LIMIT } from '@/server/import-reviews';
import { commitPage } from '@/server/pages/commit';
import { readCommit, readFiles, readHead, readText } from '@/server/pages/repo';

/**
 * Puts acceptodds' related papers on each ICLR paper's page, as the community section "Related papers at ICLR"
 * (`lib/related-at-venue.ts`): one commit per paper, by the `acceptodds-map` bot. Safe to run again: a page whose
 * section already says so commits nothing.
 *
 * The list is exported from acceptodds' database (`listing_related`, best first), with only the papers acceptodds
 * itself shows: not withdrawn or desk-rejected, as the paper nor as a related one. A JSON array of
 * `{ id, slug, related }`, by OpenReview forum id:
 *
 *   npm run pages:related -- <related.json> [--dry-run] [--limit <n>]
 */

const ACCEPTODDS = 'https://acceptodds.com/papers/';
const BOT = 'acceptodds-map';
const CONCURRENCY = 8;

const [path] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dryRun = process.argv.includes('--dry-run');
const limitAt = process.argv.indexOf('--limit');
const limit = limitAt === -1 ? Infinity : Number(process.argv[limitAt + 1]);
if (!path) throw new Error('usage: import-related-papers.ts <related.json> [--dry-run] [--limit <n>]');

interface Entry {
  id: string;
  slug: string;
  related: string[];
}

/** Each OpenReview id's paper here (its survivor, if merged): page id, title and short number. */
async function papersByOpenReview(
  ids: string[],
): Promise<Map<string, { pageId: string; title: string; shortId: number }>> {
  const { rows } = await getDb().execute<{ value: string; page_id: string; title: string; short_id: number }>(sql`
    select i.value, p.id as page_id, p.title, pg.short_id
      from paper_identifiers i
      join papers p0 on p0.id = i.paper_id
      join papers p on p.id = coalesce(p0.merged_into, p0.id)
      join pages pg on pg.id = p.id
     where i.scheme = 'openreview' and i.value = any(${sql.param(ids)}::text[])
  `);
  return new Map(rows.map((r) => [r.value, { pageId: r.page_id, title: r.title, shortId: r.short_id }]));
}

async function main() {
  const entries = (JSON.parse(readFileSync(path, 'utf8')) as Entry[]).slice(0, limit);
  const papers = await papersByOpenReview([...new Set(entries.flatMap((e) => [e.id, ...e.related]))]);
  console.log(`${entries.length} papers in ${path}, ${papers.size} of them and their related papers here`);
  const database = getDb();
  const actor = await botActor(BOT, database);
  const totals = { committed: 0, unchanged: 0, missing: 0, empty: 0, failed: 0 };

  async function one(entry: Entry): Promise<void> {
    const paper = papers.get(entry.id);
    if (!paper) return void (totals.missing += 1);
    const related = entry.related.flatMap((id) => {
      const p = papers.get(id);
      return p && p.pageId !== paper.pageId ? [p] : [];
    });
    const text = relatedSection(related, `${ACCEPTODDS}${entry.slug}`);
    if (text === null) return void (totals.empty += 1);
    const head = await readHead(database, paper.pageId);
    if (head) {
      const files = await readFiles(database, paper.pageId, (await readCommit(database, paper.pageId, head)).tree);
      if ((await readText(database, paper.pageId, files.get(RELATED_SECTION_PATH))) === text) {
        return void (totals.unchanged += 1);
      }
    }
    if (dryRun) return void (totals.committed += 1);
    const result = await commitPage(
      paper.pageId,
      head,
      actor,
      [{ path: RELATED_SECTION_PATH, content: text }],
      'Related papers at ICLR, from acceptodds',
      { database, rateLimit: IMPORT_RATE_LIMIT, evidence: [`${ACCEPTODDS}${entry.slug}`] },
    );
    if (result.status === 'committed') totals.committed += 1;
    else totals.unchanged += 1;
  }

  const queue = [...entries];
  let done = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let entry = queue.shift(); entry; entry = queue.shift()) {
        try {
          await one(entry);
        } catch (e) {
          totals.failed += 1;
          console.error(`${entry.id}: ${e instanceof Error ? e.message : e}`);
        }
        done += 1;
        if (done % 500 === 0) console.log(`${done}/${entries.length}`, totals);
      }
    }),
  );
  console.log(dryRun ? 'dry run:' : 'done:', totals);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => getPool().end());
