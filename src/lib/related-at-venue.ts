/**
 * The "Related papers at ICLR" section a paper's community part gets from acceptodds' related list
 * (`scripts/import-related-papers.ts`): one file, a heading and a link to each related paper's page here, with its status
 * (`lib/paper-fields.ts`), which the page fills in as decisions come.
 */

export const RELATED_SECTION_PATH = 'community/90-related-at-iclr.md';

export interface RelatedPaper {
  title: string;
  /** The paper's short number, `/s/<n>`. */
  shortId: number;
}

/** A title as link text: brackets and backticks would end or change the link, so they are escaped (not `\`, which TeX in `$…$` needs). */
function linkText(title: string): string {
  return title
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[[\]`]/g, (c) => `\\${c}`);
}

/** The section's Markdown, or null when there is nothing to list. `source` is the paper's acceptodds page. */
export function relatedSection(related: readonly RelatedPaper[], source: string): string | null {
  if (related.length === 0) return null;
  const items = related.map((p) => `- [${linkText(p.title)}](/s/${p.shortId}){status}`);
  return `# Related papers at ICLR\n\nFrom [acceptodds](${source}).\n\n${items.join('\n')}\n`;
}
