/**
 * Whether two papers are the same work, one a version of the other (a preprint and its conference version, a
 * revision, a retitled resubmission), as TypeSafe's JEV decision model (`/v1/decisions`, through nano-gpt) judges
 * from their titles, abstracts and authors. It decides what "Add as a version" may do without an admin
 * (`app/new/paper`, `server/version-requests.ts`):
 *
 * - a reader's "Add as a version" is merged at once at {@link ACCEPT_VERSION} or above, and otherwise waits for an
 *   admin, who is mailed;
 * - the "Add it?" page merges a paper into the one paper it suggests that scores {@link AUTO_MERGE} or above, when
 *   no other does, without asking.
 *
 * Measured on 189 pairs from production (December 2026, `jev-1.14`): every arXiv preprint against its OpenReview
 * paper scored 0.98 or more, with the OpenReview authors hidden too; earlier merges of OpenReview duplicates mostly
 * 0.92 or more; unrelated papers with similar titles at most 0.48. What scores between is a group's resubmission or
 * follow-up of its own work (0.5 to 0.97), which is for a person to call.
 *
 * **An author list of a paper under review is private**: the caller leaves it out (`authors: null`), and it never
 * reaches the model.
 *
 * `null` whenever there is no answer: no `NANOGPT_API_KEY`, a timeout, an error, a reply of the wrong shape. Nothing
 * is merged on `null`.
 */

export interface PaperText {
  title: string;
  abstract: string | null;
  /** `null` when they must not be shown, as under review; `[]` when the paper names none. */
  authors: readonly string[] | null;
}

/** A reader's "Add as a version" at this or above is merged without an admin. */
export const ACCEPT_VERSION = 0.95;
/** The "Add it?" page merges into the one suggestion at this or above, without asking. */
export const AUTO_MERGE = 0.99;

/** The newest JEV (December 2026). `JEV_MODEL` overrides it; then re-measure the thresholds above. */
export const JEV_MODEL = 'typesafe/jev-1.14';
const TIMEOUT_MS = 15_000;
const MAX_ABSTRACT = 3000;
const MAX_AUTHORS = 20;

const QUESTION = {
  type: 'choice',
  instructions:
    'Are paper_a and paper_b the same paper? The same paper means the same work: one is a version of the other, ' +
    'such as a preprint and its conference or journal version, a revision, or a retitled resubmission, even if ' +
    'the title, abstract or author list changed. Different papers are different works, even on the same topic, ' +
    'by the same authors, or when one extends or follows up the other.',
  criteria: { same: 'the same work, another version of it', different: 'different works' },
} as const;

/** A paper as the model reads it. */
export function paperText(p: PaperText): string {
  const authors =
    p.authors === null
      ? 'not shown (anonymous)'
      : p.authors.length > 0
        ? p.authors.slice(0, MAX_AUTHORS).join(', ')
        : 'not given';
  const lines = [`Title: ${p.title}`, `Authors: ${authors}`];
  if (p.abstract) lines.push(`Abstract: ${p.abstract.slice(0, MAX_ABSTRACT)}`);
  return lines.join('\n');
}

type Judge = (a: PaperText, b: PaperText) => Promise<number | null>;
let override: Judge | null = null;

/** For tests: answer with `judge` instead of the model, or the model again with `null`. */
export function setSamePaperJudge(judge: Judge | null): void {
  override = judge;
}

/** The probability that `a` and `b` are the same paper, or `null` if there is no answer. Never throws. */
export async function samePaperProbability(a: PaperText, b: PaperText): Promise<number | null> {
  if (override) return override(a, b);
  const key = process.env.NANOGPT_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch(process.env.JEV_URL ?? 'https://nano-gpt.com/api/v1/decisions', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: process.env.JEV_MODEL ?? JEV_MODEL,
        state: { paper_a: paperText(a), paper_b: paperText(b) },
        questions: { same: QUESTION },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { answers?: { same?: { probabilities?: Record<string, unknown> } } };
    const p = Number(body.answers?.same?.probabilities?.same);
    if (!Number.isFinite(p) || p < 0 || p > 1) throw new Error(`unexpected answer ${JSON.stringify(body.answers)}`);
    return p;
  } catch (err) {
    console.error('same-paper: no answer:', err instanceof Error ? err.message : err);
    return null;
  }
}
