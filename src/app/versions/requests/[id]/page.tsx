import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { AbstractText } from '@/components/AbstractText';
import { ui } from '@/components/ui';
import { authHref } from '@/lib/return-to';
import { viewerFromHeaders } from '@/server/auth';
import { versionRequestPath, versionRequestView } from '@/server/version-requests';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'A version request · potentialpaper',
  robots: { index: false, follow: false },
};

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

type Side = { title: string; authors: readonly string[] | null; abstract: string | null; path: string };

function Paper({ label, paper }: { label: string; paper: Side }) {
  return (
    <section className="min-w-0">
      <h2 className={ui.boxHeading}>{label}</h2>
      <p className="text-[17px] leading-[1.35]">
        <a href={paper.path}>{paper.title}</a>
      </p>
      <p className="mt-1 font-sans text-xs text-muted">
        {paper.authors === null
          ? 'Authors hidden while under review'
          : paper.authors.length
            ? paper.authors.join(', ')
            : 'No authors known'}
      </p>
      <div className="mt-3 text-[15px]">
        {paper.abstract ? <AbstractText text={paper.abstract} /> : <p className="text-muted italic">No abstract.</p>}
      </div>
    </section>
  );
}

/**
 * A reader's "Add as a version" the same-paper check wasn't sure of (`server/version-requests.ts`), for an admin:
 * both papers as the check read them, side by side, and the decision, posted to `./decide`. The admins' mail links
 * here with `?do=merge` or `?do=reject`, which only puts that button first: a link in a mail never decides by
 * itself, as mail scanners open links.
 */
export default async function VersionRequestPage({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  const viewer = await viewerFromHeaders(await headers());
  const here = `${versionRequestPath(id)}${one(query.do) ? `?do=${encodeURIComponent(one(query.do) ?? '')}` : ''}`;
  if (!viewer) redirect(authHref('/signin', here));
  if (!viewer.isAdmin) notFound();
  const request = await versionRequestView(id);
  if (!request) notFound();
  const problem = one(query.problem);
  const merge = (
    <button key="merge" type="submit" name="decision" value="merged" className={ui.btn({ inline: true, flush: true })}>
      Merge them
    </button>
  );
  const reject = (
    <button
      key="reject"
      type="submit"
      name="decision"
      value="rejected"
      className={ui.btn({ inline: true, flush: true, ghost: true })}
    >
      Keep them apart
    </button>
  );
  return (
    <main className={ui.page}>
      <h1 className="mt-6 text-[26px] leading-tight font-normal">Are these the same paper?</h1>
      <p className="mt-2 font-sans text-sm text-muted">
        @{request.handle} added {request.identifier} as a version of the second.{' '}
        {request.probability === null
          ? 'The same-paper check gave no answer.'
          : `The same-paper check gave ${request.probability.toFixed(2)}.`}
      </p>
      <div className="mt-8 grid grid-cols-2 gap-10 narrow:grid-cols-1">
        <Paper label="Added" paper={request.added} />
        <Paper label="Into" paper={request.into} />
      </div>
      <div className="mt-10 font-sans text-sm">
        {request.status === 'pending' ? (
          <form action={`${versionRequestPath(id)}/decide`} method="post" className="flex flex-wrap gap-3">
            {one(query.do) === 'reject' ? [reject, merge] : [merge, reject]}
          </form>
        ) : (
          <p>
            {request.status === 'merged' ? 'Merged' : 'Kept apart'}.{' '}
            <a href={request.status === 'merged' ? request.into.path : request.added.path}>Open the paper</a>
          </p>
        )}
        {problem && <p className={ui.note(false)}>{problem}</p>}
      </div>
    </main>
  );
}
