import { getDb, type Database } from '@/db';
import { htmlHrefs, pageHref } from '@/lib/page-hrefs';
import { renderSourceText } from './comments/render';
import { findPageByAddress } from './pages/kinds';
import { shareSubject, shortIdOf, type ShareSubject } from './share';
import { siteUrl } from './site';

/**
 * A page's References: the pages here what is written on it links to (its sections, a paper's abstract and reviews, a
 * person's bio), in the order they are first linked, each once, as the share surfaces describe them (`shareSubject`).
 * Read from that text as it is rendered on the page; a link to the page itself, or to a page that isn't here, is left
 * out.
 */

/** Past this many distinct links a page's text names, the rest aren't looked up. */
const MAX_LINKS = 200;

export interface Reference {
  shortId: number;
  kind: string;
  kindTitle: string;
  name: string;
  authors: string[];
  about: string | null;
  /** Its address here. */
  path: string;
}

export interface References {
  list: Reference[];
  /** Every href in the text that names one of them, by the short id it names, for the hover previews. */
  shortIds: Record<string, number>;
}

/** The short id of the page an href names, or `null`. */
async function shortIdOfHref(href: string, database: Database): Promise<number | null> {
  const target = pageHref(href, siteUrl());
  if (!target) return null;
  if ('shortId' in target) return target.shortId;
  const page = await findPageByAddress(database, target.address);
  return page && shortIdOf(page.id, database);
}

/**
 * One piece of what is written on a page: HTML rendered at commit (its sections), or Markdown shown as a source's text
 * (an abstract, a review, a bio). `null` for one it doesn't have.
 */
export type PageText = { html: string | null | undefined } | { markdown: string | null | undefined };

/** The References of the page `pageId`, from what is written on it, in page order. */
export async function referencesOf(
  pageId: string,
  texts: PageText[],
  database: Database = getDb(),
): Promise<References> {
  const htmls = texts.map((text) =>
    'html' in text ? (text.html ?? null) : text.markdown ? renderSourceText(text.markdown) : null,
  );
  const hrefs = [...new Set(htmls.flatMap((html) => (html ? htmlHrefs(html) : [])))].slice(0, MAX_LINKS);
  const resolved = await Promise.all(
    hrefs.map(async (href) => {
      const shortId = await shortIdOfHref(href, database);
      return { href, subject: shortId === null ? null : await shareSubject(String(shortId), database) };
    }),
  );
  const list: Reference[] = [];
  const seen = new Set<string>();
  const shortIds: Record<string, number> = {};
  for (const { href, subject } of resolved) {
    if (!subject || subject.pageId === pageId) continue;
    shortIds[href] = subject.shortId;
    if (seen.has(subject.pageId)) continue;
    seen.add(subject.pageId);
    list.push(referenceOf(subject));
  }
  return { list, shortIds };
}

function referenceOf(subject: ShareSubject): Reference {
  return {
    shortId: subject.shortId,
    kind: subject.kind,
    kindTitle: subject.kindTitle,
    name: subject.name,
    authors: subject.authors,
    about: subject.about,
    path: subject.path,
  };
}
