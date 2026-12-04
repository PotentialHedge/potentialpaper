import { and, asc, eq, inArray } from 'drizzle-orm';
import { getDb, type Database } from '@/db';
import { accounts, pages, papers, versionRequests, type VersionRequest } from '@/db/schema';
import { shortPath } from '@/lib/paper-ids';
import { versionRequestMail } from '@/lib/version-mails';
import { ApiError } from './api/errors';
import { sendMail } from './mail';
import { mergePapers } from './merge-papers';
import { SYSTEM_ACTOR, type Actor } from './pages/check';
import { refreshPageIds } from './pages/refresh';
import { ACCEPT_VERSION, AUTO_MERGE, samePaperProbability, type PaperText } from './same-paper';
import { siteUrl } from './site';
import { underReview } from './under-review';

/**
 * Adding a paper as a version of another, guarded by the same-paper check (`server/same-paper.ts`), so a reader
 * can't fold an arbitrary paper into one they don't own:
 *
 * - "Add as a version" (`app/new/paper/version`): merged at once when the check is sure ({@link ACCEPT_VERSION});
 *   otherwise kept as a pending request (`version_requests`), and the admins are mailed. Meanwhile the added paper
 *   has its own page. An admin merges or rejects it (`npm run versions:decide`).
 * - The "Add it?" page (`app/new/paper`): when exactly one of the papers it suggests is surely the same
 *   ({@link AUTO_MERGE}), it is added as a version of that one without asking (`autoMergeTarget`).
 */

/** The paper as the check reads it; its authors left out while it is under review, as they are private then. */
export async function paperTextOf(paperId: string, database: Database = getDb()): Promise<PaperText | null> {
  const [row] = await database
    .select({ title: papers.title, abstract: papers.abstract, authors: papers.authors })
    .from(papers)
    .where(eq(papers.id, paperId));
  if (!row) return null;
  const hidden = await underReview(paperId, database);
  return { title: row.title, abstract: row.abstract, authors: hidden ? null : row.authors };
}

async function pathOf(paperId: string, database: Database): Promise<string> {
  const [row] = await database.select({ shortId: pages.shortId }).from(pages).where(eq(pages.id, paperId));
  return row ? shortPath(row.shortId) : '/';
}

/** Who is mailed a request: the admins, `ADMIN_EMAILS`. */
function adminAddresses(): string[] {
  return (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);
}

export type AddVersionOutcome = { status: 'merged'; probability: number } | { status: 'pending'; requestId: string };

/**
 * A reader adds the paper `duplicateId` (named `identifier`, as they typed it) as a version of `survivorId`: merged
 * when the check is sure, else a pending request the admins are mailed about.
 */
export async function addAsVersion(
  input: { duplicateId: string; survivorId: string; identifier: string },
  actor: Extract<Actor, { kind: 'account' }>,
  database: Database = getDb(),
): Promise<AddVersionOutcome> {
  const [added, into] = await Promise.all([
    paperTextOf(input.duplicateId, database),
    paperTextOf(input.survivorId, database),
  ]);
  if (!added || !into) throw new ApiError(404, 'not_found', 'no such paper');
  const probability = await samePaperProbability(added, into);
  if (probability !== null && probability >= ACCEPT_VERSION) {
    await mergePapers(
      {
        duplicateId: input.duplicateId,
        survivorId: input.survivorId,
        from: input.identifier,
        summary: `Add ${input.identifier} as a version of this paper`,
      },
      actor,
      database,
    );
    await refreshPageIds(database, [input.duplicateId, input.survivorId]);
    return { status: 'merged', probability };
  }

  const [made] = await database
    .insert(versionRequests)
    .values({ ...input, accountId: actor.accountId, probability })
    .onConflictDoNothing()
    .returning({ id: versionRequests.id });
  if (!made) {
    const [waiting] = await database
      .select({ id: versionRequests.id })
      .from(versionRequests)
      .where(
        and(
          eq(versionRequests.duplicateId, input.duplicateId),
          eq(versionRequests.survivorId, input.survivorId),
          eq(versionRequests.status, 'pending'),
        ),
      );
    return { status: 'pending', requestId: waiting?.id ?? '' };
  }
  await mailAdmins(made.id, database).catch((err) => console.error('version-request mail failed', err));
  return { status: 'pending', requestId: made.id };
}

async function mailAdmins(requestId: string, database: Database): Promise<void> {
  const [request] = await database
    .select({
      identifier: versionRequests.identifier,
      probability: versionRequests.probability,
      duplicateId: versionRequests.duplicateId,
      survivorId: versionRequests.survivorId,
      handle: accounts.handle,
    })
    .from(versionRequests)
    .innerJoin(accounts, eq(accounts.id, versionRequests.accountId))
    .where(eq(versionRequests.id, requestId));
  if (!request) return;
  const [added, into] = await Promise.all([
    paperTextOf(request.duplicateId, database),
    paperTextOf(request.survivorId, database),
  ]);
  if (!added || !into) return;
  const base = siteUrl();
  const mail = versionRequestMail({
    handle: request.handle,
    identifier: request.identifier,
    added: { ...added, url: `${base}${await pathOf(request.duplicateId, database)}` },
    into: { ...into, url: `${base}${await pathOf(request.survivorId, database)}` },
    probability: request.probability,
    decideUrl: `${base}${versionRequestPath(requestId)}`,
  });
  for (const to of adminAddresses()) await sendMail({ to, ...mail });
}

/** Requests waiting for an admin, oldest first, with who asked and both titles. For admins only. */
export async function pendingVersionRequests(database: Database = getDb()) {
  const rows = await database
    .select({
      id: versionRequests.id,
      identifier: versionRequests.identifier,
      probability: versionRequests.probability,
      duplicateId: versionRequests.duplicateId,
      survivorId: versionRequests.survivorId,
      handle: accounts.handle,
      createdAt: versionRequests.createdAt,
    })
    .from(versionRequests)
    .innerJoin(accounts, eq(accounts.id, versionRequests.accountId))
    .where(eq(versionRequests.status, 'pending'))
    .orderBy(asc(versionRequests.createdAt));
  const ids = rows.flatMap((r) => [r.duplicateId, r.survivorId]);
  const titles =
    ids.length > 0
      ? await database.select({ id: papers.id, title: papers.title }).from(papers).where(inArray(papers.id, ids))
      : [];
  const titleOf = (id: string) => titles.find((t) => t.id === id)?.title ?? '';
  return rows.map((r) => ({ ...r, added: titleOf(r.duplicateId), into: titleOf(r.survivorId) }));
}

/** Where an admin reads a request and decides it (`app/versions/requests/[id]`). */
export function versionRequestPath(requestId: string): string {
  return `/versions/requests/${requestId}`;
}

/** A request as its page shows it: both papers as the check read them, who asked, and where it stands. */
export async function versionRequestView(requestId: string, database: Database = getDb()) {
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) return null;
  const [request] = await database
    .select({
      id: versionRequests.id,
      identifier: versionRequests.identifier,
      probability: versionRequests.probability,
      duplicateId: versionRequests.duplicateId,
      survivorId: versionRequests.survivorId,
      status: versionRequests.status,
      handle: accounts.handle,
    })
    .from(versionRequests)
    .innerJoin(accounts, eq(accounts.id, versionRequests.accountId))
    .where(eq(versionRequests.id, requestId));
  if (!request) return null;
  const [added, into, addedPath, intoPath] = await Promise.all([
    paperTextOf(request.duplicateId, database),
    paperTextOf(request.survivorId, database),
    pathOf(request.duplicateId, database),
    pathOf(request.survivorId, database),
  ]);
  if (!added || !into) return null;
  return { ...request, added: { ...added, path: addedPath }, into: { ...into, path: intoPath } };
}

/** An admin merges a pending request (as themselves) or rejects it, which leaves the added paper its own page. */
export async function decideVersionRequest(
  requestId: string,
  decision: 'merged' | 'rejected',
  admin: Extract<Actor, { kind: 'account' }>,
  database: Database = getDb(),
): Promise<VersionRequest> {
  const [request] = await database
    .select()
    .from(versionRequests)
    .where(and(eq(versionRequests.id, requestId), eq(versionRequests.status, 'pending')));
  if (!request) throw new ApiError(404, 'not_found', 'no such request waiting');
  if (decision === 'merged') {
    await mergePapers(
      {
        duplicateId: request.duplicateId,
        survivorId: request.survivorId,
        from: request.identifier,
        summary: `Add ${request.identifier} as a version of this paper`,
      },
      admin,
      database,
    );
    await refreshPageIds(database, [request.duplicateId, request.survivorId]);
  }
  const [decided] = await database
    .update(versionRequests)
    .set({ status: decision, decidedBy: admin.accountId, decidedAt: new Date() })
    .where(eq(versionRequests.id, requestId))
    .returning();
  return decided;
}

/**
 * Of the papers the "Add it?" page suggests (`candidateIds`), the one `added` is surely another version of: the
 * only one at {@link AUTO_MERGE} or above. `null` when none is, or more than one is, or the check gave no answer.
 */
export async function autoMergeTarget(
  added: PaperText,
  candidateIds: readonly string[],
  database: Database = getDb(),
): Promise<{ paperId: string; probability: number } | null> {
  const scored = await Promise.all(
    candidateIds.map(async (paperId) => {
      const text = await paperTextOf(paperId, database);
      return { paperId, probability: text ? await samePaperProbability(added, text) : null };
    }),
  );
  const sure = scored.filter(
    (s): s is { paperId: string; probability: number } => s.probability !== null && s.probability >= AUTO_MERGE,
  );
  return sure.length === 1 ? sure[0] : null;
}

/**
 * Adds the paper `duplicateId` as a version of `survivorId` as the site, after `autoMergeTarget` found it surely
 * the same. Returns whether it merged: a merge the rules refuse leaves both pages as they are.
 */
export async function autoMerge(
  input: { duplicateId: string; survivorId: string; identifier: string; probability: number },
  database: Database = getDb(),
): Promise<boolean> {
  try {
    await mergePapers(
      {
        duplicateId: input.duplicateId,
        survivorId: input.survivorId,
        from: input.identifier,
        summary: `Add ${input.identifier} as a version of this paper (the same paper, at ${input.probability.toFixed(2)})`,
      },
      SYSTEM_ACTOR,
      database,
    );
  } catch (err) {
    if (err instanceof ApiError) return false;
    throw err;
  }
  await refreshPageIds(database, [input.duplicateId, input.survivorId]);
  return true;
}
