import type { Metadata } from 'next';
import { listedVenue, venueLine } from '@/lib/paper-file';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { AbstractText } from '@/components/AbstractText';
import { PageHeader } from '@/components/pages/PageView';
import { ui } from '@/components/ui';
import { paperIdFromText, paperPath, shortPath, type PaperId } from '@/lib/paper-ids';
import { authHref } from '@/lib/return-to';
import { viewerFromHeaders } from '@/server/auth';
import { describePaper } from '@/server/papers';
import { similarPapers } from '@/server/search';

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
 * A paper new to us, as a search for its identifier finds it (`app/page.tsx`): what its source says of it, to add
 * its page, and the papers here with titles like it, which it may be another version of. Adding it to one of those
 * (`./version`) merges it in, so its identifier leads there.
 */
export default async function NewPaperPage({ searchParams }: Props) {
  const query = await searchParams;
  const text = one(query.id) ?? '';
  const id = paperIdFromText(text);
  if (!id) notFound();
  const here = `/new/paper?${new URLSearchParams({ id: text })}`;
  const found = await describePaper(id);
  const problem = one(query.problem);
  if (found.status === 'found') {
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
      {paper.abstract && <AbstractText text={paper.abstract} className="mt-8 line-clamp-6" />}

      {similar.length > 0 && (
        <section className="mt-10">
          <h2 className={ui.backHeading}>Or is it a version of one of these?</h2>
          {!viewer && (
            <p className={`${ui.fine} font-sans`}>
              <a
                href={authHref('/signin', here)}
                className="text-accent"
                data-umami-event="signin_prompt_clicked"
                data-umami-event-target="add_version"
                data-seen-event="signin_prompt_shown"
                data-seen-target="add_version"
              >
                Sign in
              </a>{' '}
              to add it to one.
            </p>
          )}
          <ul className="mt-2">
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
                {viewer && (
                  <form action="/new/paper/version" method="post" className="shrink-0">
                    <input type="hidden" name="id" value={`${id.scheme}:${id.value}`} />
                    <input type="hidden" name="into" value={s.shortId} />
                    <button type="submit" className={`${ui.linkBtn} font-sans text-xs`}>
                      Add as a version
                    </button>
                  </form>
                )}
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
