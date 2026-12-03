import { addressOfPath, type PageAddress } from './kinds';
import { openReviewAliasPath } from './paper-ids';

/**
 * A link to a page on this site, as written in a page's text: its short address (`/s/42`), a paper's identifier
 * address (`/abs/1706.03762`, OpenReview's own `/forum?id=…` too) or a keyed page's (`/v/iclr/2027`), as a path or as
 * an absolute URL on `origin`. The page's References (`server/references.ts`) and the hover previews
 * (`components/LinkPreviews.tsx`) read links the same way, through this.
 */
export type PageHref = { shortId: number } | { address: PageAddress };

const SHORT = /^\/s\/(\d{1,9})$/;

/** The site path an href names, without its fragment: `null` for one on another site, or not a URL. */
export function sitePath(href: string, origin: string): { pathname: string; search: URLSearchParams } | null {
  const url = URL.parse(href, origin);
  if (!url || url.origin !== new URL(origin).origin) return null;
  return { pathname: url.pathname.replace(/\/+$/, '') || '/', search: url.searchParams };
}

/** The page an href links to, or `null` if it isn't a link to a page here. */
export function pageHref(href: string, origin: string): PageHref | null {
  const path = sitePath(href, origin);
  if (!path) return null;
  const short = SHORT.exec(path.pathname);
  if (short) return { shortId: Number(short[1]) };
  const pathname = openReviewAliasPath(path.pathname, path.search) ?? path.pathname;
  const [prefix, ...segments] = pathname.slice(1).split('/');
  if (!prefix || segments.length === 0) return null;
  const address = addressOfPath(prefix, segments);
  return address && { address };
}

/** The hrefs of the links in rendered Markdown (`server/pages/markdown.ts`), in order, with its entities decoded. */
export function htmlHrefs(html: string): string[] {
  return [...html.matchAll(/<a\s[^>]*?href="([^"]*)"/g)].map(([, href]) =>
    href
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&'),
  );
}
