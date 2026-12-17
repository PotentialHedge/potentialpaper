import { STATUS_LABELS, type SubmissionStatus } from './submissions';

/**
 * Fields after a link to a paper, in a page's Markdown: `[Title](/s/42){status}` reads "Title (Accepted)", and
 * `{venue, status, score}` "Title (ICLR 2027, Accepted, score 5.5)". The values are the linked paper's, looked up when
 * the page is drawn (`server/paper-fields.ts`), never stored in the text, so they follow the paper as decisions and
 * reviews come in.
 *
 * At commit the renderer (`server/pages/markdown.ts`) leaves an empty marker after the link, naming the link and the
 * fields; the page fills it each time it is drawn. Braces holding anything but these names stay as they are written.
 */

export const PAPER_FIELDS = ['status', 'venue', 'score'] as const;
export type PaperField = (typeof PAPER_FIELDS)[number];

/** A paper's values, as its newest submission and its reviews give them. */
export interface PaperFieldValues {
  /** Its newest submission's status; `null` when the venue gave none. */
  status: SubmissionStatus | null;
  /** That submission's venue: "ICLR 2027". */
  venue: string | null;
  /** Its reviews' mean headline score (`paper_ratings`). */
  score: number | null;
}

/** `{status}` or `{ venue, status }` straight after a link: the field names, in order and each once, or `null`. */
export function parseFieldList(text: string): PaperField[] | null {
  const match = /^\{\s*([a-z]+(?:\s*,\s*[a-z]+)*)\s*\}/.exec(text);
  if (!match) return null;
  const names = match[1].split(/\s*,\s*/);
  if (!names.every((name): name is PaperField => (PAPER_FIELDS as readonly string[]).includes(name))) return null;
  return [...new Set(names)];
}

/** The length of the `{…}` `parseFieldList` read at the start of `text`. */
export function fieldListLength(text: string): number {
  return text.indexOf('}') + 1;
}

/** One field as it reads, or `null` when the paper has no value for it. */
function fieldText(field: PaperField, values: PaperFieldValues): string | null {
  switch (field) {
    case 'status':
      return values.status && STATUS_LABELS[values.status];
    case 'venue':
      return values.venue;
    case 'score':
      return values.score === null ? null : `score ${values.score.toFixed(1)}`;
  }
}

/** "(ICLR 2027, Accepted)": the fields that have a value, in brackets; empty when none has one. */
export function fieldsText(fields: readonly PaperField[], values: PaperFieldValues | undefined): string {
  if (!values) return '';
  const parts = fields.flatMap((field) => fieldText(field, values) ?? []);
  return parts.length > 0 ? `(${parts.join(', ')})` : '';
}

/** The marker the renderer leaves: `<span data-paper-fields="status,venue" data-href="/s/42"></span>`. */
const MARKER = /<span data-paper-fields="([a-z,]+)" data-href="([^"]*)"><\/span>/g;

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Decodes what `escapeHtml` (markdown-it's, too) encodes in an attribute. */
function unescapeAttribute(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export function markerHtml(fields: readonly PaperField[], href: string): string {
  return `<span data-paper-fields="${fields.join(',')}" data-href="${escapeHtml(href)}"></span>`;
}

/** The hrefs of the markers in rendered HTML. */
export function markerHrefs(html: string): string[] {
  return [...html.matchAll(MARKER)].map(([, , href]) => unescapeAttribute(href));
}

/** The HTML with each marker filled with its paper's values, by href: " (Accepted)"; a marker with none goes. */
export function fillMarkers(html: string, valuesOf: ReadonlyMap<string, PaperFieldValues>): string {
  return html.replace(MARKER, (_, names: string, href: string) => {
    const text = fieldsText(names.split(',') as PaperField[], valuesOf.get(unescapeAttribute(href)));
    return text ? ` <span class="paper-fields">${escapeHtml(text)}</span>` : '';
  });
}

/** `[Title](href){status}` in Markdown, for the hrefs to look up and the text to fill. Code isn't told apart. */
const IN_MARKDOWN = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)(\{[^}\n]*\})/g;

/** The hrefs the Markdown names fields of. */
export function markdownFieldHrefs(markdown: string): string[] {
  return [...markdown.matchAll(IN_MARKDOWN)].flatMap(([, href, list]) => (parseFieldList(list) ? [href] : []));
}

/**
 * The Markdown with each `{…}` after a link to a page here (`isPageLink`) replaced by its paper's values, as an agent
 * reads the page. After any other link it stays as written, as the page shows it.
 */
export function fillMarkdown(
  markdown: string,
  valuesOf: ReadonlyMap<string, PaperFieldValues>,
  isPageLink: (href: string) => boolean,
): string {
  return markdown.replace(IN_MARKDOWN, (whole: string, href: string, list: string) => {
    const fields = parseFieldList(list);
    if (!fields || !isPageLink(href)) return whole;
    const text = fieldsText(fields, valuesOf.get(href));
    const link = whole.slice(0, whole.length - list.length);
    return text ? `${link} ${text}` : link;
  });
}
