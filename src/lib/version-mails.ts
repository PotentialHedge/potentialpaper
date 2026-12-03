import { renderMail, type RenderedMail } from './mail-html';

function short(title: string): string {
  return title.length > 90 ? `${title.slice(0, 89).trimEnd()}…` : title;
}

/**
 * To the admins: a reader's "Add as a version" the same-paper check wasn't sure of (`server/version-requests.ts`),
 * waiting for one of them to merge or reject it.
 */
export function versionRequestMail(m: {
  handle: string;
  identifier: string;
  added: { title: string; url: string };
  into: { title: string; url: string };
  /** The model's probability that they are the same paper, or `null` if it gave none. */
  probability: number | null;
  requestId: string;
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
        text: `@${m.handle} added ${m.identifier}, “${m.added.title}”, as a version of this paper. ${score} Until you decide, it has its own page.`,
      },
      { kind: 'link', label: `Open ${m.identifier}`, url: m.added.url },
      { kind: 'link', label: 'Open the paper', url: m.into.url },
      {
        kind: 'p',
        text: `Decide with npm run versions:decide -- --merge ${m.requestId} --as <your handle> (or --reject).`,
      },
    ],
  });
}
