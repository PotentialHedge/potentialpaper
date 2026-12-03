import { eq } from 'drizzle-orm';
import { getDb, type Database } from '@/db';
import { papers } from '@/db/schema';
import { plainText, shareSubject } from './share';
import { underReview } from './under-review';

/**
 * What a link to a page shows when it is hovered (`components/LinkPreviews.tsx`), `/preview/<n>.json`: what its link
 * preview image shows (`shareSubject`), with the start of a paper's abstract or a person's bio. A paper under review
 * shows only its title and status, as its page does until the reader asks (`ReviewBlur`).
 */

export const EXCERPT_LENGTH = 320;

export interface LinkPreview {
  kindTitle: string;
  name: string;
  authors: string[];
  about: string | null;
  status: { text: string; tone: 'up' | 'down' | 'ink' } | null;
  excerpt: string | null;
  path: string;
}

function excerptOf(text: string | null): string | null {
  if (!text) return null;
  const plain = plainText(text);
  if (plain.length <= EXCERPT_LENGTH) return plain;
  return `${plain.slice(0, EXCERPT_LENGTH).replace(/\s+\S*$/, '')}…`;
}

export async function linkPreview(ref: string, database: Database = getDb()): Promise<LinkPreview | null> {
  const subject = await shareSubject(ref, database);
  if (!subject) return null;
  const preview: LinkPreview = {
    kindTitle: subject.kindTitle,
    name: subject.name,
    authors: subject.authors,
    about: subject.about,
    status: subject.status,
    excerpt: excerptOf(subject.summary),
    path: subject.path,
  };
  if (subject.kind !== 'paper') return preview;
  if (await underReview(subject.pageId, database)) return { ...preview, authors: [], excerpt: null };
  const [paper] = await database
    .select({ abstract: papers.abstract })
    .from(papers)
    .where(eq(papers.id, subject.pageId));
  return { ...preview, excerpt: excerptOf(paper?.abstract ?? null) };
}
