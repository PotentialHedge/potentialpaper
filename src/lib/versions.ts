/**
 * The versions of a paper: a preprint, its workshop and conference submissions, the camera-ready, a journal
 * version. A paper is one work (DESIGN.md §3), and each version is a file of the page's repo,
 * `versions/<id>.json`, so they get history, diffs, revert and blame like the rest of the page. Each can link to its own PDF,
 * which is how two versions are compared, and carry the evidence that it is what it says.
 *
 * Pure, so the server, the editor and the tests share it.
 */
import { z } from 'zod';
import { evidenceProblem, MAX_EVIDENCE } from './evidence';
import { keyProblem } from './kinds';
import { httpUrl } from './paper-links';
import { STATUS_LABELS, SUBMISSION_STATUSES, type SubmissionStatus } from './submissions';

/**
 * What text a version is. Where it went is not a kind: a version sent to a workshop and then a conference is one
 * `submitted` version with two submissions.
 */
export const VERSION_KINDS = ['preprint', 'submitted', 'camera-ready', 'journal', 'other'] as const;
export type VersionKind = (typeof VERSION_KINDS)[number];

export const VERSION_KIND_LABELS: Record<VersionKind, string> = {
  preprint: 'Preprint',
  submitted: 'Submitted',
  'camera-ready': 'Camera-ready',
  journal: 'Journal',
  other: 'Other',
};

/**
 * A version sent to a venue, and what the venue decided: the one place a decision is kept (DESIGN.md §3). A bot
 * that imports the venue's reviews names their folder in `reviews`; only that bot and admins change such an entry.
 */
export interface VersionSubmission {
  /**
   * The venue as people say it: "ICLR 2027", "SPIGM @ ICML 2026", for a venue with no page here. An entry naming a
   * venue page (`page`) has none in its file; the projection fills it in from the page's name (`page_current.versions`).
   */
  venue?: string;
  /**
   * The venue's page, by its key: `neurips/2026`. Its name is kept there once, and shown here. Exactly one of `venue`
   * and `page` is in a file; an imported entry (one with `reviews`) names its venue's page.
   */
  page?: string;
  status?: SubmissionStatus;
  /** As the venue words it: "Accept (Poster)", "Reject". */
  decision?: string;
  /**
   * Where it is presented, for a venue held in several places at once: "Sydney". With a venue page that lists
   * `locations`, one of them or its first part ("Sydney" for "Sydney, Australia"), kept and shown in that short form.
   */
  site?: string;
  /**
   * When and where it is presented there: its poster session, its oral, each with its room and, for a poster, its
   * board. Written by the bot that imports the venue's schedule (`server/import-presentations.ts`), and kept when an
   * import of its reviews, which doesn't know them, rewrites the entry.
   */
  presentations?: Presentation[];
  /** Its number at the venue. */
  number?: number;
  /** Where it is at the venue: its forum. */
  url?: string;
  /** The folder of the venue's reviews, `<source>/<submission>` under `reviews/`, when a bot imported them. */
  reviews?: string;
  evidence?: string[];
}

/**
 * One time a submission is presented at its venue: a poster session or an oral. Times are local to where it is held,
 * with that place's offset (`2026-12-08T10:00:00+11:00` in Sydney), so they show as the venue's own clock says them,
 * wherever the reader is and whichever machine draws the page.
 */
export interface Presentation {
  /** "Poster", "Oral". */
  kind: string;
  /** "Sydney Poster Session 1". */
  session?: string;
  /** "Hall 1 - 4". */
  room?: string;
  /** Its poster board: "#S2609". */
  board?: string;
  start: string;
  end?: string;
  /** Its page in the venue's own schedule. */
  url?: string;
}

/**
 * A version's PDF: a link to it, in the version's file as `"pdf": { "url", "source", "license" }`. The link is
 * wherever the PDF is (arXiv, OpenReview, a proceedings site), or its address here when it was uploaded (R2, by its
 * SHA-256). The ingest service fetches it and keeps only what it derives (`server/pdfs/ingest.ts`).
 *
 * Before layout 8 a version's PDF was a Git LFS file beside its file, `versions/<id>.pdf`, and the version's file said
 * only its `source` and `license`. Such a version, until `pages:migrate-pdf-links` moves it, is read with the
 * pointer's `sha256` and `bytes` and its stored address as `url`, and written back the same way.
 */
export interface VersionPdf {
  /** Where the PDF is: `https:`, or a path on this site for an upload in development. */
  url: string;
  /** Where it was copied from, when that is not `url`. */
  source?: string;
  license?: string;
  /** Only on a version whose PDF is still `versions/<id>.pdf` (Git LFS, before layout 8). */
  sha256?: string;
  bytes?: number;
}

/** What a version's file says about its PDF: its link, and where it came from and under what license. */
export type VersionPdfInfo = Partial<Pick<VersionPdf, 'url' | 'source' | 'license'>>;

export interface PaperVersion {
  /** Stable, so the compare page's links keep working when versions are added or reordered. */
  id: string;
  /** What the version is: "ICML 2026 Workshop on Structured Probabilistic Inference", "arXiv v2". */
  label: string;
  kind: VersionKind;
  /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD`: when it was submitted, or made public. */
  date?: string;
  /** Where it was sent, and what became of it there, oldest first. */
  submissions?: VersionSubmission[];
  /** The title it had, when not the paper's. */
  title?: string;
  abstract?: string;
  /** Where the version is: its forum, its arXiv page, its proceedings page. */
  url?: string;
  pdf?: VersionPdf;
  /** What changed from the version before, in a sentence or two. */
  note?: string;
  /** Addresses that back it up (`lib/evidence.ts`). */
  evidence?: string[];
}

export const MAX_VERSIONS = 50;
export const MAX_VERSION_LABEL = 160;
export const MAX_VERSION_DECISION = 120;
export const MAX_VERSION_TITLE = 400;
export const MAX_VERSION_ABSTRACT = 6000;
export const MAX_VERSION_NOTE = 2000;
export const MAX_SUBMISSIONS = 10;
export const MAX_VENUE = 200;
export const MAX_SITE = 100;
export const MAX_PRESENTATIONS = 10;
const MAX_URL = 2000;

/**
 * A version's id, which is also its file's name. Ids made here look like `v_k3x9q2ab`; a person adding a
 * file by hand may name it as they like within this.
 */
export const VERSION_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
/** `openreview/abc123`: a folder under `reviews/` (`lib/review-files.ts`). */
export const REVIEWS_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9_-]+$/;
const DATE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/;
/** A local time with its offset, to the minute or second: `2026-12-08T10:00:00+11:00`. */
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)$/;

/** Free text: not blank, and no control characters but newlines. */
function text(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim() !== '' && !/\p{Cc}/u.test(value.replace(/\n/g, '')));
}

const evidenceSchema = z
  .array(
    z.string().superRefine((url, ctx) => {
      const problem = evidenceProblem(url);
      if (problem) ctx.addIssue({ code: 'custom', message: `has evidence that ${problem}` });
    }),
  )
  .max(MAX_EVIDENCE, { error: `has more than ${MAX_EVIDENCE} pieces of evidence` })
  .meta({
    description: `Up to ${MAX_EVIDENCE} https addresses (or files uploaded here) that back the version up: its forum, the venue's list of accepted papers.`,
  });

const localTime = z.string().regex(LOCAL_TIME);

/** One `presentations` item of a submission entry (`Presentation`). */
export const presentationSchema = z.strictObject({
  kind: text(40).meta({ description: 'What it is: "Poster", "Oral".' }),
  session: text(200).optional().meta({ description: 'The session: "Sydney Poster Session 1".' }),
  room: text(200).optional().meta({ description: 'Where it is held: "Hall 1 - 4".' }),
  board: text(40).optional().meta({ description: 'Its poster board: "#S2609".' }),
  start: localTime.meta({
    description: 'When it starts, local to where it is held, with that offset: "2026-12-08T10:00:00+11:00".',
  }),
  end: localTime.optional().meta({ description: 'When it ends, as "start".' }),
  url: httpUrl(MAX_URL).optional().meta({ description: "Its page in the venue's schedule." }),
});

/** What a version is, as its file and the site both have it, but for its id and PDF. */
const versionShape = {
  label: text(MAX_VERSION_LABEL).meta({
    description: 'What the version is: "ICML 2026 Workshop on Structured Probabilistic Inference", "arXiv v2".',
  }),
  kind: z.enum(VERSION_KINDS).meta({ description: 'What kind of version it is.' }),
  date: z
    .string()
    .regex(DATE)
    .optional()
    .meta({ description: 'When it was submitted, or made public: YYYY, YYYY-MM or YYYY-MM-DD.' }),
  submissions: z
    .array(
      z
        .strictObject({
          venue: text(MAX_VENUE)
            .optional()
            .meta({ description: 'The venue as people say it: "ICLR 2027", for a venue with no page here.' }),
          page: z
            .string()
            .max(MAX_VENUE)
            .refine((key) => keyProblem('venue', key) === null, {
              message: 'is not a venue page key, like neurips/2026',
            })
            .optional()
            .meta({
              description:
                'The venue\'s page here, by its key: "neurips/2026" for /v/neurips/2026. The page shows its name. Give this or "venue", not both.',
            }),
          status: z
            .enum(SUBMISSION_STATUSES)
            .optional()
            .meta({ description: `Where it stands there: ${SUBMISSION_STATUSES.join(', ')}.` }),
          decision: text(MAX_VERSION_DECISION)
            .optional()
            .meta({ description: 'The decision as the venue words it: "Accept (Poster)", "Reject".' }),
          site: text(MAX_SITE).optional().meta({
            description:
              'Where it is presented, for a venue held in several places at once: "Sydney". With a venue page that lists locations, one of them or its first part ("Sydney" for "Sydney, Australia").',
          }),
          presentations: z.array(presentationSchema).max(MAX_PRESENTATIONS).optional().meta({
            description:
              "When and where it is presented at the venue: its poster session, its oral. Set by the bot that imports the venue's schedule.",
          }),
          number: z.number().int().positive().optional().meta({ description: 'Its number at the venue.' }),
          url: httpUrl(MAX_URL).optional().meta({ description: 'Where it is at the venue: its forum.' }),
          reviews: z.string().regex(REVIEWS_KEY).optional().meta({
            description:
              'The folder of its imported reviews, <source>/<submission> under reviews/. Set by the bot that imports them; only it and admins change this entry.',
          }),
          evidence: evidenceSchema.optional(),
        })
        .refine((s) => (s.venue === undefined) !== (s.page === undefined), {
          message: 'names its venue by “venue” or “page”, one of the two',
        }),
    )
    .max(MAX_SUBMISSIONS)
    .optional()
    .meta({ description: 'Where this version was sent, and what each venue decided, oldest first.' }),
  title: text(MAX_VERSION_TITLE).optional().meta({ description: "The title it had, when not the paper's." }),
  abstract: text(MAX_VERSION_ABSTRACT).optional().meta({ description: "Its abstract, when not the paper's." }),
  url: httpUrl(MAX_URL)
    .optional()
    .meta({ description: 'Where the version is: its forum, its arXiv page, its proceedings page.' }),
  note: text(MAX_VERSION_NOTE)
    .optional()
    .meta({ description: 'What changed from the version before, in a sentence or two.' }),
  evidence: evidenceSchema.optional(),
};

/** What each field's problem is called, so a refusal says what to fix rather than how the check failed. */
const FIELD_PROBLEMS: Record<string, string> = {
  id: 'needs an id like v_k3x9q2ab',
  label: `needs a label of 1 to ${MAX_VERSION_LABEL} characters`,
  kind: `needs a kind: ${VERSION_KINDS.join(', ')}`,
  date: 'needs a date as YYYY, YYYY-MM or YYYY-MM-DD',
  submissions: `has a bad submission: each needs a venue (“venue”, or a venue page's key as “page”), and a status of ${SUBMISSION_STATUSES.join(', ')}`,
  title: 'has a bad title',
  abstract: 'has a bad abstract',
  note: 'has a bad note',
  url: 'needs an http or https address',
};

const PDF_PROBLEMS: Record<string, string> = {
  sha256: 'has a PDF with a bad SHA-256',
  bytes: 'has a PDF with a bad size',
  url: 'has a PDF whose “url” is not an https address',
  source: 'has a PDF with a bad source',
  license: 'has a PDF with a bad license',
};

function firstProblem(error: z.ZodError): string {
  const issue = error.issues[0];
  const [field, sub] = issue.path.map(String);
  if (issue.code === 'unrecognized_keys') {
    return field === 'pdf'
      ? `has “pdf.${issue.keys[0]}”; “pdf” says its “url”, and where it came from (“source”) and its “license”`
      : `has an unknown field “${issue.keys[0]}”`;
  }
  if (field === undefined) return 'is not an object';
  if (field === 'pdf') return (sub && PDF_PROBLEMS[sub]) ?? 'has a “pdf” that is not an object';
  if (field === 'evidence')
    return issue.code === 'custom' || issue.code === 'too_big' ? issue.message : 'has evidence that is not an address';
  return FIELD_PROBLEMS[field] ?? issue.message;
}

/** A PDF's link: `https:`, or a path on this site (an upload in development, which has no R2). */
const pdfUrl = z
  .string()
  .max(MAX_URL)
  .refine((url) => /^\/[^/\\]/.test(url) || URL.parse(url)?.protocol === 'https:')
  .meta({ format: 'uri-reference' });

/** Why this can't be a PDF's link, or `null`. */
export function pdfUrlProblem(url: string): string | null {
  return pdfUrl.safeParse(url).success ? null : 'needs an https address';
}

const pdfSourceShape = {
  source: httpUrl(MAX_URL).optional().meta({ description: 'Where the PDF was copied from, when that is not its url.' }),
  license: text(100).optional().meta({ description: 'The license it is shared under, such as "CC BY 4.0".' }),
};

/** A version as the site holds it: with its id, and its PDF's link. */
const paperVersionSchema = z.strictObject({
  id: z.string().regex(VERSION_ID),
  ...versionShape,
  pdf: z
    .strictObject({
      url: pdfUrl,
      ...pdfSourceShape,
      sha256: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
      bytes: z.number().int().positive().optional(),
    })
    .optional(),
});

/**
 * A `versions/<id>.json`: the one definition, which both checks the file and is the JSON Schema editors and the
 * pre-commit hook check it with (`server/pages/schemas.ts`). The id is the file's name. `pdf.url` is the link to the
 * version's PDF; a file from before layout 8 has none, as its PDF is `versions/<id>.pdf` beside it.
 */
export const versionFileSchema = z
  .strictObject({
    ...versionShape,
    pdf: z
      .strictObject({
        url: pdfUrl.optional().meta({
          description:
            'The link to the PDF: https://arxiv.org/pdf/2606.18022v1, https://openreview.net/pdf?id=…, or the address an upload to the site answered.',
        }),
        ...pdfSourceShape,
      })
      .optional()
      .meta({ description: "The version's PDF: its link, and its license when known." }),
  })
  .meta({
    title: 'Version',
    description:
      "A version of the paper: a preprint, a submission, the camera-ready. The file's name is its id, like v_k3x9q2ab.json.",
  });

/** A version's problem, or `null`. */
export function versionProblem(value: unknown): string | null {
  const parsed = paperVersionSchema.safeParse(value);
  return parsed.success ? null : firstProblem(parsed.error);
}

/**
 * The version in `versions/<id>.json`, with its PDF when the file links to one, and what the file says about the
 * PDF; or why it isn't one. The id is the file's name, not a field. A file without `pdf.url` may still have a PDF
 * from before layout 8, `versions/<id>.pdf` beside it, which `server/pages/content.ts` reads with `pdfInfo`.
 */
export function parseVersionFile(
  id: string,
  text: string,
): { version: PaperVersion; pdfInfo: VersionPdfInfo } | { problem: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { problem: 'is not valid JSON' };
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { problem: 'is not a JSON object' };
  if ('id' in value) return { problem: 'takes its id from its file name, so leave “id” out' };
  if (!VERSION_ID.test(id)) return { problem: FIELD_PROBLEMS.id };
  const parsed = versionFileSchema.safeParse(value);
  if (!parsed.success) return { problem: firstProblem(parsed.error) };
  const { pdf, ...rest } = value as Record<string, unknown>;
  const version = { id, ...rest } as PaperVersion;
  const { url, source, license } = (pdf ?? {}) as VersionPdfInfo;
  const pdfInfo = { ...(url ? { url } : {}), ...(source ? { source } : {}), ...(license ? { license } : {}) };
  if (url) version.pdf = pdfInfo as VersionPdf;
  return { version, pdfInfo };
}

/** Fields in a fixed order, so that a file only changes where the version does. The id is the file's name. */
const ORDER: (keyof PaperVersion)[] = [
  'date',
  'kind',
  'label',
  'submissions',
  'title',
  'url',
  'pdf',
  'evidence',
  'note',
  'abstract',
];

/**
 * A version's file: a field to a line, so two people changing different fields of it merge. Its PDF is its link;
 * one still kept as `versions/<id>.pdf` (`sha256`, before layout 8) keeps only its source and license here.
 */
export function encodeVersionFile(version: PaperVersion): string {
  const ordered: Record<string, unknown> = {};
  for (const key of ORDER) {
    if (key === 'pdf') {
      const { url: link, source, license, sha256 } = version.pdf ?? {};
      const url = sha256 ? undefined : link;
      // The link is where it came from, unless it was copied from elsewhere.
      const from = source && source !== url ? source : undefined;
      if (url || from || license)
        ordered.pdf = { ...(url ? { url } : {}), ...(from ? { source: from } : {}), ...(license ? { license } : {}) };
    } else if (version[key] !== undefined) {
      ordered[key] = version[key];
    }
  }
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/** Oldest first; undated versions last, in the order they were given. */
export function sortVersions<T extends Pick<PaperVersion, 'date'>>(versions: readonly T[]): T[] {
  return versions
    .map((version, index) => ({ version, index }))
    .sort((a, b) => {
      const x = a.version.date ?? '9999';
      const y = b.version.date ?? '9999';
      return x < y ? -1 : x > y ? 1 : a.index - b.index;
    })
    .map(({ version }) => version);
}

/** "Accepted · Poster", "Under review", or `null`. */
export function submissionStanding(submission: Pick<VersionSubmission, 'status' | 'decision'>): string | null {
  const status = submission.status ? STATUS_LABELS[submission.status] : null;
  // "Accept (Oral)" already says accepted.
  const stem = status
    ?.toLowerCase()
    .replace(/(ed|n)$/, '')
    .slice(0, 6);
  if (status && submission.decision && !submission.decision.toLowerCase().includes(stem!)) {
    return `${status} · ${submission.decision}`;
  }
  return submission.decision ?? status;
}

/**
 * The venue's name as a submission shows it: `venue`, which the projection fills in from the page an entry names, or
 * the page's key where it has not been.
 */
export function venueOf(submission: Pick<VersionSubmission, 'venue' | 'page'>): string {
  return submission.venue ?? submission.page ?? '';
}

/**
 * The submissions with each one naming a venue page given that page's name as `venue`, and its `site` in the short
 * form the page's locations give it (`siteAt`), as the page shows them; `names` maps a page's key to its name, and
 * `locations` to its `locations`. Pure: the projection reads both (`server/pages/projections.ts`).
 */
export function withVenueNames<T extends Pick<PaperVersion, 'submissions'>>(
  versions: readonly T[],
  names: ReadonlyMap<string, string>,
  locations: ReadonlyMap<string, readonly string[]> = new Map(),
): T[] {
  const shown = (s: VersionSubmission, page: string): VersionSubmission => {
    // A site the page's locations no longer have (they changed after it was written) shows as written, until the
    // next import or edit puts it right.
    const site = s.site && (siteAt(s.site, locations.get(page)) ?? s.site);
    return { ...s, venue: names.get(page) ?? page, ...(site ? { site } : {}) };
  };
  return versions.map((version) =>
    version.submissions?.some((s) => s.page)
      ? { ...version, submissions: version.submissions.map((s) => (s.page ? shown(s, s.page) : s)) }
      : version,
  );
}

/**
 * A submission's `site` as kept, given its venue page's `locations` ("Sydney, Australia"): the short form, the
 * location's first comma-separated part as the page words it ("Sydney"), for a site that is a location or its short
 * form in any case. `null` when it is neither; the site as given when the page lists no locations.
 */
export function siteAt(site: string, locations: readonly string[] | undefined): string | null {
  const plain = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
  const wanted = plain(site);
  if (!locations || locations.length === 0) return site;
  for (const location of locations) {
    const short = location.split(',')[0].trim();
    if (wanted === plain(location) || wanted === plain(short)) return short;
  }
  return null;
}

/** The venue pages a version's submissions name, by key. */
export function venuePagesOf(versions: readonly Pick<PaperVersion, 'submissions'>[]): string[] {
  return [...new Set(versions.flatMap((v) => (v.submissions ?? []).flatMap((s) => (s.page ? [s.page] : []))))];
}

/** "ICLR 2027: Accepted · Poster", each of a version's submissions, or `null` for a version sent nowhere. */
export function versionStanding(version: Pick<PaperVersion, 'submissions'>): string | null {
  const parts = (version.submissions ?? []).map((s) => {
    const name = venueOf(s);
    const standing = submissionStanding(s);
    return standing ? `${name}: ${standing}` : name;
  });
  return parts.length > 0 ? parts.join('; ') : null;
}

/**
 * The paper's PDF: the newest version's that has one. Every PDF belongs to a version, so the page links to the
 * latest text it has.
 */
export function paperPdfOf<T extends Pick<PaperVersion, 'date' | 'pdf'>>(versions: readonly T[]): VersionPdf | null {
  const sorted = sortVersions(versions);
  for (let i = sorted.length - 1; i >= 0; i -= 1) if (sorted[i].pdf) return sorted[i].pdf!;
  return null;
}

/** "14 Jun 2026", "Jun 2026" or "2026". */
export function formatVersionDate(date: string | undefined): string | null {
  if (!date) return null;
  const [year, month, day] = date.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (!month) return String(year);
  if (!day) return `${months[month - 1]} ${year}`;
  return `${day} ${months[month - 1]} ${year}`;
}

const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** A new version's id. Random, so two people adding versions at once don't collide. */
export function newVersionId(random: () => number = Math.random): string {
  let id = 'v_';
  for (let i = 0; i < 8; i += 1) id += ID_ALPHABET[Math.floor(random() * ID_ALPHABET.length)];
  return id;
}

/** A title as matched across venues: accents, case and punctuation dropped. */
export function normalizeTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
