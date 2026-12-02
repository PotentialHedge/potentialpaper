import { describe, expect, it } from 'vitest';
import { linkChanges, versionChanges } from '@/server/pages/content';
import { htmlProblem, renderHtmlSection } from '@/server/pages/html';
import {
  pdfLinkFrom,
  planLayout,
  planLfs,
  planOwners,
  planPdfLinks,
  planVenueData,
} from '@/server/pages/layout-migration';
import { parseReviewFile, parseVenueFormsFile } from '@/lib/review-files';
import { parseVersionFile } from '@/lib/versions';
import {
  contentProblem,
  GITATTRIBUTES,
  layoutProblem,
  layoutVersionOf,
  parseLfsPointer,
  pathDenied,
  type PagePart,
  type Roles,
  sectionName,
} from '@/server/pages/rules';
import { joinSections, planSections, renderPart, sectionTitle, type SectionFile } from '@/server/pages/sections';

function sections(part: PagePart, files: Record<string, string>): SectionFile[] {
  return Object.entries(files).map(([name, text]) => {
    const path = `${part}/${name}`;
    return { path, name: sectionName(path, part)!, text };
  });
}

const NOBODY: Roles = { system: false, admin: false, verified: true, owner: false, claimed: false };

describe('the layout', () => {
  it('lets anyone verified write a demo folder, as the community section, and takes its files as they are', () => {
    expect(pathDenied('demos/spin/index.html', NOBODY)).toBeNull();
    expect(pathDenied('demos/spin/index.html', { ...NOBODY, verified: false })).toMatch(/institutional/);
    expect(pathDenied('demos/spin/index.html', { ...NOBODY, verified: false, system: true })).not.toBeNull();
    expect(contentProblem('demos/spin/index.html', '<script>alert(1)</script>')).toBeNull();
    expect(contentProblem('demos/spin/data.json', 'not json')).toBeNull();
    expect(contentProblem('demos/spin/app.js', 'x'.repeat(512 * 1024))).toBeNull();
    expect(contentProblem('demos/spin/app.js', 'x'.repeat(1024 * 1024 + 1))).toMatch(/larger/);
  });

  it('knows each file a page can hold by its name', () => {
    for (const path of [
      '.potentialpaper/metadata.json',
      'community/10-summary.md',
      'owners/05-results.html',
      'versions/v_k3x9q2ab.json',
      'versions/arxiv-v2.json',
      'links/10-code.json',
      'thumbnail.json',
      'thumbnail.png',
      'thumbnail.webp',
      '.gitattributes',
      'versions/v_k3x9q2ab.pdf',
      'demos/attention-3d/index.html',
      'demos/attention-3d/assets/shader.glsl',
    ]) {
      expect(layoutProblem(path), path).toBeNull();
    }
    for (const path of [
      'community/page.md',
      'community/1-summary.md',
      'community/10-Summary.md',
      'community/10-summary.txt',
      'links/code.json',
      'versions/V1.json',
      'pdf.json',
      'thumbnail.svg',
      'versions/v_k3x9q2ab.png',
      'paper.pdf',
      'notes.md',
      'demos/index.html',
      'demos/Spin/index.html',
      'demos/spin/logo.png',
      'demos/spin/LICENSE',
    ]) {
      expect(layoutProblem(path), path).not.toBeNull();
    }
  });
});

describe('HTML sections', () => {
  it('refuses what the allowlist does not have, and says what', () => {
    expect(
      htmlProblem('<p>Fine <a href="https://x.org">link</a> <img src="https://x.org/a.png" alt=""></p>'),
    ).toBeNull();
    expect(htmlProblem('<table><tr><td colspan="2">x</td></tr></table>')).toBeNull();
    expect(htmlProblem('<script>alert(1)</script>')).toMatch(/<script>/);
    expect(htmlProblem('<p onclick="x()">a</p>')).toMatch(/onclick/);
    expect(htmlProblem('<p style="color:red">a</p>')).toMatch(/style/);
    expect(htmlProblem('<a href="java\nscript:alert(1)">a</a>')).toMatch(/javascript/);
    expect(htmlProblem('<img src="http://x.org/a.png">')).toMatch(/http:/);
    expect(htmlProblem('<a href="//evil.example">a</a>')).toMatch(/\/\//);
    expect(htmlProblem('<iframe src="https://x.org"></iframe>')).toMatch(/iframe/);
    expect(contentProblem('community/20-figure.html', '<style>p{}</style>')).toMatch(/style/);
  });

  it('renders as a section: its <h1> the heading, the rest two levels down, links marked', () => {
    const html = renderHtmlSection(
      '<h1>Results</h1><h2>Table</h2><p><a href="https://x.org">x</a></p>',
      'author',
      3,
      'X',
    );
    expect(html).toContain('<h3 id="author-3" data-section="3">Results</h3>');
    expect(html).toContain('<h4>Table</h4>');
    expect(html).toContain('rel="nofollow ugc noopener"');
    expect(renderHtmlSection('<p>Hi</p>', 'author', 1, 'Code and data')).toContain('>Code and data</h3>');
  });
});

describe('section files', () => {
  const part = sections('community', {
    '10-summary.md': '# Summary\nIt works.\n',
    '20-critique.md': 'Too slow.\n',
    '30-figure.html': '<h1>Figure</h1><p>x</p>',
  });

  it('render in order, a section each, titled by heading or by name', () => {
    const html = renderPart(part, 'community')!;
    expect(html.match(/data-section="(\d)"/g)).toEqual(['data-section="1"', 'data-section="2"', 'data-section="3"']);
    expect(part.map(sectionTitle)).toEqual(['Summary', 'Critique', 'Figure']);
    expect(renderPart([], 'community')).toBeNull();
  });

  it('join into one text that names every section', () => {
    expect(joinSections(part.slice(0, 2))).toBe('# Summary\nIt works.\n\n# Critique\n\nToo slow.\n');
  });

  it('change one file when one section is edited', () => {
    expect(planSections(part, 'community', 1, 2, [{ title: null, text: 'Fast enough.' }])).toEqual([
      { path: 'community/20-critique.md', content: 'Fast enough.\n' },
    ]);
  });

  it('remove a file when its section is emptied', () => {
    expect(planSections(part, 'community', 0, 1, [])).toEqual([{ path: 'community/10-summary.md', content: null }]);
  });

  it('get a new file between their neighbours for a new heading', () => {
    const changes = planSections(part, 'community', 0, 1, [
      { title: 'Summary', text: '# Summary\nIt works.\n' },
      { title: 'Why it matters', text: '# Why it matters\nSpeed.\n' },
    ]);
    expect(changes).toEqual([{ path: 'community/15-why-it-matters.md', content: '# Why it matters\nSpeed.\n' }]);
  });

  it('are numbered again in tens when there is no room or they move', () => {
    const tight = sections('community', { '10-a.md': '# A\n', '11-b.md': '# B\n' });
    const changes = planSections(tight, 'community', 0, 1, [
      { title: 'A', text: '# A\n' },
      { title: 'New', text: '# New\n' },
    ]);
    expect(changes).toEqual([
      { path: 'community/11-b.md', content: null },
      { path: 'community/20-new.md', content: '# New\n' },
      { path: 'community/30-b.md', content: '# B\n' },
    ]);
    // Swapped: both files move.
    const swapped = planSections(tight, 'community', 0, 2, [
      { title: 'B', text: '# B\n' },
      { title: 'A', text: '# A\n' },
    ]);
    expect(swapped.filter((c) => c.content !== null).map((c) => c.path)).toEqual([
      'community/10-b.md',
      'community/20-a.md',
    ]);
  });

  it('start an empty part in tens', () => {
    const changes = planSections([], 'owners', 0, 0, [
      { title: 'TL;DR', text: '# TL;DR\n' },
      { title: 'Code and data', text: '# Code and data\n' },
    ]);
    expect(changes.map((c) => c.path)).toEqual(['owners/10-tl-dr.md', 'owners/20-code-and-data.md']);
  });
});

describe('versions and links as files', () => {
  it('write the versions that changed, and remove the ones gone', () => {
    const a = { id: 'v_aaaaaaaa', kind: 'preprint' as const, label: 'arXiv v1', date: '2026-01' };
    const b = { id: 'v_bbbbbbbb', kind: 'submitted' as const, label: 'ICLR 2027' };
    const changes = versionChanges([a, b], [{ ...a, label: 'arXiv v1 (first)' }]);
    expect(changes).toEqual([
      { path: 'versions/v_bbbbbbbb.json', content: null },
      {
        path: 'versions/v_aaaaaaaa.json',
        content: '{\n  "date": "2026-01",\n  "kind": "preprint",\n  "label": "arXiv v1 (first)"\n}\n',
      },
    ]);
  });

  it('name links by their order and label', () => {
    const changes = linkChanges(
      ['links/10-old.json', 'thumbnail.json'],
      [
        { label: 'Code', url: 'https://github.com/x/y' },
        { label: 'Project page', url: 'https://x.org' },
      ],
    );
    expect(changes.map((c) => [c.path, c.content === null])).toEqual([
      ['links/10-old.json', true],
      ['links/10-code.json', false],
      ['links/20-project-page.json', false],
    ]);
  });
});

describe('moving a page to the layout', () => {
  it('moves every file of the first layout, and nothing twice', () => {
    const old = new Map([
      ['metadata.json', '{}\n'],
      ['pdf.json', '{"x":1}\n'],
      ['thumbnail.json', '{}\n'],
      ['links.json', '[{"label":"Code","url":"https://github.com/x/y"}]\n'],
      ['versions.jsonl', '{"id":"v_aaaaaaaa","kind":"preprint","label":"arXiv v1"}\n'],
      ['community/page.md', 'Intro.\n\n## Summary\nIt works.\n\n### Detail\nMore.\n\n## Critique\n```\n## code\n```\n'],
      ['author/resources.json', '{}\n'],
      ['notes.txt', 'x'],
    ]);
    const { changes, left } = planLayout(old);
    expect(left).toEqual(['notes.txt']);
    const written = Object.fromEntries(changes.filter((c) => c.content !== null).map((c) => [c.path, c.content]));
    expect(Object.keys(written).sort()).toEqual([
      '.potentialpaper/metadata.json',
      '.potentialpaper/pdf.json',
      'community/10-introduction.md',
      'community/20-summary.md',
      'community/30-critique.md',
      'links/10-code.json',
      'versions/v_aaaaaaaa.json',
    ]);
    expect(JSON.parse(written['.potentialpaper/metadata.json']!)).toEqual({ layout: 2 });
    expect(written['community/20-summary.md']).toBe('# Summary\nIt works.\n\n## Detail\nMore.\n');
    expect(written['community/30-critique.md']).toBe('# Critique\n```\n## code\n```\n');
    expect(
      changes
        .filter((c) => c.content === null)
        .map((c) => c.path)
        .sort(),
    ).toEqual([
      'author/resources.json',
      'community/page.md',
      'links.json',
      'metadata.json',
      'pdf.json',
      'versions.jsonl',
    ]);
    const moved = new Map(Object.entries(written) as [string, string][]);
    moved.set('thumbnail.json', '{}\n');
    expect(planLayout(moved).changes).toEqual([]);
  });
});

describe('the move to Git LFS', () => {
  const sha = (c: string) => c.repeat(64);
  const files = new Map([
    ['.potentialpaper/metadata.json', '{}\n'],
    [
      '.potentialpaper/pdf.json',
      JSON.stringify({
        sha256: sha('a'),
        bytes: 1000,
        url: 'https://pdfs.example.org/pdf/a.pdf',
        source: 'https://openreview.net/forum?id=x',
        license: 'CC BY 4.0',
        fetchedAt: '2026-10-06T17:26:50.147Z',
      }),
    ],
    [
      'thumbnail.json',
      JSON.stringify({
        sha256: sha('b'),
        bytes: 20,
        type: 'image/gif',
        url: 'https://pdfs.example.org/thumbnail/b.gif',
        alt: 'A cube',
      }),
    ],
    [
      'versions/v_k3x9q2ab.json',
      JSON.stringify({
        kind: 'submitted',
        label: 'SPIGM',
        pdf: { sha256: sha('c'), bytes: 30, url: 'https://pdfs.example.org/pdf/c.pdf', license: 'CC BY 4.0' },
      }),
    ],
    ['versions/v_9q2mfk3x.json', JSON.stringify({ kind: 'preprint', label: 'arXiv v1' })],
  ]);

  it('turns each pointer in JSON into a pointer file, and keeps the rest of the JSON', () => {
    const { changes, stored } = planLfs(files);
    const after = new Map(files);
    for (const change of changes) {
      if (change.content === null) after.delete(change.path);
      else after.set(change.path, change.content);
    }
    expect(after.get('.gitattributes')).toBe(GITATTRIBUTES);
    expect(after.get('.potentialpaper/metadata.json')).toBe('{\n  "layout": 3\n}\n');
    expect(layoutVersionOf(after.get('.potentialpaper/metadata.json'))).toBe(3);
    expect(parseLfsPointer(after.get('.potentialpaper/paper.pdf')!)).toEqual({ sha256: sha('a'), bytes: 1000 });
    expect(JSON.parse(after.get('.potentialpaper/pdf.json')!)).toEqual({
      source: 'https://openreview.net/forum?id=x',
      license: 'CC BY 4.0',
      fetchedAt: '2026-10-06T17:26:50.147Z',
    });
    expect(parseLfsPointer(after.get('thumbnail.gif')!)).toEqual({ sha256: sha('b'), bytes: 20 });
    expect(JSON.parse(after.get('thumbnail.json')!)).toEqual({ alt: 'A cube' });
    expect(parseLfsPointer(after.get('versions/v_k3x9q2ab.pdf')!)).toEqual({ sha256: sha('c'), bytes: 30 });
    expect(JSON.parse(after.get('versions/v_k3x9q2ab.json')!)).toEqual({
      kind: 'submitted',
      label: 'SPIGM',
      pdf: { license: 'CC BY 4.0' },
    });
    expect(changes.some((c) => c.path === 'versions/v_9q2mfk3x.json')).toBe(false);
    // Layout 5 has no paper.pdf or pdf.json: that move was a wipe, not a plan.
    for (const [path, text] of after) {
      if (!path.startsWith('.potentialpaper/p')) expect(contentProblem(path, text), path).toBeNull();
    }
    expect(stored.map((f) => [f.sha256[0], f.type, f.url])).toEqual([
      ['a', 'application/pdf', 'https://pdfs.example.org/pdf/a.pdf'],
      ['b', 'image/gif', 'https://pdfs.example.org/thumbnail/b.gif'],
      ['c', 'application/pdf', 'https://pdfs.example.org/pdf/c.pdf'],
    ]);
    expect(planLfs(after)).toEqual({ changes: [], stored: [] });
  });
});

describe('the move to owners/', () => {
  it("moves each kind's owners' part to owners/, and says layout 4", () => {
    const paper = new Map([
      ['.potentialpaper/metadata.json', '{\n  "layout": 3\n}\n'],
      ['author/10-tl-dr.md', '# TL;DR\n'],
      ['author/plugins.json', '{"panels":[]}\n'],
      ['community/10-summary.md', '# Summary\n'],
    ]);
    const changes = planOwners('paper', paper);
    expect(changes).toEqual([
      { path: 'author/10-tl-dr.md', content: null },
      { path: 'owners/10-tl-dr.md', content: '# TL;DR\n' },
      { path: 'author/plugins.json', content: null },
      { path: 'owners/plugins.json', content: '{"panels":[]}\n' },
      { path: '.potentialpaper/metadata.json', content: '{\n  "layout": 4\n}\n' },
    ]);
    const venue = new Map([
      ['.potentialpaper/metadata.json', '{"layout":3,"kind":"venue","key":"iclr"}\n'],
      ['organizers/links.jsonl', '\n'],
    ]);
    expect(planOwners('venue', venue).map((c) => c.path)).toEqual([
      'organizers/links.jsonl',
      'owners/links.jsonl',
      '.potentialpaper/metadata.json',
    ]);
    // A category has no owners' part, but still says its layout; a page that says 4 is left alone.
    expect(
      planOwners('category', new Map([['.potentialpaper/metadata.json', '{"layout":3}']])).map((c) => c.path),
    ).toEqual(['.potentialpaper/metadata.json']);
    expect(planOwners('paper', new Map([['.potentialpaper/metadata.json', '{"layout":4}']]))).toEqual([]);
  });
});

describe('the move to venue pages (layout 7)', () => {
  const SOURCE = 'openreview:ICLR.cc/2027/Conference';
  const FORMS = {
    forms: {
      Official_Review: { label: 'Official review', fields: [{ key: 'rating', label: 'Rating', type: 'score' }] },
    },
    url: 'https://openreview.net/group?id=ICLR.cc/2027/Conference',
    license: 'CC-BY-4.0',
  };
  const context = {
    forms: new Map([[SOURCE, FORMS as never]]),
    pageOf: (source: string) => (source === SOURCE ? 'iclr/2027' : null),
  };
  const metadata = (kind: string) => `{\n  "layout": 6,\n  "kind": "${kind}",\n  "key": "k"\n}\n`;

  it("gives a venue page its sources' forms", () => {
    const venue = new Map([
      ['.potentialpaper/metadata.json', metadata('venue')],
      ['venue.json', JSON.stringify({ name: 'ICLR 2027', sources: [SOURCE, 'openreview:Other/2027/Conference'] })],
    ]);
    const changes = planVenueData({ kind: 'venue' }, venue, context);
    expect(changes.map((c) => c.path)).toEqual(['.potentialpaper/metadata.json', 'forms.json']);
    expect(layoutVersionOf(changes[0].content!)).toBe(7);
    expect(parseVenueFormsFile(changes[1].content!)).toEqual({
      file: { schema: 'venue-forms/1', sources: { [SOURCE]: FORMS } },
    });
    // The series, which lists no source, only says its layout; a page at layout 7 is left alone.
    expect(
      planVenueData(
        { kind: 'venue' },
        new Map([
          ['.potentialpaper/metadata.json', metadata('venue')],
          ['venue.json', '{"name":"ICLR"}'],
        ]),
        context,
      ).map((c) => c.path),
    ).toEqual(['.potentialpaper/metadata.json']);
    expect(
      planVenueData({ kind: 'venue' }, new Map([['.potentialpaper/metadata.json', '{"layout":7}']]), context),
    ).toEqual([]);
  });

  it("keeps a paper's submissions by their venue's id, and names the venue's page", () => {
    const submission = {
      schema: 'submission/1',
      id: 'Abc',
      venue: {
        id: 'ICLR.cc/2027/Conference',
        name: 'ICLR 2027',
        url: 'https://openreview.net/group?id=ICLR.cc/2027/Conference',
      },
      number: 7,
      url: 'https://openreview.net/forum?id=Abc',
      license: 'CC-BY-4.0',
    };
    const workshop = {
      ...submission,
      id: 'Def',
      venue: { id: 'ICLR.cc/2027/Workshop/X', name: 'X @ ICLR', url: null },
    };
    const forum = 'https://openreview.net/forum?id=Abc';
    const version = {
      kind: 'submitted',
      label: 'ICLR 2027',
      submissions: [
        { venue: 'ICLR 2027', status: 'accepted', url: forum, reviews: 'openreview/abc' },
        { venue: 'X @ ICLR', reviews: 'openreview/def' },
        { venue: 'NeurIPS 2026' },
      ],
    };
    const paper = new Map([
      ['.potentialpaper/metadata.json', metadata('paper')],
      ['reviews/openreview/abc/submission.json', JSON.stringify(submission)],
      ['reviews/openreview/abc/forms.json', JSON.stringify({ schema: 'forms/1', ...FORMS })],
      ['reviews/openreview/def/submission.json', JSON.stringify(workshop)],
      ['versions/v_a.json', JSON.stringify(version)],
    ]);
    const changes = new Map(planVenueData({ kind: 'paper' }, paper, context).map((c) => [c.path, c.content]));
    expect([...changes.keys()].sort()).toEqual([
      '.potentialpaper/metadata.json',
      'reviews/openreview/abc/forms.json',
      'reviews/openreview/abc/submission.json',
      'reviews/openreview/def/submission.json',
      'versions/v_a.json',
    ]);
    expect(changes.get('reviews/openreview/abc/forms.json')).toBeNull();
    const moved = parseReviewFile('submission', changes.get('reviews/openreview/abc/submission.json')!);
    expect(moved).toEqual({
      file: { ...submission, schema: 'submission/2', venue: { id: 'ICLR.cc/2027/Conference' } },
    });
    const parsed = parseVersionFile('v_a', changes.get('versions/v_a.json')!);
    expect('version' in parsed && parsed.version.submissions).toEqual([
      { page: 'iclr/2027', status: 'accepted', url: forum, reviews: 'openreview/abc' },
      // A venue with no page, and one nobody imported, keep their names.
      { venue: 'X @ ICLR', reviews: 'openreview/def' },
      { venue: 'NeurIPS 2026' },
    ]);
    // Done: nothing more to move.
    const after = new Map(paper);
    for (const [path, content] of changes) {
      if (content === null) after.delete(path);
      else after.set(path, content);
    }
    expect(planVenueData({ kind: 'paper' }, after, context)).toEqual([]);
  });
});

describe('the move to PDF links (layout 8)', () => {
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);
  const C = 'c'.repeat(64);
  const pointer = (sha: string, size: number) =>
    `version https://git-lfs.github.com/spec/v1\noid sha256:${sha}\nsize ${size}\n`;
  const r2 = (sha: string) => `https://pdfs.example.org/pdf/${sha}.pdf`;
  const metadata = (kind: string, layout = 7) => `{\n  "layout": ${layout},\n  "kind": "${kind}",\n  "key": "k"\n}\n`;
  const context = { storedAt: (sha: string) => (sha === C ? undefined : r2(sha)), readme: '# T\n\nnew\n' };

  it('links to where a PDF was copied from when that is the PDF, else to the copy here', () => {
    expect(pdfLinkFrom('https://openreview.net/pdf?id=Abc')).toBe('https://openreview.net/pdf?id=Abc');
    expect(pdfLinkFrom('https://arxiv.org/abs/1706.03762v2')).toBe('https://arxiv.org/pdf/1706.03762v2');
    expect(pdfLinkFrom('https://export.arxiv.org/pdf/1706.03762.pdf')).toBe('https://arxiv.org/pdf/1706.03762');
    expect(pdfLinkFrom('https://proceedings.mlr.press/v202/x23a/x23a.pdf')).toBe(
      'https://proceedings.mlr.press/v202/x23a/x23a.pdf',
    );
    expect(pdfLinkFrom('https://openreview.net/forum?id=Abc')).toBe('https://openreview.net/pdf?id=Abc');
    expect(pdfLinkFrom('https://openreview.net/group?id=ICLR.cc')).toBeNull();
    expect(pdfLinkFrom('http://example.org/a.pdf')).toBeNull();
    expect(pdfLinkFrom(undefined)).toBeNull();
  });

  it("moves each version's PDF into its file as a link, with the bytes it is known to hold", () => {
    const files = new Map([
      ['.potentialpaper/metadata.json', metadata('paper')],
      ['README.md', '# T\n\nold\n'],
      [
        'versions/v_a.json',
        '{\n  "kind": "submitted",\n  "label": "ICLR",\n  "pdf": {\n    "source": "https://openreview.net/pdf?id=Abc",\n    "license": "CC BY 4.0"\n  }\n}\n',
      ],
      ['versions/v_a.pdf', pointer(A, 10)],
      ['versions/v_b.json', '{\n  "kind": "other",\n  "label": "Upload"\n}\n'],
      ['versions/v_b.pdf', pointer(B, 20)],
      ['versions/v_c.json', '{\n  "kind": "other",\n  "label": "Lost"\n}\n'],
      ['versions/v_c.pdf', pointer(C, 30)],
      ['versions/v_d.json', '{\n  "kind": "other",\n  "label": "None"\n}\n'],
    ]);
    const { changes, links } = planPdfLinks({ kind: 'paper' }, files, context);
    const after = new Map(files);
    for (const change of changes) {
      if (change.content === null) after.delete(change.path);
      else after.set(change.path, change.content);
    }
    expect(layoutVersionOf(after.get('.potentialpaper/metadata.json'))).toBe(8);
    expect([...after.keys()].filter((path) => path.endsWith('.pdf'))).toEqual([]);
    expect(after.get('README.md')).toBe(context.readme);
    const pdfOf = (id: string) => {
      const parsed = parseVersionFile(id, after.get(`versions/${id}.json`)!);
      return 'version' in parsed ? parsed.version.pdf : 'problem';
    };
    // Copied from OpenReview's PDF: linked there, its source said once, as the link.
    expect(pdfOf('v_a')).toEqual({ url: 'https://openreview.net/pdf?id=Abc', license: 'CC BY 4.0' });
    // Uploaded here: linked to its copy in R2.
    expect(pdfOf('v_b')).toEqual({ url: r2(B) });
    // Never stored here, with nowhere to link: it showed nothing, and has nothing.
    expect(pdfOf('v_c')).toBeUndefined();
    expect(pdfOf('v_d')).toBeUndefined();
    expect(changes.some((c) => c.path === 'versions/v_d.json')).toBe(false);
    expect(links).toEqual([
      { url: 'https://openreview.net/pdf?id=Abc', sha256: A, bytes: 10 },
      { url: r2(B), sha256: B, bytes: 20 },
    ]);
    for (const [path, text] of after) if (path.startsWith('versions/')) expect(contentProblem(path, text)).toBeNull();
  });

  it('only says the layout on other kinds, and leaves a page at layout 8 alone', () => {
    const venue = new Map([['.potentialpaper/metadata.json', metadata('venue')]]);
    expect(planPdfLinks({ kind: 'venue' }, venue, context).changes.map((c) => c.path)).toEqual([
      '.potentialpaper/metadata.json',
    ]);
    const moved = new Map([['.potentialpaper/metadata.json', metadata('paper', 8)]]);
    expect(planPdfLinks({ kind: 'paper' }, moved, context)).toEqual({ changes: [], links: [] });
  });
});
