import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/db';
import { user } from '@/db/auth-schema';
import { accounts, papers, submissions, venues, versionRequests } from '@/db/schema';
import { savePaper } from '@/server/papers';
import { setSamePaperJudge, type PaperText } from '@/server/same-paper';
import {
  addAsVersion,
  autoMerge,
  autoMergeTarget,
  decideVersionRequest,
  pendingVersionRequests,
  versionRequestView,
} from '@/server/version-requests';
import { closePool, lastMailTo, resetDatabase, signUp } from './helpers';

const PREPRINT = { scheme: 'arxiv', value: '2512.10421' } as const;
const FORUM = { scheme: 'openreview', value: 'Tzcj46FpZT' } as const;

async function paper(
  id: { scheme: 'arxiv' | 'openreview'; value: string },
  title = 'Neural Collapse in Test-Time Adaptation',
) {
  return savePaper({
    title,
    authors: ['Xiao Chen', 'Zhi Wang'],
    abstract: 'We extend neural collapse to the sample level.',
    identifiers: [id],
    source: id.scheme,
    metadataLicense: 'CC0-1.0',
    abstractLicense: 'CC0-1.0',
  });
}

async function reader() {
  await signUp('ada@ethz.ch');
  const [me] = await getDb()
    .select({ id: accounts.id, handle: accounts.handle })
    .from(accounts)
    .innerJoin(user, eq(user.id, accounts.userId))
    .where(eq(user.email, 'ada@ethz.ch'));
  return { kind: 'account' as const, accountId: me.id, isAdmin: false, handle: me.handle };
}

const mergedInto = async (paperId: string) =>
  (await getDb().select({ m: papers.mergedInto }).from(papers).where(eq(papers.id, paperId)))[0]?.m ?? null;

beforeEach(async () => {
  await resetDatabase();
  process.env.ADMIN_EMAILS = 'admin@ethz.ch';
});
afterEach(() => setSamePaperJudge(null));
afterAll(closePool);

describe('add as a version', () => {
  it('merges at once when the check is sure', async () => {
    const [added, into] = [await paper(PREPRINT), await paper(FORUM)];
    setSamePaperJudge(async () => 0.97);
    const outcome = await addAsVersion(
      { duplicateId: added, survivorId: into, identifier: 'arxiv:2512.10421' },
      await reader(),
    );
    expect(outcome).toEqual({ status: 'merged', probability: 0.97 });
    expect(await mergedInto(added)).toBe(into);
    expect(await getDb().select().from(versionRequests)).toEqual([]);
  });

  it('waits for an admin otherwise, mails them, and merges or rejects as they decide', async () => {
    const [added, into] = [await paper(PREPRINT, 'Something else entirely'), await paper(FORUM)];
    setSamePaperJudge(async () => 0.4);
    const ada = await reader();
    const outcome = await addAsVersion({ duplicateId: added, survivorId: into, identifier: 'arxiv:2512.10421' }, ada);
    expect(outcome.status).toBe('pending');
    expect(await mergedInto(added)).toBeNull();
    const mail = lastMailTo('admin@ethz.ch');
    expect(mail?.subject).toContain('Is arxiv:2512.10421 a version of');
    expect(mail?.text).toContain('0.40');
    // Both papers in full, and buttons to the request's page.
    expect(mail?.text).toContain('Something else entirely');
    expect(mail?.text).toContain('Xiao Chen, Zhi Wang');
    expect(mail?.text).toContain('We extend neural collapse to the sample level.');

    // Asking again waits on the same request.
    await addAsVersion({ duplicateId: added, survivorId: into, identifier: 'arxiv:2512.10421' }, ada);
    const [waiting] = await pendingVersionRequests();
    expect(await pendingVersionRequests()).toHaveLength(1);
    expect(waiting).toMatchObject({ handle: ada.handle, added: 'Something else entirely', probability: 0.4 });
    expect(mail?.text).toContain(`/versions/requests/${waiting.id}?do=merge`);
    expect(await versionRequestView(waiting.id)).toMatchObject({
      status: 'pending',
      added: { title: 'Something else entirely', authors: ['Xiao Chen', 'Zhi Wang'] },
      into: { title: 'Neural Collapse in Test-Time Adaptation' },
    });
    expect(await versionRequestView('not-a-uuid')).toBeNull();

    const admin = { ...ada, isAdmin: true };
    const decided = await decideVersionRequest(waiting.id, 'merged', admin);
    expect(decided.status).toBe('merged');
    expect(await mergedInto(added)).toBe(into);
    await expect(decideVersionRequest(waiting.id, 'rejected', admin)).rejects.toThrow(/no such request/);
  });

  it('waits when the check gives no answer', async () => {
    const [added, into] = [await paper(PREPRINT), await paper(FORUM)];
    setSamePaperJudge(async () => null);
    const outcome = await addAsVersion(
      { duplicateId: added, survivorId: into, identifier: 'arxiv:2512.10421' },
      await reader(),
    );
    expect(outcome.status).toBe('pending');
    expect(await mergedInto(added)).toBeNull();
  });

  it('never shows the model the authors of a paper under review', async () => {
    const [added, into] = [await paper(PREPRINT), await paper(FORUM)];
    await getDb().insert(venues).values({ id: 'openreview:ICLR.cc/2027/Conference', name: 'ICLR 2027' });
    await getDb().insert(submissions).values({
      paperId: into,
      venueId: 'openreview:ICLR.cc/2027/Conference',
      externalId: 'abc',
      status: 'under_review',
      fetchedAt: new Date(),
    });
    const seen: PaperText[] = [];
    setSamePaperJudge(async (a, b) => {
      seen.push(a, b);
      return 0.99;
    });
    await addAsVersion({ duplicateId: added, survivorId: into, identifier: 'arxiv:2512.10421' }, await reader());
    expect(seen.map((p) => p.authors)).toEqual([['Xiao Chen', 'Zhi Wang'], null]);
  });
});

describe('the papers the "Add it?" page suggests', () => {
  const text = { title: 'Neural Collapse in Test-Time Adaptation', abstract: null, authors: [] };

  it('picks the one that is surely the same, and only when there is one', async () => {
    const a = await paper(FORUM);
    const b = await paper({ scheme: 'openreview', value: 'yQYuOXhMDw' });
    const score = new Map<string, number | null>();
    setSamePaperJudge(async (_x, y) => score.get(y.title) ?? null);
    await getDb().update(papers).set({ title: 'B' }).where(eq(papers.id, b));

    score.set('Neural Collapse in Test-Time Adaptation', 0.995).set('B', 0.5);
    expect(await autoMergeTarget(text, [a, b])).toEqual({ paperId: a, probability: 0.995 });

    score.set('B', 0.992);
    expect(await autoMergeTarget(text, [a, b])).toBeNull();

    score.set('Neural Collapse in Test-Time Adaptation', 0.98).set('B', null);
    expect(await autoMergeTarget(text, [a, b])).toBeNull();
  });

  it('merges as the site', async () => {
    const [added, into] = [await paper(PREPRINT), await paper(FORUM)];
    const merged = await autoMerge({
      duplicateId: added,
      survivorId: into,
      identifier: 'arxiv:2512.10421',
      probability: 0.995,
    });
    expect(merged).toBe(true);
    expect(await mergedInto(added)).toBe(into);
  });
});
