import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/db';
import { lfsObjects, pageCurrent, pdfDocuments, pdfLinks } from '@/db/schema';
import { encodeVersionFile } from '@/lib/versions';
import { recordLfsObject } from '@/server/lfs';
import { parseArxivFeed } from '@/server/paper-sources/arxiv';
import { savePaper, startVersions } from '@/server/papers';
import { commitPage, SYSTEM_ACTOR } from '@/server/pages/commit';
import { migratePdfLinks } from '@/server/pages/migrate-pdf-links';
import { readCommit, readFiles, readHead, readText } from '@/server/pages/repo';
import { encodeLfsPointer, layoutVersionOf, versionPath, versionPdfPath } from '@/server/pages/rules';
import { api, closePool, resetDatabase, signUp } from './helpers';

beforeEach(resetDatabase);
afterAll(closePool);

const PAPER = { scheme: 'arxiv', value: '1706.03762' } as const;
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const R2 = (sha: string) => `https://pdfs.example.org/pdf/${sha}.pdf`;

async function newPaper(): Promise<string> {
  return savePaper({
    title: 'Attention Is All You Need',
    authors: ['Ashish Vaswani'],
    abstract: null,
    identifiers: [PAPER],
    source: 'arxiv',
    metadataLicense: 'CC0-1.0',
    abstractLicense: null,
  });
}

/** A paper as pages were before layout 8: each version's PDF a Git LFS file beside it, its bytes in R2. */
async function oldPaper(): Promise<string> {
  const paperId = await newPaper();
  for (const sha of [A, B]) {
    await recordLfsObject(getDb(), { sha256: sha, bytes: 100, url: R2(sha), type: 'application/pdf' });
  }
  await commitPage(
    paperId,
    await readHead(getDb(), paperId),
    SYSTEM_ACTOR,
    [
      {
        path: versionPath('v_openrev'),
        content: encodeVersionFile({
          id: 'v_openrev',
          label: 'ICLR 2027',
          kind: 'submitted',
          date: '2026-09-11',
          pdf: { sha256: A, bytes: 100, url: R2(A), source: 'https://openreview.net/pdf?id=Abc', license: 'CC BY 4.0' },
        }),
      },
      { path: versionPdfPath('v_openrev'), content: encodeLfsPointer({ sha256: A, bytes: 100 }) },
      {
        path: versionPath('v_upload'),
        content: encodeVersionFile({
          id: 'v_upload',
          label: 'Camera-ready',
          kind: 'camera-ready',
          date: '2027-03-01',
          pdf: { sha256: B, bytes: 100, url: R2(B) },
        }),
      },
      { path: versionPdfPath('v_upload'), content: encodeLfsPointer({ sha256: B, bytes: 100 }) },
    ],
    'A page from before layout 8',
    { migration: true },
  );
  const metadata = (await filesAtHead(paperId)).get('.potentialpaper/metadata.json')!;
  await commitPage(
    paperId,
    await readHead(getDb(), paperId),
    SYSTEM_ACTOR,
    [{ path: '.potentialpaper/metadata.json', content: metadata.replace(/"layout": \d+/, '"layout": 7') }],
    'Layout 7',
    { migration: true },
  );
  return paperId;
}

async function filesAtHead(paperId: string): Promise<Map<string, string>> {
  const head = await readHead(getDb(), paperId);
  const out = new Map<string, string>();
  for (const [path, blob] of await readFiles(getDb(), paperId, (await readCommit(getDb(), paperId, head!)).tree)) {
    out.set(path, (await readText(getDb(), paperId, blob)) ?? '');
  }
  return out;
}

describe("a version's PDF as a link", () => {
  it('refuses a new versions/<id>.pdf, and keeps or deletes one from before', async () => {
    const paperId = await oldPaper();
    const cookie = await signUp('ada@ethz.ch');
    // The old ones still show, and keep through an edit of their version.
    const { body: loaded } = await api('GET', `/pages/versions?scheme=${PAPER.scheme}&value=${PAPER.value}`);
    expect(loaded.versions[1].pdf).toMatchObject({ sha256: B, url: R2(B) });
    const relabelled = await api('POST', '/pages/versions', {
      cookie,
      body: {
        paper: PAPER,
        baseOid: loaded.head,
        versions: loaded.versions.map((v: { label: string }, i: number) => (i === 1 ? { ...v, label: 'Final' } : v)),
      },
    });
    expect(relabelled.status).toBe(200);
    expect((await filesAtHead(paperId)).has(versionPdfPath('v_upload'))).toBe(true);

    // A new one, or a changed one, is refused, saying where the link goes.
    const added = await api('POST', '/workspace/commit', {
      cookie,
      body: {
        paper: PAPER,
        baseOid: relabelled.body.head,
        changes: [
          { path: versionPath('v_new'), content: '{\n  "kind": "other",\n  "label": "New"\n}\n' },
          { path: versionPdfPath('v_new'), content: encodeLfsPointer({ sha256: A, bytes: 100 }) },
        ],
        message: 'Add a PDF',
      },
    });
    expect(added.status).toBe(422);
    expect(added.body.error.message).toMatch(/link now.*versions\/v_new\.json/);

    // Linking the version elsewhere removes its old file.
    const linked = await api('POST', '/pages/versions', {
      cookie,
      body: {
        paper: PAPER,
        baseOid: relabelled.body.head,
        versions: [loaded.versions[0], { ...loaded.versions[1], pdf: { url: 'https://arxiv.org/pdf/1706.03762v7' } }],
      },
    });
    expect(linked.status).toBe(200);
    const files = await filesAtHead(paperId);
    expect(files.has(versionPdfPath('v_upload'))).toBe(false);
    expect(JSON.parse(files.get(versionPath('v_upload'))!).pdf).toEqual({ url: 'https://arxiv.org/pdf/1706.03762v7' });
  });

  it('moves a page from before (layout 8): a dry run changes nothing, the move links each PDF, and runs once', async () => {
    const paperId = await oldPaper();
    const before = await filesAtHead(paperId);
    const lines: string[] = [];
    expect(await migratePdfLinks({ dryRun: true, log: (line) => lines.push(line) })).toEqual({
      pages: 1,
      moved: 1,
      linked: 2,
      failed: 0,
    });
    expect(lines.join('\n')).toMatch(/-versions\/v_openrev\.pdf.*links https:\/\/openreview\.net\/pdf\?id=Abc/);
    expect(await filesAtHead(paperId)).toEqual(before);
    expect(await getDb().select().from(pdfLinks)).toEqual([]);

    expect(await migratePdfLinks()).toMatchObject({ moved: 1, linked: 2, failed: 0 });
    const after = await filesAtHead(paperId);
    expect(layoutVersionOf(after.get('.potentialpaper/metadata.json'))).toBe(8);
    expect([...after.keys()].filter((path) => path.endsWith('.pdf'))).toEqual([]);
    expect(after.get('README.md')).toMatch(/A version's PDF is a link/);
    // Linked where it was copied from when that is the PDF; else to the copy here, whose bytes stay.
    expect(JSON.parse(after.get(versionPath('v_openrev'))!).pdf).toEqual({
      url: 'https://openreview.net/pdf?id=Abc',
      license: 'CC BY 4.0',
    });
    expect(JSON.parse(after.get(versionPath('v_upload'))!).pdf).toEqual({ url: R2(B) });
    // Each link knows its bytes, so ingest fetches nothing, and the page joins its PDF's data by the link.
    const links = await getDb().select().from(pdfLinks);
    expect(links.map((l) => [l.url, l.sha256]).sort()).toEqual([
      ['https://openreview.net/pdf?id=Abc', A],
      [R2(B), B],
    ]);
    expect((await getDb().select().from(pdfDocuments)).map((d) => d.sha256).sort()).toEqual([A, B]);
    const [current] = await getDb().select().from(pageCurrent).where(eq(pageCurrent.pageId, paperId));
    expect(current.pdf).toEqual({ url: R2(B) });
    expect(await getDb().select().from(lfsObjects)).toHaveLength(2);

    expect(await migratePdfLinks()).toMatchObject({ moved: 0, failed: 0 });
  });

  it('gives a paper from arXiv a link to each arXiv version’s PDF', async () => {
    const feed = `<?xml version='1.0' encoding='UTF-8'?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom"><entry>
  <id>http://arxiv.org/abs/1706.03762v7</id><title>Attention Is All You Need</title>
  <published>2017-06-12T17:57:34Z</published><updated>2023-08-02T00:41:18Z</updated>
  <author><name>Ashish Vaswani</name></author>
</entry></feed>`;
    const source = parseArxivFeed(feed, '1706.03762')!;
    const paperId = await savePaper(source);
    expect(await startVersions(paperId, source)).toBe(true);
    const [current] = await getDb().select().from(pageCurrent).where(eq(pageCurrent.pageId, paperId));
    expect(current.versions?.map((v) => v.pdf?.url)).toEqual([
      'https://arxiv.org/pdf/1706.03762v1',
      'https://arxiv.org/pdf/1706.03762v7',
    ]);
    expect(current.pdf).toEqual({ url: 'https://arxiv.org/pdf/1706.03762v7' });
  });
});
