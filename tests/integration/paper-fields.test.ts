import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/db';
import { pageCurrent, pages } from '@/db/schema';
import { ensureBot } from '@/server/bots';
import { commitPage } from '@/server/pages/commit';
import { fieldReferrers, fillMarkdownFields, fillPageFields } from '@/server/paper-fields';
import { rebuildPaperRatings } from '@/server/paper-ratings';
import { savePaper } from '@/server/papers';
import { closePool, resetDatabase } from './helpers';

/**
 * Fields after a link to a paper (`lib/paper-fields.ts`): stored as a marker at commit, with the papers they name in
 * `page_current.field_refs`, and filled with the linked paper's values when the page is drawn.
 */

beforeEach(resetDatabase);
afterAll(closePool);

const FORMS = {
  Official_Review: {
    label: 'Official review',
    summary: ['rating'],
    fields: [{ key: 'rating', type: 'score', label: 'Rating', min: 1, max: 10 }],
  },
};

let n = 0;
async function paper(title: string): Promise<{ id: string; shortId: number }> {
  const id = await savePaper({
    title,
    authors: ['Ada Lovelace'],
    abstract: null,
    identifiers: [{ scheme: 'openreview', value: `paper${++n}` }],
    source: 'openreview',
    metadataLicense: 'CC0-1.0',
    abstractLicense: null,
  });
  const [row] = await getDb().select({ shortId: pages.shortId }).from(pages).where(eq(pages.id, id));
  return { id, shortId: row.shortId };
}

/** A submission to ICLR 2027 with `status` and reviews rating it `ratings`. */
async function submitted(paperId: string, status: string, ratings: number[]) {
  await getDb().execute(sql`
    insert into venues (id, name, forms) values ('openreview:ICLR.cc/2027/Conference', 'ICLR 2027', ${JSON.stringify(FORMS)}::jsonb)
    on conflict do nothing`);
  const { rows } = await getDb().execute<{ id: string }>(sql`
    insert into submissions (paper_id, venue_id, external_id, status, fetched_at)
    values (${paperId}, 'openreview:ICLR.cc/2027/Conference', ${`s${++n}`}, ${status}, now()) returning id`);
  for (const [i, rating] of ratings.entries()) {
    await getDb().execute(sql`
      insert into submission_notes (submission_id, external_id, kind, invitation, signature, content, license, created_at)
      values (${rows[0].id}, ${`n${++n}`}, 'review', 'Official_Review', ${`Reviewer ${i}`},
              ${JSON.stringify({ rating })}::jsonb, 'CC BY 4.0', now())`);
  }
  await rebuildPaperRatings();
}

async function writeSection(pageId: string, text: string) {
  const actor = await ensureBot('fields-bot');
  const result = await commitPage(pageId, null, actor, [{ path: 'community/10-related.md', content: text }], 'Related');
  expect(result.status).toBe('committed');
  const [row] = await getDb().select().from(pageCurrent).where(eq(pageCurrent.pageId, pageId));
  return row;
}

describe('paper fields', () => {
  it("shows a linked paper's status, venue and score as it stands when the page is drawn", async () => {
    const page = await paper('The page');
    const accepted = await paper('Accepted paper');
    const pending = await paper('Pending paper');
    await submitted(accepted.id, 'accepted', [6, 8]);
    const row = await writeSection(
      page.id,
      `# Related\n\n- [Accepted paper](/s/${accepted.shortId}){status, venue, score}\n` +
        `- [Pending paper](/s/${pending.shortId}){status}\n- [Self](/s/${page.shortId}){status}\n` +
        `- [Elsewhere](https://example.org){status}\n`,
    );
    // Stored without values: a marker, and the papers it names, not the page itself.
    expect(row.communityHtml).not.toContain('(Accepted');
    expect(row.communityHtml).toContain(
      `<span data-paper-fields="status,venue,score" data-href="/s/${accepted.shortId}">`,
    );
    expect(row.communityHtml).toContain('Elsewhere</a>{status}');
    expect([...(row.fieldRefs ?? [])].sort()).toEqual([accepted.id, pending.id].sort());

    const [html] = await fillPageFields([row.communityHtml] as const);
    expect(html).toContain('Accepted paper</a> <span class="paper-fields">(Accepted, ICLR 2027, score 7.0)</span>');
    // A paper with no submission has nothing to show, so nothing is shown.
    expect(html).toContain('Pending paper</a></li>');

    // Its decision comes in: the page names it among the pages to refresh, and shows it.
    await submitted(pending.id, 'rejected', []);
    expect(await fieldReferrers([pending.id])).toEqual([page.id]);
    const [again] = await fillPageFields([row.communityHtml] as const);
    expect(again).toContain('Pending paper</a> <span class="paper-fields">(Rejected)</span>');

    // As an agent reads the page.
    const [markdown] = await fillMarkdownFields([row.communityMarkdown] as const);
    expect(markdown).toContain(`- [Accepted paper](/s/${accepted.shortId}) (Accepted, ICLR 2027, score 7.0)\n`);
    expect(markdown).toContain(`- [Pending paper](/s/${pending.shortId}) (Rejected)\n`);
    expect(markdown).toContain('- [Elsewhere](https://example.org){status}\n');
  });

  it('names no papers for a page without fields', async () => {
    const page = await paper('The page');
    const other = await paper('Other');
    const row = await writeSection(page.id, `# Related\n\n- [Other](/s/${other.shortId})\n`);
    expect(row.fieldRefs).toBeNull();
    expect(await fieldReferrers([other.id])).toEqual([]);
  });
});
