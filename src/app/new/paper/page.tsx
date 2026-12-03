import type { Metadata } from 'next';
import { listedVenue, venueLine } from '@/lib/paper-file';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { AbstractText } from '@/components/AbstractText';
import { ClampedText } from '@/components/ClampedText';
import { PageHeader } from '@/components/pages/PageView';
import { ui } from '@/components/ui';
import { paperIdFromText, paperPath, shortPath, type PaperId } from '@/lib/paper-ids';
import { viewerFromHeaders } from '@/server/auth';
import { describePaper, lookupPaper } from '@/server/papers';
import { similarPapers, type SimilarPaper } from '@/server/search';
import { autoMerge, autoMergeTarget } from '@/server/version-requests';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Add a paper · potentialpaper', robots: { index: false, follow: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function named({ scheme, value }: PaperId): string {
  return scheme === 'arxiv' ? `arXiv:${value}` : `${scheme}:${value}`;
}

function authorLine(names: readonly string[]): string {
  if (names.length === 0) return 'Anonymous authors';
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} et al.` : names.join(', ');
}

/**
 * Adds the paper `id` as a version of the one suggestion it is surely another version of (`autoMergeTarget`), if
 * exactly one is: makes its page and merges it in. The short id merged into, or `null`.
 */
async function mergeIfSurelySame(
  id: PaperId,
  paper: { title: string; abstract: string | null; authors: string[] },
  similar: readonly SimilarPaper[],
): Promise<number | null> {
  if (similar.length === 0) return null;
  const target = await autoMergeTarget(
    { title: paper.title, abstract: paper.abstract, authors: paper.authors },
    similar.map((s) => s.id),
  );
  if (!target) return null;
  const found = await lookupPaper(id);
  if (found.status !== 'found' || found.paper.id === target.paperId) return null;
  const identifier = `${id.scheme}:${id.value}`;
  const done = await autoMerge({ duplicateId: found.paper.id, survivorId: target.paperId, identifier, ...target });
  return done ? (similar.find((s) => s.id === target.paperId)?.shortId ?? null) : null;
}

/**
 * A paper new to us, as a search for its identifier finds it (`app/page.tsx`): what its source says of it, to add
 * its page, and the papers here with titles like it, which it may be another version of. Adding it to one of those
 * (`./version`) merges it in, so its identifier leads there.
 */
export default async function NewPaperPage({ searchParams }: Props) {
  const query = await searchParams;
  const text = one(query.id) ?? '';
  const id = paperIdFromText(text);
  if (!id) notFound();
  const found = await describePaper(id);
  const problem = one(query.problem);
  const waiting = one(query.waiting);
  if (found.status === 'found') {
    if (waiting && /^\d{1,9}$/.test(waiting)) {
      // "Add as a version" the same-paper check wasn't sure of: an admin decides (`./version`).
      return (
        <main className={ui.page}>
          <PageHeader title={found.paper.title} />
          <p className="mt-6 text-center">
            Thanks. We&apos;ll check that it is a version of <a href={shortPath(Number(waiting))}>that paper</a> and add
            it.
          </p>
          <p className="mt-2 text-center font-sans text-sm">
            Until then it has a page of its own: <a href={paperPath(id)}>open it</a>.
          </p>
        </main>
      );
    }
    if (!problem) redirect(paperPath(id));
    // "Add as a version" added its page but could not merge it (`./version`).
    return (
      <main className={ui.page}>
        <PageHeader title={found.paper.title} />
        <p className={`${ui.note(false)} text-center`}>It could not be added as a version: {problem}</p>
        <p className="mt-2 text-center font-sans text-sm">
          It has a page of its own now: <a href={paperPath(id)}>open it</a>.
        </p>
      </main>
    );
  }

  if (found.status !== 'described') {
    return (
      <main className={ui.page}>
        <PageHeader title={named(id)} />
        <p className={`${ui.empty} text-center`}>
          {found.status === 'missing'
            ? `There is no paper ${named(id)}.`
            : `${id.scheme === 'arxiv' ? 'arXiv' : 'Its source'} isn't answering just now. Try again in a minute.`}
        </p>
      </main>
    );
  }

  const { paper } = found;
  const { year } = listedVenue(paper.versions);
  const [similar, viewer] = await Promise.all([similarPapers(paper.title), viewerFromHeaders(await headers())]);
  // One of them surely the same paper, and only one: add it as a version of that one without asking.
  const merged = problem ? null : await mergeIfSurelySame(id, paper, similar);
  if (merged !== null) redirect(shortPath(merged));
  return (
    <main className={ui.page}>
      <PageHeader eyebrow={`${named(id)} isn't here yet`} title={paper.title}>
        <p className="mt-4 text-center">
          {paper.authors.length > 0 ? (
            authorLine(paper.authors)
          ) : (
            <span className="text-muted italic">Anonymous authors</span>
          )}
        </p>
        {year && <p className="mt-2.5 text-center text-xs text-faint">{year}</p>}
      </PageHeader>
      {paper.abstract && (
        <ClampedText className="mt-8">
          <AbstractText text={paper.abstract} />
        </ClampedText>
      )}

      {similar.length > 0 && (
        <section className="mt-10">
          <h2 className={ui.backHeading}>Or is it a version of one of these?</h2>
          <ul>
            {similar.map((s) => (
              <li
                key={s.shortId}
                className="flex items-baseline gap-4 border-b border-dotted border-rule-strong py-2 narrow:flex-col narrow:gap-1"
              >
                <span className="min-w-0 flex-1 leading-[1.35]">
                  <a href={shortPath(s.shortId)} className="hover:no-underline">
                    {s.title}
                  </a>
                  <span className="block font-sans text-xs text-muted">
                    {[authorLine(s.authors), venueLine(s.venue, s.year)].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {/* Signed out, the post leads to sign-in and back here (`./version`). */}
                <form action="/new/paper/version" method="post" className="shrink-0">
                  <input type="hidden" name="id" value={`${id.scheme}:${id.value}`} />
                  <input type="hidden" name="into" value={s.shortId} />
                  <button
                    type="submit"
                    className={`${ui.linkBtn} font-sans text-xs`}
                    {...(viewer
                      ? {}
                      : { 'data-umami-event': 'signin_prompt_clicked', 'data-umami-event-target': 'add_version' })}
                  >
                    Add as a version
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="mt-8 text-center">
        <a href={paperPath(id)} className={ui.btn({ inline: true, flush: true })}>
          {similar.length > 0 ? 'None of these: add its page' : 'Add its page'}
        </a>
      </p>
      {problem && <p className={`${ui.note(false)} text-center`}>{problem}</p>}
    </main>
  );
}
