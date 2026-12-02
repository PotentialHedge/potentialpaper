import { eq } from 'drizzle-orm';
import { getDb, type Database } from '@/db';
import { pageRefs, pages } from '@/db/schema';
import type { PageKind } from '@/lib/kinds';
import { findLfsObjects } from '../lfs';
import { recordPdfLink } from '../pdfs/links';
import { commitPage, SYSTEM_ACTOR } from './commit';
import { planPdfLinks } from './layout-migration';
import { readCommit, readFiles, readText } from './repo';
import { parseLfsPointer, versionPdfIdOf } from './rules';
import { pageTitle, readme } from './starter';

export interface PdfLinksReport {
  pages: number;
  /** Pages moved, or that would be with `dryRun`. */
  moved: number;
  /** PDFs that became links with their bytes known. */
  linked: number;
  failed: number;
}

/**
 * Moves every page to layout 8 (`planPdfLinks`): a system commit per page that needs one, each link recorded with its
 * bytes' hash first (`pdf_links`), so the page's PDF keeps its text, addresses and cover from the moment it is
 * committed and the ingest service fetches nothing again. Nothing is deleted from R2. With `dryRun`, only says what
 * it would change. A page already moved is skipped, so it is safe to run again. `scripts/migrate-pdf-links.ts`.
 */
export async function migratePdfLinks(
  options: { dryRun?: boolean; database?: Database; log?: (line: string) => void } = {},
): Promise<PdfLinksReport> {
  const db = options.database ?? getDb();
  const log = options.log ?? (() => {});
  const refs = await db
    .select({ pageId: pageRefs.pageId, head: pageRefs.head, kind: pages.kind, key: pages.key })
    .from(pageRefs)
    .innerJoin(pages, eq(pages.id, pageRefs.pageId));
  const report: PdfLinksReport = { pages: refs.length, moved: 0, linked: 0, failed: 0 };
  for (const [index, row] of refs.entries()) {
    const ref = { ...row, kind: row.kind as PageKind, head: row.head.toString('hex') };
    try {
      const commit = await readCommit(db, ref.pageId, ref.head);
      const files = new Map<string, string>();
      for (const [path, blob] of await readFiles(db, ref.pageId, commit.tree)) {
        files.set(path, (await readText(db, ref.pageId, blob)) ?? '');
      }
      const shas = [...files]
        .filter(([path]) => versionPdfIdOf(path))
        .flatMap(([, text]) => parseLfsPointer(text)?.sha256 ?? []);
      const stored = await findLfsObjects(db, shas);
      const plan = planPdfLinks({ kind: ref.kind }, files, {
        storedAt: (sha256) => stored.get(sha256)?.url,
        readme: ref.kind === 'paper' ? readme('paper', await pageTitle(db, ref.pageId)) : undefined,
      });
      if (plan.changes.length === 0) continue;
      if (options.dryRun) {
        const links = plan.links.map((l) => l.url).join(' ');
        const paths = plan.changes.map((c) => `${c.content === null ? '-' : ''}${c.path}`).join(' ');
        log(`${ref.kind} ${ref.key}: ${paths}${links ? `; links ${links}` : ''}`);
      } else {
        for (const link of plan.links) await recordPdfLink(db, link);
        const moved = plan.changes.some((c) => versionPdfIdOf(c.path));
        await commitPage(
          ref.pageId,
          ref.head,
          SYSTEM_ACTOR,
          plan.changes,
          moved ? "Link each version's PDF rather than keep it in the page" : 'Layout 8',
          { migration: true, database: db },
        );
      }
      report.moved += 1;
      report.linked += plan.links.length;
    } catch (err) {
      report.failed += 1;
      const details = (err as { details?: unknown }).details;
      log(`${ref.kind} ${ref.key}: ${(err as Error).message}${details ? ` ${JSON.stringify(details)}` : ''}`);
    }
    if ((index + 1) % 1000 === 0) log(`${index + 1} of ${refs.length} pages looked at`);
  }
  return report;
}
