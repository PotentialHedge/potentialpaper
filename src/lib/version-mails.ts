import { renderMail, type MailBlock, type RenderedMail } from './mail-html';

/** One side of a request, as the admin compares it: what the same-paper check read. */
export interface VersionMailPaper {
  title: string;
  url: string;
  /** `null` while the paper is under review (its authors are private then); `[]` when none are known. */
  authors: readonly string[] | null;
  abstract: string | null;
}

function short(title: string): string {
  return title.length > 90 ? `${title.slice(0, 89).trimEnd()}…` : title;
}

function authorLine(authors: readonly string[] | null): string {
  if (authors === null) return 'Authors hidden while under review.';
  return authors.length ? authors.join(', ') : 'No authors known.';
}

/** A paper's title, authors and abstract, so the two can be compared in the mail itself. */
function paperBlocks(heading: string, paper: VersionMailPaper): MailBlock[] {
  return [
    { kind: 'p', text: `${heading}: “${paper.title}”\n${authorLine(paper.authors)}` },
    { kind: 'quote', text: paper.abstract?.trim() || 'No abstract.' },
  ];
}

/**
 * To the admins: a reader's "Add as a version" the same-paper check wasn't sure of (`server/version-requests.ts`),
 * waiting for one of them to merge or reject it.
 */
export function versionRequestMail(m: {
  handle: string;
  identifier: string;
  added: VersionMailPaper;
  into: VersionMailPaper;
  /** The model's probability that they are the same paper, or `null` if it gave none. */
  probability: number | null;
  /** The request's page, where an admin merges or rejects it (`app/versions/requests/[id]`). */
  decideUrl: string;
}): RenderedMail {
  const score =
    m.probability === null
      ? 'The same-paper check gave no answer.'
      : `The same-paper check gave ${m.probability.toFixed(2)}.`;
  return renderMail({
    siteUrl: new URL(m.into.url).origin,
    subject: `Is ${m.identifier} a version of “${short(m.into.title)}”?`,
    title: 'A version waits for you',
    byline: m.into.title,
    blocks: [
      {
        kind: 'p',
        text: `@${m.handle} added ${m.identifier} as a version of this paper. ${score} Until you decide, it has its own page. Both, as the check read them:`,
      },
      ...paperBlocks(`Added, ${m.identifier}`, m.added),
      { kind: 'link', label: `Open ${m.identifier}`, url: m.added.url },
      ...paperBlocks('The paper', m.into),
      { kind: 'link', label: 'Open the paper', url: m.into.url },
      { kind: 'p', text: 'Each button opens the request, signed in as an admin, to confirm with one more click.' },
      { kind: 'link', label: 'Merge them', url: `${m.decideUrl}?do=merge` },
      { kind: 'link', label: 'Keep them apart', url: `${m.decideUrl}?do=reject` },
    ],
  });
}
