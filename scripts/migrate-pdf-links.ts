import 'dotenv/config';
import { parseArgs } from 'node:util';
import { getPool } from '@/db';
import { migratePdfLinks } from '@/server/pages/migrate-pdf-links';

const USAGE = `Makes each version's PDF a link (layout 8, src/server/pages/rules.ts): a system commit per page that needs
one. Each versions/<id>.pdf (a Git LFS pointer) goes, and its versions/<id>.json gains "pdf": { "url" }: where it was
copied from when that is the PDF itself (arXiv's, OpenReview's), else its address in R2. Each such link is recorded
with the bytes' hash first (pdf_links), so the ingest service fetches nothing again. Nothing is deleted from R2. A
paper's README.md is brought up to date, and every page's metadata.json says layout 8. Safe to run again: a page
already moved is skipped.

  npm run pages:migrate-pdf-links [-- --dry-run]

Afterwards, purge the edge cache (scripts/purge-edge-cache.sh), as for a deploy.`;

async function main() {
  const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, help: { type: 'boolean' } } });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const dryRun = values['dry-run'] === true;
  const report = await migratePdfLinks({ dryRun, log: (line) => console.log(line) });
  console.log(
    `${dryRun ? 'would move' : 'moved'} ${report.moved} of ${report.pages} pages, ${report.linked} PDFs to links with their bytes known; ${report.failed} failed`,
  );
  await getPool().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
