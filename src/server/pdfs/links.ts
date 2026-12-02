import { sql } from 'drizzle-orm';
import type { Database } from '@/db';
import { pdfDocuments, pdfLinks } from '@/db/schema';

/**
 * Records that a link leads to these bytes, known without fetching it: an upload stored here, or a PDF a page kept
 * as Git LFS before layout 8. The ingest service then has the link's document at once and never downloads it to
 * learn its hash; a link already fetched keeps what it found.
 */
export async function recordPdfLink(
  database: Pick<Database, 'insert'>,
  link: { url: string; sha256: string; bytes: number },
): Promise<void> {
  await database
    .insert(pdfLinks)
    .values({ url: link.url, sha256: link.sha256, bytes: link.bytes, fetchedAt: sql`now()` })
    .onConflictDoNothing();
  await database
    .insert(pdfDocuments)
    .values({ sha256: link.sha256, url: link.url, bytes: link.bytes })
    .onConflictDoNothing();
}
