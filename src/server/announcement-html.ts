import sanitizeHtml from 'sanitize-html';
import { schemeOf, TAGS } from './pages/html';

/**
 * An announcement written in HTML, for one that is laid out rather than a line of text (a logo, a button). Admins write
 * them, but what they may use is still an allowlist, as for an HTML section (`pages/html.ts`): no scripts, frames,
 * forms or event handlers. Unlike a section it may style itself, with `class` (the site's own Tailwind classes) and
 * `style` (a list of layout and look properties, and no `url()` in their values, so nothing is loaded but `<img>`s).
 * One with anything else is refused when added (`announcementHtmlProblem`), and the renderer runs the same allowlist.
 */

const EVERYWHERE = ['class', 'style', 'title', 'lang', 'dir', 'aria-label', 'aria-hidden'];
const ATTRIBUTES: Record<string, string[]> = {
  a: ['href', 'target', 'rel'],
  img: ['src', 'alt', 'width', 'height'],
  th: ['colspan', 'rowspan', 'scope'],
  td: ['colspan', 'rowspan'],
  ol: ['start', 'reversed'],
  time: ['datetime'],
  details: ['open'],
};
const SCHEMES: Record<string, string[]> = { href: ['http', 'https', 'mailto'], src: ['https'] };

const STYLE_PROPERTIES = [
  'color',
  'background',
  'background-color',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-color',
  'border-style',
  'border-width',
  'border-radius',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'display',
  'flex',
  'flex-direction',
  'flex-wrap',
  'flex-grow',
  'flex-shrink',
  'align-items',
  'justify-content',
  'gap',
  'row-gap',
  'column-gap',
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-decoration',
  'text-transform',
  'white-space',
  'vertical-align',
  'opacity',
  'overflow',
];
/** A value that loads nothing and can't break out of its declaration. */
const SAFE_VALUE = /^(?![\s\S]*(?:url|image|expression|binding|import|\\))[^;{}<>]*$/i;

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: TAGS,
  allowedAttributes: { '*': EVERYWHERE, ...ATTRIBUTES },
  allowedSchemes: SCHEMES.href,
  allowedSchemesByTag: { img: SCHEMES.src },
  allowProtocolRelative: false,
  allowedStyles: { '*': Object.fromEntries(STYLE_PROPERTIES.map((p) => [p, [SAFE_VALUE]])) },
  disallowedTagsMode: 'discard',
  transformTags: {
    // A page opened from here gets no handle on this one, whatever `rel` says.
    a: (tagName, attribs) => ({
      tagName,
      attribs: { ...attribs, rel: [...new Set([...(attribs.rel ?? '').split(/\s+/), 'noopener'])].join(' ').trim() },
    }),
  },
};

function styleProblem(style: string): string | null {
  for (const declaration of style.split(';')) {
    if (!declaration.trim()) continue;
    const colon = declaration.indexOf(':');
    const property = (colon < 0 ? declaration : declaration.slice(0, colon)).trim().toLowerCase();
    if (!STYLE_PROPERTIES.includes(property)) return `uses the style “${property}”, which announcements can't use`;
    if (!SAFE_VALUE.test(declaration.slice(colon + 1).trim()))
      return `has a value for “${property}” that loads something or escapes; use an <img> for an image`;
  }
  return null;
}

/** What in the HTML isn't allowed, or `null`. Said once, for the first thing found. */
export function announcementHtmlProblem(html: string): string | null {
  let problem: string | null = null;
  sanitizeHtml(html, {
    ...OPTIONS,
    onOpenTag(name, attribs) {
      if (problem) return;
      if (!TAGS.includes(name)) {
        problem = `has a <${name}> element, which announcements can't use`;
        return;
      }
      for (const [attribute, value] of Object.entries(attribs)) {
        if (!EVERYWHERE.includes(attribute) && !(ATTRIBUTES[name] ?? []).includes(attribute)) {
          problem = `has a “${attribute}” attribute on <${name}>, which announcements can't use`;
          return;
        }
        if (attribute === 'style') problem = styleProblem(value);
        const allowed = SCHEMES[attribute];
        const scheme = allowed ? schemeOf(value) : null;
        if (allowed && scheme !== null && !allowed.includes(scheme))
          problem = `has a ${scheme}: address in <${name}>, which announcements can't use`;
        if (allowed && /^\s*\/\//.test(value)) problem = `has an address starting with // in <${name}>; write https:`;
        if (problem) return;
      }
    },
  });
  return problem;
}

/** The HTML with only what the allowlist keeps. */
export function sanitizeAnnouncementHtml(html: string): string {
  return sanitizeHtml(html, OPTIONS);
}
