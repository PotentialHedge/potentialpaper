import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/db';
import { rebuildPaperRatings, refreshPaperRating, refreshVenueRatings } from '@/server/paper-ratings';
import { searchPapers } from '@/server/search';
import { closePool, resetDatabase } from './helpers';

/**
 * The home list's rating sort (`server/paper-ratings.ts`): a paper's latest reviewed submission's mean headline score,
 * as a share of its venue's scale, so papers from venues that score differently compare.
 */

beforeEach(resetDatabase);
afterAll(closePool);

const form = (min?: number, max?: number) => ({
  Official_Review: {
    label: 'Official review',
    summary: ['rating'],
    fields: [
      { key: 'confidence', type: 'score', label: 'Confidence', min: 1, max: 5 },
      { key: 'rating', type: 'score', label: 'Rating', ...(min === undefined ? {} : { min, max }) },
    ],
  },
});

async function venue(id: string, forms: unknown) {
  await getDb().execute(
    sql`insert into venues (id, name, forms) values (${id}, ${id}, ${JSON.stringify(forms)}::jsonb)`,
  );
}

let n = 0;
async function paper(title: string): Promise<string> {
  const { rows } = await getDb().execute<{ id: string }>(
    sql`insert into papers (title, source) values (${title}, 'openreview') returning id`,
  );
  await getDb().execute(
    sql`insert into paper_identifiers (scheme, value, paper_id) values ('openreview', ${`p${++n}`}, ${rows[0].id})`,
  );
  return rows[0].id;
}

/** A submission of `paperId` to `venueId` with reviews giving `ratings`, written on `day`. */
async function reviewed(paperId: string, venueId: string, ratings: (number | string)[], day = 1) {
  const { rows } = await getDb().execute<{ id: string }>(sql`
    insert into submissions (paper_id, venue_id, external_id, fetched_at)
    values (${paperId}, ${venueId}, ${`s${++n}`}, now()) returning id`);
  for (const [i, rating] of ratings.entries()) {
    await getDb().execute(sql`
      insert into submission_notes (submission_id, external_id, kind, invitation, signature, content, license, created_at)
      values (${rows[0].id}, ${`n${++n}`}, 'review', 'Official_Review', ${`Reviewer ${i}`},
              ${JSON.stringify({ rating, confidence: 5 })}::jsonb, 'CC BY 4.0', ${new Date(Date.UTC(2026, 0, day))})`);
  }
}

const byRating = async () => (await searchPapers({ sort: 'rating' })).hits.map((h) => h.title);

describe('paper ratings', () => {
  it('compares papers across scales by their share of the range, unrated papers last', async () => {
    await venue('openreview:Four', form(1, 4));
    await venue('openreview:Ten', form(1, 10));
    const a = await paper('A: 3 of 1–4'); // 2/3
    const b = await paper('B: 8 of 1–10'); // 7/9, above A
    const c = await paper('C: 4 of 1–10'); // 1/3, below A
    await paper('D: unrated');
    await reviewed(a, 'openreview:Four', [3, '3: weak accept']);
    await reviewed(b, 'openreview:Ten', [8, 8]);
    await reviewed(c, 'openreview:Ten', [4]);
    expect(await rebuildPaperRatings()).toBe(3);
    expect(await byRating()).toEqual(['B: 8 of 1–10', 'A: 3 of 1–4', 'C: 4 of 1–10', 'D: unrated']);
    // Each hit carries its mean, which the home list shows beside the venue.
    const hits = (await searchPapers({ sort: 'rating' })).hits.map((h) => [h.title, h.rating]);
    expect(hits).toEqual([
      ['B: 8 of 1–10', 8],
      ['A: 3 of 1–4', 3],
      ['C: 4 of 1–10', 4],
      ['D: unrated', null],
    ]);
  });

  it("keeps the mean over the reviews' first scores, before reviewers moved them", async () => {
    await venue('openreview:Ten', form(1, 10));
    const a = await paper('A');
    await reviewed(a, 'openreview:Ten', [6, 4]);
    // The first reviewer raised 4 to 6; confidence moves don't count.
    await getDb().execute(sql`
      update submission_notes set score_changes = ${JSON.stringify([
        { field: 'confidence', from: 2, at: '2026-11-18T00:00:00Z' },
        { field: 'rating', from: 4, at: '2026-11-18T00:00:00Z' },
      ])}::jsonb where signature = 'Reviewer 0'`);
    await refreshPaperRating(getDb(), a);
    const [hit] = (await searchPapers({ sort: 'rating' })).hits;
    expect([hit.rating, hit.firstRating]).toEqual([5, 4]);
  });

  it('rates a paper by its latest reviewed submission', async () => {
    await venue('openreview:Ten', form(1, 10));
    const a = await paper('A');
    const b = await paper('B');
    await reviewed(a, 'openreview:Ten', [10], 1);
    await reviewed(a, 'openreview:Ten', [2], 5);
    await reviewed(b, 'openreview:Ten', [5], 1);
    await refreshPaperRating(getDb(), a);
    await refreshPaperRating(getDb(), b);
    expect(await byRating()).toEqual(['B', 'A']);
  });

  it('takes the range from the venue’s scores when its form gives none, and again when the form changes', async () => {
    await venue('openreview:Bare', form());
    const [lo, mid, hi] = [await paper('lo'), await paper('mid'), await paper('hi')];
    await reviewed(lo, 'openreview:Bare', [1]);
    await reviewed(mid, 'openreview:Bare', [2]);
    await reviewed(hi, 'openreview:Bare', [3]);
    await rebuildPaperRatings();
    const { rows } = await getDb().execute<{ min: number | null }>(sql`select min from paper_ratings`);
    expect(rows.every((r) => r.min === null)).toBe(true);
    expect(await byRating()).toEqual(['hi', 'mid', 'lo']);

    await getDb().execute(sql`update venues set forms = ${JSON.stringify(form(1, 10))}::jsonb`);
    await refreshVenueRatings(getDb(), ['openreview:Bare']);
    const after = await getDb().execute<{ min: number; max: number }>(sql`select distinct min, max from paper_ratings`);
    expect(after.rows).toEqual([{ min: 1, max: 10 }]);
  });
});

describe('search by review scores, outcome and readers', () => {
  const titles = async (q: string, sort: 'title' | 'popular' = 'title') =>
    (await searchPapers({ q, sort })).hits.map((h) => h.title);

  it('compares the mean headline score and each score field of the form', async () => {
    await venue('openreview:Four', form(1, 4));
    const a = await paper('A');
    const b = await paper('B');
    await paper('C: unrated');
    await reviewed(a, 'openreview:Four', [3, 4]); // rating 3.5, confidence 5
    await reviewed(b, 'openreview:Four', [2]);
    await rebuildPaperRatings();
    const { rows } = await getDb().execute<{ scores: Record<string, number> }>(
      sql`select scores from paper_ratings where paper_id = ${a}`,
    );
    expect(rows[0].scores).toEqual({ rating: 3.5, confidence: 5 });
    expect(await titles('rating>=3')).toEqual(['A']);
    expect(await titles('rating<3')).toEqual(['B']);
    expect(await titles('rating>=3.6')).toEqual([]);
    expect(await titles('confidence>=5')).toEqual(['A', 'B']);
    // No paper's form has soundness: none matches, and the unrated paper matches no comparison.
    expect(await titles('soundness>=1')).toEqual([]);
    expect(await titles('-rating>=3')).toEqual(['B', 'C: unrated']);
  });

  it("filters by a submission's outcome, an accepted tier by its decision", async () => {
    await venue('openreview:Four', form(1, 4));
    const outcomes: [string, string | null, string | null][] = [
      ['Withdrawn', 'withdrawn', null],
      ['Oral', 'accepted', 'Accept (oral)'],
      ['Poster', 'accepted', 'Accept (poster)'],
      ['Pending', 'under_review', null],
      ['Unknown', null, null],
    ];
    for (const [title, status, decision] of outcomes) {
      const id = await paper(title);
      await getDb().execute(sql`
        insert into submissions (paper_id, venue_id, external_id, status, decision, fetched_at)
        values (${id}, 'openreview:Four', ${`s${++n}`}, ${status}, ${decision}, now())`);
    }
    expect(await titles('outcome:withdrawn')).toEqual(['Withdrawn']);
    expect(await titles('outcome:accepted')).toEqual(['Oral', 'Poster']);
    expect(await titles('decision:oral')).toEqual(['Oral']);
    expect(await titles('status:pending')).toEqual(['Pending', 'Unknown']);
    expect(await titles('-outcome:withdrawn -outcome:pending')).toEqual(['Oral', 'Poster']);
  });

  it('sorts by readers, most read first', async () => {
    for (const [title, views] of [
      ['Few', 2],
      ['Many', 40],
      ['None', 0],
    ] as const) {
      const id = await paper(title);
      await getDb()
        .execute(sql`insert into pages (id, kind, key, view_count) values (${id}, 'paper', ${title}, ${views})
        on conflict (id) do update set view_count = excluded.view_count`);
    }
    expect((await searchPapers({ sort: 'popular' })).hits.map((h) => h.title)).toEqual(['Many', 'Few', 'None']);
  });
});

describe("a row's outcome", () => {
  /** A submission with `status`, reviewed on `day`. */
  async function submitted(paperId: string, venueId: string, status: string | null, day: number) {
    const { rows } = await getDb().execute<{ id: string }>(sql`
      insert into submissions (paper_id, venue_id, external_id, status, fetched_at)
      values (${paperId}, ${venueId}, ${`s${++n}`}, ${status}, now()) returning id`);
    await getDb().execute(sql`
      insert into submission_notes (submission_id, external_id, kind, invitation, signature, content, license, created_at)
      values (${rows[0].id}, ${`n${++n}`}, 'review', 'Official_Review', 'Reviewer 1',
              ${JSON.stringify({ rating: 5, confidence: 5 })}::jsonb, 'CC BY 4.0', ${new Date(Date.UTC(2026, 0, day))})`);
  }
  const outcomes = async () =>
    Object.fromEntries((await searchPapers({ sort: 'newest' })).hits.map((h) => [h.title, h.outcome]));

  it("is the newest submission's, at its venue, and none while that one is under review", async () => {
    await venue('NeurIPS 2026', form());
    await venue('ICLR 2027', form());
    const resubmitted = await paper('Resubmitted');
    await submitted(resubmitted, 'NeurIPS 2026', 'rejected', 1);
    await submitted(resubmitted, 'ICLR 2027', 'accepted', 5);
    const pending = await paper('Pending');
    await submitted(pending, 'NeurIPS 2026', 'rejected', 1);
    await submitted(pending, 'ICLR 2027', 'under_review', 5);
    await paper('Never submitted');
    expect(await outcomes()).toEqual({
      Resubmitted: { venue: 'ICLR 2027', status: 'accepted' },
      Pending: null,
      'Never submitted': null,
    });
  });
});
