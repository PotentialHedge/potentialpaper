import { encodeVersionFile } from '@/lib/versions';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/db';
import { authorClaims, pageCurrent, pageObjects, pdfDocuments, pdfLinks } from '@/db/schema';
import { getPaper, search } from '@/server/api/handlers';
import { claimByEmail, ownAddressesOnPaper } from '@/server/claims';
import { commitPage, SYSTEM_ACTOR } from '@/server/pages/commit';
import { readHead } from '@/server/pages/repo';
import { recordLfsObject } from '@/server/lfs';
import { encodeLfsPointer, versionPath, versionPdfPath } from '@/server/pages/rules';
import { savePaper } from '@/server/papers';
import { ingest, MAX_ATTEMPTS, type IngestOptions } from '@/server/pdfs/ingest';
import { ORIGIN, api, closePool, lastMailTo, resetDatabase, signUp } from './helpers';

/**
 * These tests run poppler (\`pdftotext\`, \`pdftoppm\`). A machine without it skips them, saying so; CI installs it
 * (\`.github/workflows/ci.yml\`) and never skips.
 */
const HAS_POPPLER = spawnSync('pdftotext', ['-v']).error === undefined;
if (!HAS_POPPLER && process.env.CI) throw new Error('pdftotext is missing: CI must install poppler-utils');
if (!HAS_POPPLER) console.warn('pdf-ingest: skipped, poppler (pdftotext) is not installed here');
const describePoppler = describe.skipIf(!HAS_POPPLER);

const PAPER = { scheme: 'arxiv', value: '1706.03762' } as const;
const AUTHORS = ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar'];
/** The addresses printed on the test PDF's first page. */
const ON_PAPER = ['ashish@ethz.ch', 'noam@ethz.ch', 'niki@inf.ethz.ch', 'brain-team@ethz.ch'];

/** A one-page PDF with these lines of text, in Helvetica: enough for pdftotext and pdftoppm. */
function tinyPdf(lines: string[]): Buffer {
  const escape = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = `BT /F1 11 Tf 14 TL 72 720 Td ${lines.map((l) => `(${escape(l)}) '`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const PDF = tinyPdf([
  'Attention Is All You Need',
  'Ashish Vaswani*  Noam Shazeer*  Niki Parmar',
  'Google Brain',
  '{ashish, noam}@ethz.ch',
  'niki@inf.ethz.ch',
  'Contact: brain-team@ethz.ch',
  'Abstract. We measure pass@1 and NDCG@10.',
]);
const SHA = createHash('sha256').update(PDF).digest('hex');

let pdfDir: string;
let coversDir: string;
beforeAll(() => {
  pdfDir = mkdtempSync(join(tmpdir(), 'pdfs-'));
  coversDir = mkdtempSync(join(tmpdir(), 'covers-'));
  writeFileSync(join(pdfDir, `${SHA}.pdf`), PDF);
  process.env.COVERS_DIR = coversDir;
});
afterAll(async () => {
  rmSync(pdfDir, { recursive: true, force: true });
  rmSync(coversDir, { recursive: true, force: true });
  await closePool();
});
beforeEach(resetDatabase);

/** The link the test paper's version has, which the fake download below serves. */
const LINK = 'https://arxiv.org/pdf/1706.03762v1';
const LINKS: Record<string, Buffer> = { [LINK]: PDF, 'https://example.org/also.pdf': PDF };
let downloads: string[] = [];
/** Ingest as the service runs it, with links fetched from `LINKS` rather than the network. */
const OPTIONS: IngestOptions = {
  download: async (url, path) => {
    downloads.push(url);
    if (url === 'https://example.org/page.html') return writeFileSync(path, '<html>not a pdf</html>');
    if (!LINKS[url]) throw new Error(`GET ${url}: HTTP 404`);
    writeFileSync(path, LINKS[url]);
  },
};
beforeEach(() => {
  downloads = [];
});

async function newPaper(): Promise<string> {
  return savePaper({
    title: 'Attention Is All You Need',
    authors: AUTHORS,
    abstract: null,
    identifiers: [PAPER],
    source: 'arxiv',
    metadataLicense: 'CC0-1.0',
    abstractLicense: null,
  });
}

/** The paper, whose version links to its PDF. */
async function paperWithPdf(url = LINK): Promise<string> {
  const paperId = await newPaper();
  await commitPage(
    paperId,
    await readHead(getDb(), paperId),
    SYSTEM_ACTOR,
    [
      {
        path: versionPath('v_arxiv'),
        content: encodeVersionFile({
          id: 'v_arxiv',
          label: 'arXiv',
          kind: 'preprint',
          pdf: { url, license: 'CC BY 4.0' },
        }),
      },
    ],
    'Add the PDF',
  );
  return paperId;
}

/** The paper as one from before layout 8 has it: its version's PDF a Git LFS file stored here. */
async function paperWithStoredPdf(sha256 = SHA, url = `https://pdfs.invalid/pdf/${SHA}.pdf`): Promise<string> {
  const paperId = await newPaper();
  const source = { source: 'https://arxiv.org/abs/1706.03762', license: 'CC BY 4.0' };
  await recordLfsObject(getDb(), { sha256, bytes: PDF.length, url, type: 'application/pdf' });
  await commitPage(
    paperId,
    await readHead(getDb(), paperId),
    SYSTEM_ACTOR,
    [
      {
        path: versionPath('v_arxiv'),
        content: encodeVersionFile({
          id: 'v_arxiv',
          label: 'arXiv',
          kind: 'preprint',
          pdf: { sha256, bytes: PDF.length, url, ...source },
        }),
      },
      { path: versionPdfPath('v_arxiv'), content: encodeLfsPointer({ sha256, bytes: PDF.length }) },
    ],
    'Add the PDF',
    // Only a move of the layout may write one now.
    { migration: true },
  );
  return paperId;
}

const claim = (cookie: string, authorIndex: number) =>
  api('POST', '/claims', { cookie, body: { paper: PAPER, authorIndex, evidence: '' } });

async function claimRow(paperId: string, authorIndex: number) {
  const rows = await getDb().select().from(authorClaims).where(eq(authorClaims.paperId, paperId));
  return rows.find((r) => r.authorIndex === authorIndex) ?? null;
}

describePoppler('pdfs:ingest', () => {
  it('fetches each link once, runs every stage on it, keeps no copy, and a second run has nothing to do', async () => {
    await paperWithPdf();
    const first = await ingest(OPTIONS);
    expect(first).toEqual({
      links: { fetched: 1, failed: 0 },
      documents: 1,
      stages: {
        text: { done: 1, failed: 0 },
        emails: { done: 1, failed: 0 },
        // Every PDF is a version's, so its whole text is read, for comparing versions.
        fulltext: { done: 1, failed: 0 },
        cover: { done: 1, failed: 0 },
      },
    });
    expect(downloads).toEqual([LINK]);
    const [link] = await getDb().select().from(pdfLinks).where(eq(pdfLinks.url, LINK));
    expect(link).toMatchObject({ sha256: SHA, bytes: PDF.length, error: null, attempts: 0 });
    expect(link.fetchedAt).not.toBeNull();
    const [doc] = await getDb().select().from(pdfDocuments).where(eq(pdfDocuments.sha256, SHA));
    expect(doc.url).toBe(LINK);
    expect(doc.pages).toBe(1);
    expect(doc.bytes).toBe(PDF.length);
    expect(doc.firstPageRaw).toContain('Google Brain');
    expect(doc.emails.sort()).toEqual([...ON_PAPER].sort());
    expect(doc.coverUrl).toBe(`/covers/${SHA}.jpg`);
    expect(Object.keys(doc.stages).sort()).toEqual(['cover', 'emails', 'fulltext', 'text']);
    expect(doc.fullText).toContain('Attention Is All You Need');

    expect(await ingest(OPTIONS)).toMatchObject({ links: { fetched: 0, failed: 0 }, documents: 0 });
    // --stage … --force reruns only that stage, which needs no bytes; --sha reruns all of one PDF's, fetching it again.
    expect((await ingest({ ...OPTIONS, stages: ['emails'], force: true })).stages).toEqual({
      emails: { done: 1, failed: 0 },
    });
    expect(downloads).toEqual([LINK]);
    expect((await ingest({ ...OPTIONS, sha256: SHA })).stages.text.done).toBe(1);
    expect(downloads).toEqual([LINK, LINK]);
    // --url fetches a link again.
    expect((await ingest({ ...OPTIONS, url: LINK })).links).toEqual({ fetched: 1, failed: 0 });
  });

  it('shares one document between links to the same bytes, reading them once', async () => {
    const paperId = await paperWithPdf();
    await ingest(OPTIONS);
    await commitPage(
      paperId,
      await readHead(getDb(), paperId),
      SYSTEM_ACTOR,
      [
        {
          path: versionPath('v_again'),
          content: encodeVersionFile({
            id: 'v_again',
            label: 'Mirror',
            kind: 'other',
            pdf: { url: 'https://example.org/also.pdf' },
          }),
        },
      ],
      'Add a mirror',
    );
    expect(await ingest(OPTIONS)).toMatchObject({ links: { fetched: 1, failed: 0 }, documents: 0 });
    const links = await getDb().select().from(pdfLinks);
    expect(links.map((l) => l.sha256)).toEqual([SHA, SHA]);
    expect(await getDb().select().from(pdfDocuments)).toHaveLength(1);
  });

  it('reads a PDF a page still keeps as a Git LFS file by its known hash, fetching no link', async () => {
    await paperWithStoredPdf();
    const report = await ingest({ ...OPTIONS, pdfDir });
    expect(report.links).toEqual({ fetched: 0, failed: 0 });
    expect(report.documents).toBe(1);
    expect(report.stages.text.done).toBe(1);
    expect(downloads).toEqual([]);
    const [link] = await getDb().select().from(pdfLinks);
    expect(link).toMatchObject({ url: `https://pdfs.invalid/pdf/${SHA}.pdf`, sha256: SHA });
  });

  it('marks a link that fails, waits before trying it again, and leaves it broken after a few tries', async () => {
    await paperWithPdf('https://example.org/missing.pdf');
    const report = await ingest(OPTIONS);
    expect(report).toMatchObject({ links: { fetched: 0, failed: 1 }, documents: 0 });
    const linkRow = async () =>
      (await getDb().select().from(pdfLinks).where(eq(pdfLinks.url, 'https://example.org/missing.pdf')))[0];
    expect(await linkRow()).toMatchObject({ sha256: null, attempts: 1, error: expect.stringMatching(/404/) });
    expect((await linkRow()).retryAt!.getTime()).toBeGreaterThan(Date.now());
    // Not tried again until its retry time.
    expect((await ingest(OPTIONS)).links.failed).toBe(0);

    await getDb().execute(sql`update pdf_links set retry_at = '2000-01-01T00:00:00Z'`);
    expect((await ingest(OPTIONS)).links.failed).toBe(1);
    expect((await linkRow()).attempts).toBe(2);
    await getDb().execute(sql`update pdf_links set retry_at = '2000-01-01T00:00:00Z', attempts = ${MAX_ATTEMPTS}`);
    expect((await ingest(OPTIONS)).links.failed).toBe(0);
    expect(downloads).toHaveLength(2);
  });

  it('takes only a PDF at a link, and fetches only public https addresses', async () => {
    await paperWithPdf('https://example.org/page.html');
    expect((await ingest(OPTIONS)).links.failed).toBe(1);
    expect((await getDb().select().from(pdfLinks))[0].error).toMatch(/not a PDF/);

    await resetDatabase();
    // Without a fake download: nothing inside our network is fetched, and it is not tried again this run.
    await paperWithPdf('https://127.0.0.1:9/nothing.pdf');
    const started = Date.now();
    expect((await ingest()).links.failed).toBe(1);
    expect(Date.now() - started).toBeLessThan(1500);
    expect((await getDb().select().from(pdfLinks))[0].error).toMatch(/not a public address/);
  });

  it("records a stage's failure, waits before retrying it, and gives up after a few attempts", async () => {
    const missing = 'b'.repeat(64);
    await paperWithStoredPdf(missing, 'https://pdfs.invalid/nothing.pdf');
    const report = await ingest(OPTIONS);
    expect(report.stages.text).toEqual({ done: 0, failed: 1 });
    // The emails stage waits for the text it reads.
    expect(report.stages.emails).toEqual({ done: 0, failed: 0 });
    const [doc] = await getDb().select().from(pdfDocuments).where(eq(pdfDocuments.sha256, missing));
    expect(doc.stages.text).toMatchObject({ failedVersion: 1, attempts: 1 });
    expect(doc.stages.text.version).toBeUndefined();
    // Not due again until its retry time.
    expect((await ingest(OPTIONS)).documents).toBe(0);

    await getDb().execute(sql`
      update pdf_documents set stages = jsonb_set(stages, '{text,retryAt}', '"2000-01-01T00:00:00Z"')
       where sha256 = ${missing}`);
    expect((await ingest(OPTIONS)).stages.text.failed).toBe(1);
    await getDb().execute(sql`
      update pdf_documents set stages = jsonb_set(stages, '{text}', ${JSON.stringify({
        failedVersion: 1,
        attempts: MAX_ATTEMPTS,
        retryAt: '2000-01-01T00:00:00Z',
      })}::jsonb) where sha256 = ${missing}`);
    expect((await ingest(OPTIONS)).documents).toBe(0);
  }, 30_000);
});

describePoppler('authors by an email on the first page', () => {
  it('makes an account the author when it signs up, if its address says which one, with no claim', async () => {
    const paperId = await paperWithPdf();
    await ingest(OPTIONS);
    await signUp('ashish@ethz.ch');
    expect(await claimRow(paperId, 0)).toMatchObject({
      authorName: 'Ashish Vaswani',
      status: 'confirmed',
      method: 'email',
      verification: { email: 'ashish@ethz.ch', sha256: SHA },
    });
    // An account whose address isn't on the paper gets nothing, and its claim waits for an admin.
    const stranger = await signUp('someone@ethz.ch');
    expect(await claimRow(paperId, 1)).toBeNull();
    expect((await claim(stranger, 1)).body.claim).toMatchObject({ status: 'pending', method: 'manual' });
    // Nobody can take an author who is confirmed.
    expect((await claim(stranger, 0)).status).toBe(409);
  });

  it('makes existing accounts authors once ingest reads the PDF, or once they confirm the address', async () => {
    const paperId = await paperWithPdf();
    await signUp('noam@ethz.ch');
    const niki = await signUp('niki@ethz.ch');
    expect(await claimRow(paperId, 1)).toBeNull();

    await ingest(OPTIONS);
    expect(await claimRow(paperId, 1)).toMatchObject({ authorName: 'Noam Shazeer', status: 'confirmed' });
    // Niki's address on the paper isn't the one she signed up with.
    expect(await claimRow(paperId, 2)).toBeNull();

    const added = await api('POST', '/me/affiliations', { cookie: niki, body: { email: 'niki@inf.ethz.ch' } });
    expect(added.status).toBe(201);
    // An address added but not confirmed proves nothing.
    await claimByEmail({});
    expect(await claimRow(paperId, 2)).toBeNull();
    const code = /\b(\d{6})\b/.exec(lastMailTo('niki@inf.ethz.ch')!.subject)![1];
    const verified = await api('POST', `/me/affiliations/${added.body.id}/verify`, { cookie: niki, body: { code } });
    expect(verified.status).toBe(200);
    expect(await claimRow(paperId, 2)).toMatchObject({
      authorName: 'Niki Parmar',
      status: 'confirmed',
      verification: { email: 'niki@inf.ethz.ch', sha256: SHA },
    });
  });

  it('confirms at once a claim from an address that says no name, and a pending one once ingest reads it', async () => {
    const paperId = await paperWithPdf();
    const team = await signUp('brain-team@ethz.ch');
    // Claimed before the PDF was read: pending, then confirmed by ingest as the author it picked.
    expect((await claim(team, 2)).body.claim.status).toBe('pending');
    await ingest(OPTIONS);
    expect(await claimRow(paperId, 2)).toMatchObject({ status: 'confirmed', method: 'email' });

    // After ingest, a claim from an address on the paper is confirmed when made.
    const other = await api('DELETE', `/claims?${new URLSearchParams(PAPER)}`, { cookie: team });
    expect(other.status).toBe(200);
    expect((await claim(team, 1)).body.claim).toMatchObject({ status: 'confirmed', method: 'email' });
  });

  it('lets an automatic author step down, and does not make them the author again', async () => {
    const paperId = await paperWithPdf();
    await ingest(OPTIONS);
    const ashish = await signUp('ashish@ethz.ch');
    const query = new URLSearchParams(PAPER);
    expect((await api('DELETE', `/claims?${query}`, { cookie: ashish })).status).toBe(200);
    expect(await claimRow(paperId, 0)).toMatchObject({ status: 'declined' });

    await ingest({ ...OPTIONS, stages: ['emails'], force: true });
    await claimByEmail({});
    expect(await claimRow(paperId, 0)).toMatchObject({ status: 'declined' });
    // Claiming again is up to them.
    expect((await claim(ashish, 0)).body.claim).toMatchObject({ status: 'confirmed', method: 'email' });
  });

  it('never shows the PDF’s addresses, in an endpoint, the page’s data or its repo', async () => {
    const paperId = await paperWithPdf();
    await ingest(OPTIONS);
    const stranger = await signUp('someone@ethz.ch');
    const ashish = await signUp('ashish@ethz.ch');
    const team = await signUp('brain-team@ethz.ch');
    const query = new URLSearchParams(PAPER);
    const responses: unknown[] = [];
    responses.push((await claim(stranger, 1)).body, (await claim(team, 2)).body);
    for (const cookie of [stranger, ashish, team]) {
      responses.push((await api('GET', `/claims?${query}`, { cookie })).body);
    }
    responses.push((await api('GET', '/me', { cookie: stranger })).body);
    const paper = await getPaper(new Request(new URL(`/api/v1/papers/arxiv/1706.03762`, ORIGIN)), {
      params: Promise.resolve({ scheme: 'arxiv', value: ['1706.03762'] }),
    });
    responses.push(await paper.json());
    const found = await search(new Request(new URL(`/api/v1/search?q=attention`, ORIGIN)), {
      params: Promise.resolve({}),
    });
    responses.push(await found.json());
    const [current] = await getDb().select().from(pageCurrent).where(eq(pageCurrent.pageId, paperId));
    responses.push(current);
    const objects = await getDb().select().from(pageObjects).where(eq(pageObjects.pageId, paperId));
    responses.push(objects.map((o) => o.body.toString('latin1')).join('\n'));

    const visible = JSON.stringify(responses);
    expect(visible).toContain('Attention Is All You Need');
    for (const email of ON_PAPER) expect(visible).not.toContain(email);
    for (const name of ['ashish', 'noam', 'niki', 'brain-team']) expect(visible).not.toContain(`${name}@`);

    // The claim page learns only which of the viewer's own addresses are on the paper.
    const [strangerId, ashishId] = await Promise.all(
      [stranger, ashish].map(async (cookie) => (await api('GET', '/me', { cookie })).body.id as string),
    );
    expect(await ownAddressesOnPaper(paperId, strangerId)).toEqual({
      own: ['someone@ethz.ch'],
      onPaper: [],
      hasPdfEmails: true,
    });
    expect((await ownAddressesOnPaper(paperId, ashishId)).onPaper).toEqual(['ashish@ethz.ch']);
  });
});
