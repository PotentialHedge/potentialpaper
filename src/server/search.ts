import { sql, type SQL } from 'drizzle-orm';
import { getDb, type Database } from '@/db';
import {
  containsPattern,
  DEFAULT_SCOPES,
  parseSearch,
  positiveText,
  prefixOf,
  requiredText,
  type OutcomeValue,
  type SearchNode,
  type SearchScope,
  websearchOf,
} from '@/lib/query';
import { CATEGORY_LABEL } from '@/lib/labeled-links';
import { MARK_END, MARK_START, normalizeSearch, prefixTsquery, type SearchSort } from '@/lib/search';
import type { SubmissionStatus } from '@/lib/submissions';
import { ratingJoins, ratingSql } from './paper-ratings';
import { scoresTable } from './recommendations';
import { ttlCache } from './ttl-cache';

export const SEARCH_PAGE_SIZE = 50;

export interface SearchHit {
  scheme: 'arxiv' | 'doi' | 'openreview';
  value: string;
  /** Its page's short id: the paper is at `/s/<shortId>`. */
  shortId: number;
  title: string;
  authors: string[];
  abstract: string | null;
  /** Its one-sentence summary, from its newest submission that has one (`submission.json`). */
  tldr: string | null;
  year: number | null;
  venue: string | null;
  /** Its reviews' mean of the venue's headline score (`paper_ratings`), or `null` when it has no scored reviews. */
  rating: number | null;
  /** The same mean over its reviews' first recorded scores, before reviewers moved them; `null` without a rating. */
  firstRating: number | null;
  /**
   * Its newest submission's outcome, once the venue gave one: shown in the score's place. `null` while it is under
   * review, or has no submission.
   */
  outcome: SearchOutcome | null;
  /** The copy this site hosts: its newest version's PDF. */
  pdf: string | null;
  /**
   * The paper's picture: the thumbnail its authors chose, or else the hosted PDF's first page
   * (`pdf_documents.cover_url`), once one has been rendered.
   */
  cover: string | null;
  /** The files whose words matched, best first, when the search looked in files (`in:page`, `in:reviews`). */
  matches: SearchMatch[];
  /** How many of its files matched in all; `matches` holds the first few. */
  matchCount: number;
}

/** A submission's outcome: the venue's name and how it ended. */
export interface SearchOutcome {
  venue: string;
  status: Exclude<SubmissionStatus, 'under_review'>;
}

/** A file that matched a search: a hit names it, so the page can point at the review or section. */
export interface SearchMatch {
  /** Its path in the page's repo, such as `community/10-summary.md` or `reviews/openreview/x/notes/y.json`. */
  path: string;
  /** Its search document's kind: `section`, `link`, `version`, `picture`, `submission`, `note`. */
  kind: string;
  /** What the file calls itself, when it says: a section's title, a link's label, a review's signature. */
  label: string | null;
  /**
   * A few of its words around the match. Matched words sit between {@link MARK_START} and {@link MARK_END},
   * private-use characters that indexed text never holds; everything else is plain text.
   */
  snippet: string;
}

/** Files matched per hit that are shown. */
export const MATCHES_PER_HIT = 3;

export interface SearchFilter {
  /** The search syntax (`lib/query.ts`). Without one, every paper is listed. */
  q?: string | null;
  /** One venue, exactly. */
  venue?: string | null;
  sort?: SearchSort;
  /** Only the papers this account follows. */
  followedBy?: string | null;
  /** Only the papers this account is an author of, or has claimed to be (as on My papers). */
  authoredBy?: string | null;
  /** Leave out the papers this account follows: they are pinned above the list. */
  exceptFollowedBy?: string | null;
  /** Leave out the papers this account is an author of, or has claimed to be. */
  exceptAuthoredBy?: string | null;
  /**
   * Recommended papers first, best first, by these scores (paper id to score, `server/recommendations.ts`); the rest
   * after them, in `sort`'s order.
   */
  recommendScores?: ReadonlyMap<string, number> | null;
  /** From 1. */
  page?: number;
  limit?: number;
}

/** The papers an account follows, as a predicate on `papers p`. */
function followed(accountId: string): SQL {
  return sql`p.id in (select f.paper_id from paper_follows f where f.account_id = ${accountId}::uuid)`;
}

/** The papers an account is an author of, or has asked to be (`server/my-papers.ts`'s `authoredPapers`). */
function authored(accountId: string): SQL {
  return sql`p.id in (select a.paper_id from author_claims a where a.account_id = ${accountId}::uuid and a.status in ('confirmed', 'pending'))`;
}

/** The papers in a category (its `in-category` members, `page_members`) that `which` picks, on `cp` and `cc`. */
function inCategory(which: SQL): SQL {
  return sql`p.id in (select m.paper_id from page_members m join pages cp on cp.id = m.scope_page_id left join page_current cc on cc.page_id = cp.id where m.via = ${CATEGORY_LABEL} and cp.kind = 'category' and ${which})`;
}

/** The query is a bound parameter; the prefix alternative is made of letters and digits only (`lib/search.ts`). */
function tsquery(q: string): SQL {
  const prefix = prefixTsquery(q);
  return prefix
    ? sql`(websearch_to_tsquery('english', ${q}) || to_tsquery('english', ${prefix}))`
    : sql`websearch_to_tsquery('english', ${q})`;
}

const COMPARE_SQL = { '=': '=', '!=': '<>', '>': '>', '<': '<', '>=': '>=', '<=': '<=' } as const;

/** Where words are looked for (`lib/query.ts`'s `in:`). */
interface Scopes {
  /** Titles and abstracts, `papers.search`. */
  paper: boolean;
  /** `search_docs` scopes. */
  files: Exclude<SearchScope, 'paper'>[];
}

function scopesOf(set: ReadonlySet<SearchScope>): Scopes {
  return { paper: set.has('paper'), files: [...set].filter((s): s is Exclude<SearchScope, 'paper'> => s !== 'paper') };
}

/**
 * Papers with a file in scope whose words match `q`, through the GIN index on `search_docs.tsv`, read once. `offset 0`
 * keeps the planner from checking each paper's files instead: it guesses a phrase of common words matches thousands of
 * files, and a phrase that matched 11 of them was checked against each of a venue's 41,000 papers, 12 s; read once, 3.
 */
function inFiles(q: SQL, scopes: Scopes): SQL {
  return sql`p.id in (select d.page_id from search_docs d where d.scope = any(${sql.param(scopes.files)}::text[]) and d.tsv @@ ${q} offset 0)`;
}

/** Papers whose title and abstract, or files in scope, match `q`; `title` also lets a misspelled title in. */
function matching(q: SQL, scopes: Scopes, title: SQL = sql``): SQL {
  const sources: SQL[] = [];
  if (scopes.paper) sources.push(sql`p.id in (select s.id from papers s where s.search @@ ${q}${title})`);
  if (scopes.files.length > 0) sources.push(inFiles(q, scopes));
  return sources.length === 1 ? sources[0] : sql`(${sql.join(sources, sql` or `)})`;
}

/**
 * A parsed search as a predicate on `papers p`. Every value is bound; operators come from the fixed map
 * above. `fuzzy`: plain words may also be a misspelled title.
 */
function predicate(node: SearchNode, fuzzy: boolean, scopes: Scopes): SQL {
  switch (node.kind) {
    case 'and':
    case 'or': {
      if (node.kind === 'or' && !fuzzy) return anyOf(node.items, scopes);
      const parts = node.items.map((item) => predicate(item, fuzzy, scopes));
      return sql`(${sql.join(parts, node.kind === 'and' ? sql` and ` : sql` or `)})`;
    }
    case 'not':
      return sql`not ${predicate(node.item, fuzzy, scopes)}`;
    case 'text':
      return textPredicate(node, fuzzy, scopes);
    case 'match': {
      const pattern = containsPattern(node.value);
      if (node.field === 'category') {
        const inOne = inCategory(
          sql`(cp.key ilike ${pattern} or coalesce(cc.kind_file ->> 'name', '') ilike ${pattern})`,
        );
        return node.op === '=' ? inOne : sql`not ${inOne}`;
      }
      if (node.field === 'author') {
        const each = sql`exists (select from jsonb_array_elements_text(p.authors) a(name) where a.name ilike ${pattern})`;
        // The trigram index on the authors' JSON text finds the candidates, and each name is then checked on its
        // own: reading every paper's authors took most of a second. JSON escapes only quotes, backslashes and
        // control characters, so a value without them matches the text wherever it matches a name. Trigrams need
        // three letters.
        const named =
          node.value.length < 3 || /["\\\p{Cc}]/u.test(node.value)
            ? each
            : sql`(p.authors::text ilike ${pattern} and ${each})`;
        return node.op === '=' ? named : sql`not ${named}`;
      }
      const column = node.field === 'title' ? sql`p.title` : sql`coalesce(p.venue, '')`;
      return sql`${column} ${node.op === '=' ? sql`ilike` : sql`not ilike`} ${pattern}`;
    }
    case 'compare': {
      const op = sql.raw(COMPARE_SQL[node.op]);
      if (node.field === 'year') return sql`coalesce(p.year ${op} ${node.value}::int, false)`;
      // A paper's mean review scores: the headline one, or a field of its venue's forms (`paper_ratings.scores`). The
      // papers that pass are found in one read of `paper_ratings`, not looked up paper by paper; a paper without a
      // score passes no comparison.
      const mean = node.field === 'rating' ? sql`r.mean` : sql`(r.scores ->> ${node.field})::float8`;
      return sql`p.id in (select r.paper_id from paper_ratings r where ${mean} ${op} ${node.value}::float8)`;
    }
    case 'outcome': {
      const has = sql`p.id in (select s.paper_id from submissions s where ${outcomeSql(node.value)})`;
      return node.op === '=' ? has : sql`not ${has}`;
    }
  }
}

/** A submission with this outcome, on `submissions s`: its status, or an accepted tier its decision names. */
function outcomeSql(value: OutcomeValue): SQL {
  switch (value) {
    case 'pending':
      return sql`(s.status is null or s.status = 'under_review')`;
    case 'poster':
    case 'spotlight':
    case 'oral':
      return sql`(s.status = 'accepted' and s.decision ilike ${containsPattern(value)})`;
    default:
      return sql`s.status = ${value}`;
  }
}

/**
 * An id set found once through the GIN index, never `p.search @@ q` per row: that reads each row's whole
 * vector once per term, and a chain of negated words took seconds. In files, the words of one text node must
 * all be in one file (one search document), so a hit can name it.
 */
function textPredicate(node: Extract<SearchNode, { kind: 'text' }>, fuzzy: boolean, scopes: Scopes): SQL {
  if (node.include.length === 0) {
    const excluded = sql`websearch_to_tsquery('english', ${node.exclude.join(' or ')})`;
    return sql`not ${matching(excluded, scopes)}`;
  }
  // A phrase or a negation means exactly what it says.
  const title = fuzzy && prefixOf(node) !== null ? sql` or s.title % ${node.include.join(' ')}` : sql``;
  return matching(tsquery(websearchOf(node)), scopes, title);
}

/** An OR, its plain text as one query: one scan of the index, where eight common words each read most of it. */
function anyOf(items: SearchNode[], scopes: Scopes): SQL {
  const isText = (i: SearchNode) => i.kind === 'text' && i.include.length > 0;
  const words = items.flatMap((i) => (i.kind === 'text' && isText(i) ? [tsquery(websearchOf(i))] : []));
  const parts = items.filter((i) => !isText(i)).map((i) => predicate(i, false, scopes));
  if (words.length > 0) parts.push(matching(sql`(${sql.join(words, sql` || `)})`, scopes));
  return sql`(${sql.join(parts, sql` or `)})`;
}

/** Every word the search asks for, as one query: what a matched file's rank and snippet go by. `null`: none. */
function wantedWords(node: SearchNode | null): SQL | null {
  const texts = positiveText(node);
  return texts.length === 0
    ? null
    : sql`(${sql.join(
        texts.map((t) => tsquery(websearchOf(t))),
        sql` || `,
      )})`;
}

/** Whether a search has words that could be a misspelled title. */
function hasPlainWords(node: SearchNode | null): boolean {
  if (node === null) return false;
  if (node.kind === 'and' || node.kind === 'or') return node.items.some(hasPlainWords);
  return node.kind === 'text' && prefixOf(node) !== null;
}

/**
 * The best rank among each paper's matching files, as `fr(page_id, rank)`, when files are searched by relevance.
 * One pass over the matching documents, grouped, rather than a lookup per matching paper.
 */
function fileRanks(sort: SearchSort, node: SearchNode | null, scopes: Scopes): SQL {
  const wanted = sort === 'relevance' && scopes.files.length > 0 ? wantedWords(node) : null;
  if (wanted === null) return sql``;
  return sql`left join (
    select d.page_id, max(ts_rank_cd(d.tsv, ${wanted})) as rank from search_docs d
    where d.scope = any(${sql.param(scopes.files)}::text[]) and d.tsv @@ ${wanted}
    group by d.page_id
  ) fr on fr.page_id = p.id`;
}

/**
 * Relevance is still the title and abstract's (`papers.search`) when they are searched; a search in files adds
 * the best rank among the paper's matching files (`fileRanks`), so that alone it ranks by them.
 */
function ordering(sort: SearchSort, node: SearchNode | null, scopes: Scopes): SQL[] {
  const activity = [sql`c.updated_at desc nulls last`, sql`p.year desc nulls last`];
  const required = requiredText(node);
  switch (sort) {
    case 'relevance': {
      const words = scopes.paper ? required : null;
      const wanted = scopes.files.length > 0 ? wantedWords(node) : null;
      if (words === null && wanted === null) return activity;
      const ranks: SQL[] = [];
      if (words) {
        ranks.push(
          sql`ts_rank_cd(p.search, ${tsquery(websearchOf(words))}) + similarity(p.title, ${words.include.join(' ')})`,
        );
      }
      if (wanted) ranks.push(sql`coalesce(fr.rank, 0)`);
      return [sql`${sql.join(ranks, sql` + `)} desc`];
    }
    case 'rating':
      return [sql`${ratingSql} desc nulls last`, ...activity];
    case 'activity':
      return activity;
    case 'popular':
      return [sql`pv.view_count desc`, ...activity];
    case 'newest':
      return [sql`p.year desc nulls last`, sql`p.created_at desc`];
    case 'oldest':
      return [sql`p.year asc nulls last`, sql`p.created_at asc`];
    case 'title':
      return [sql`lower(p.title)`];
  }
}

/**
 * One page of papers, and how many there are in all. Each hit carries one identifier, the one its address
 * uses. The page's ids are found first, so that identifiers are only looked up for the rows shown. Title
 * similarity is tried only when the words themselves find nothing: it reads far more rows, and a common
 * word has matches enough.
 */
export async function searchPapers(
  filter: SearchFilter = {},
  database: Database = getDb(),
): Promise<{ hits: SearchHit[]; total: number }> {
  const { node, scopes } = parsedQuery(filter.q);
  let found = await readPage(filter, node, false, scopes, database);
  if (found.total === 0 && scopes.paper && hasPlainWords(node))
    found = await readPage(filter, node, true, scopes, database);
  const hits = await withMatches(found.hits, node, scopes, database);
  return { hits, total: found.total };
}

function parsedQuery(q: string | null | undefined): { node: SearchNode | null; scopes: Scopes } {
  const text = normalizeSearch(q);
  const parsed = text === null ? null : parseSearch(text);
  return { node: parsed?.node ?? null, scopes: scopesOf(parsed?.scopes ?? DEFAULT_SCOPES) };
}

/**
 * How many of a shared list's papers are kept in order (`orderedList`): the first pages, which nearly every reader
 * stays within. A page past them is read from the database as it is asked for.
 */
const LIST_KEPT = 1000;

/** A shared list's first `LIST_KEPT` papers in order, and how many it has in all. */
interface OrderedList {
  ids: string[];
  total: number;
  /** Whether the words were taken as a misspelled title, since as words they found nothing. */
  fuzzy: boolean;
}

/**
 * The home page's lists as most readers see them (a search, a venue, a sort: no follows, authorship or
 * recommendations), each kept in order, a first stretch of ids at a time: one ordering serves every page of it and
 * every reader. A signed-in reader's list leaves out the papers pinned above it (their own and those they follow),
 * which are taken out of the kept ids here rather than making the list theirs alone. Kept a minute, and for ten more
 * given at once while a fresh one is read: ordering every paper by rating, or ranking every paper with a common word,
 * is most of a second of the database's time.
 */
const sharedLists = ttlCache<OrderedList>(60_000, 500, { staleMs: 10 * 60_000 });

export async function searchPapersShared(filter: SearchFilter): Promise<{ hits: SearchHit[]; total: number }> {
  if (filter.followedBy || filter.authoredBy || filter.recommendScores?.size) return searchPapers(filter);
  const { q, venue, sort = 'relevance', page = 1, limit = SEARCH_PAGE_SIZE } = filter;
  const database = getDb();
  const { node, scopes } = parsedQuery(q);
  const key = JSON.stringify([normalizeSearch(q), venue ?? null, sort]);
  const [list, pinned] = await Promise.all([
    sharedLists(key, () => orderedList({ venue, sort }, node, scopes, database)),
    pinnedPapers(filter, database),
  ]);
  const kept = pinned.size === 0 ? list.ids : list.ids.filter((id) => !pinned.has(id));
  const complete = list.ids.length === list.total;
  const end = page * limit;
  // Past the kept stretch: this page is read as it is asked for.
  if (!complete && kept.length < end) return searchPapers(filter);
  const total =
    pinned.size === 0
      ? list.total
      : complete
        ? kept.length
        : list.total - (await countAmong(pinned, { venue }, node, list.fuzzy, scopes, database));
  const shown = await hydrate(kept.slice(end - limit, end), database);
  return { hits: await withMatches(shown, node, scopes, database), total };
}

/** The papers a list leaves out for being pinned above it: the reader's own, and those they follow. */
async function pinnedPapers(
  { exceptAuthoredBy, exceptFollowedBy }: SearchFilter,
  database: Database,
): Promise<Set<string>> {
  const parts = [
    ...(exceptAuthoredBy
      ? [
          sql`select a.paper_id from author_claims a where a.account_id = ${exceptAuthoredBy}::uuid and a.status in ('confirmed', 'pending')`,
        ]
      : []),
    ...(exceptFollowedBy
      ? [sql`select f.paper_id from paper_follows f where f.account_id = ${exceptFollowedBy}::uuid`]
      : []),
  ];
  if (parts.length === 0) return new Set();
  const { rows } = await database.execute<{ paper_id: string }>(sql.join(parts, sql` union `));
  return new Set(rows.map((r) => r.paper_id));
}

/** How many of `ids` a list holds: the pinned papers it would have listed, for its total once they are out. */
async function countAmong(
  ids: ReadonlySet<string>,
  filter: SearchFilter,
  node: SearchNode | null,
  fuzzy: boolean,
  scopes: Scopes,
  database: Database,
): Promise<number> {
  const where = sql`p.id = any(${sql.param([...ids])}::uuid[]) and ${whereOf(filter, node, fuzzy, scopes)}`;
  const { rows } = await database.execute<{ n: number }>(sql`select count(*)::int as n from papers p where ${where}`);
  return rows[0].n;
}

/** A shared list's first `LIST_KEPT` papers in order and its total, trying a misspelled title when words find none. */
async function orderedList(
  filter: SearchFilter,
  node: SearchNode | null,
  scopes: Scopes,
  database: Database,
): Promise<OrderedList> {
  // Counted only when the kept stretch is full: a list shorter than it is its own count. A phrase in reviews reads
  // every review with its words (seconds, for common ones), and counting at once beside it read them twice.
  const read = async (fuzzy: boolean): Promise<OrderedList> => {
    const where = whereOf(filter, node, fuzzy, scopes);
    const { rows } = await database.execute<{ id: string }>(sql`
      select p.id from papers p ${joinsOf(filter, node, scopes)}
      where ${where}
      order by ${orderOf(filter, node, scopes)}
      limit ${LIST_KEPT}
    `);
    const ids = rows.map((r) => r.id);
    if (ids.length < LIST_KEPT) return { ids, total: ids.length, fuzzy };
    const { rows: counted } = await database.execute<{ total: number }>(
      sql`select count(*)::int as total from papers p where ${where}`,
    );
    return { ids, total: counted[0].total, fuzzy };
  };
  const words = await read(false);
  return words.total === 0 && scopes.paper && hasPlainWords(node) ? read(true) : words;
}

type Found = Omit<SearchHit, 'matches' | 'matchCount'> & { id: string };

/** Which papers a list holds, on `papers p`. */
function whereOf(
  { venue, followedBy, authoredBy, exceptFollowedBy, exceptAuthoredBy }: SearchFilter,
  node: SearchNode | null,
  fuzzy: boolean,
  scopes: Scopes,
): SQL {
  return sql.join(
    [
      sql`p.merged_into is null`,
      ...(venue ? [sql`p.venue = ${venue}`] : []),
      ...(followedBy ? [followed(followedBy)] : []),
      ...(authoredBy ? [authored(authoredBy)] : []),
      ...(exceptFollowedBy ? [sql`not ${followed(exceptFollowedBy)}`] : []),
      ...(exceptAuthoredBy ? [sql`not ${authored(exceptAuthoredBy)}`] : []),
      ...(node === null ? [] : [predicate(node, fuzzy, scopes)]),
    ],
    sql` and `,
  );
}

/** What a list's order reads beside `papers p`. */
function joinsOf({ sort = 'relevance', recommendScores }: SearchFilter, node: SearchNode | null, scopes: Scopes): SQL {
  const recommending = recommendScores?.size ? recommendScores : null;
  return sql`left join page_current c on c.page_id = p.id
    ${fileRanks(sort, node, scopes)}
    ${recommending ? sql`left join ${scoresTable(recommending)} rec on rec.paper_id = p.id` : sql``}
    ${sort === 'rating' ? ratingJoins : sql``}
    ${sort === 'popular' ? sql`join pages pv on pv.id = p.id` : sql``}`;
}

/** A list's order, ending with the paper's id so that pages never overlap. */
function orderOf({ sort = 'relevance', recommendScores }: SearchFilter, node: SearchNode | null, scopes: Scopes): SQL {
  return sql.join(
    [...(recommendScores?.size ? [sql`rec.score desc nulls last`] : []), ...ordering(sort, node, scopes), sql`p.id`],
    sql`, `,
  );
}

async function readPage(
  filter: SearchFilter,
  node: SearchNode | null,
  fuzzy: boolean,
  scopes: Scopes,
  database: Database,
): Promise<{ hits: Found[]; total: number }> {
  const { page = 1, limit = SEARCH_PAGE_SIZE } = filter;
  const where = whereOf(filter, node, fuzzy, scopes);
  const [{ rows: counted }, hits] = await Promise.all([
    database.execute<{ total: number }>(sql`select count(*)::int as total from papers p where ${where}`),
    hydrate(
      sql`array(
        select p.id from papers p ${joinsOf(filter, node, scopes)}
        where ${where}
        order by ${orderOf(filter, node, scopes)}
        limit ${limit} offset ${(page - 1) * limit}
      )`,
      database,
    ),
  ]);
  return { hits, total: counted[0].total };
}

/** The rows shown for papers, in the order given: ids, or a query of them as an array. */
async function hydrate(ids: string[] | SQL, database: Database): Promise<Found[]> {
  if (Array.isArray(ids) && ids.length === 0) return [];
  const list = Array.isArray(ids) ? sql`${sql.param(ids)}::uuid[]` : ids;
  const { rows } = await database.execute<Found & Record<string, unknown>>(sql`
    select p.id, i.scheme, i.value, pg.short_id as "shortId", p.title, p.authors, left(p.abstract, 400) as abstract, p.year, p.venue,
           r.mean as rating, r.first_mean as "firstRating",
           c.pdf ->> 'url' as pdf, coalesce(c.thumbnail ->> 'url', pd.cover_url) as cover,
           (select s.tldr from submissions s where s.paper_id = p.id and s.tldr is not null
             order by (select min(n.created_at) from submission_notes n where n.submission_id = s.id) desc nulls last,
                      s.fetched_at desc
             limit 1) as tldr,
           (select json_build_object('venue', v.name, 'status', s.status)
              from submissions s join venues v on v.id = s.venue_id
             where s.paper_id = p.id
             order by (select min(n.created_at) from submission_notes n where n.submission_id = s.id) desc nulls last,
                      s.fetched_at desc
             limit 1) as "newest"
    from unnest(${list}) with ordinality as shown(id, position)
    join papers p on p.id = shown.id
    join pages pg on pg.id = p.id
    left join page_current c on c.page_id = p.id
    left join pdf_links lk on lk.url = c.pdf ->> 'url'
    left join pdf_documents pd on pd.sha256 = lk.sha256
    left join paper_ratings r on r.paper_id = p.id
    cross join lateral (
      select scheme, value from paper_identifiers
      where paper_id = p.id
      order by array_position(array['arxiv', 'doi', 'openreview'], scheme)
      limit 1
    ) i
    order by shown.position
  `);
  return rows.map(({ newest, ...row }) => ({ ...row, outcome: outcomeOf(newest as Newest | null) }));
}

type Newest = { venue: string; status: SubmissionStatus | null };

/** The newest submission's outcome, when it has one. */
function outcomeOf(newest: Newest | null): SearchOutcome | null {
  if (!newest?.status || newest.status === 'under_review') return null;
  return { venue: newest.venue, status: newest.status };
}

/** `ts_headline`'s options: a fragment or two around the matched words, marked with private-use characters. */
const HEADLINE = `MaxWords=24, MinWords=10, ShortWord=2, MaxFragments=2, FragmentDelimiter=" … ", StartSel=${MARK_START}, StopSel=${MARK_END}`;

/**
 * The shown hits with the files that matched, when the search looked in files: the best few of each paper's,
 * by rank, with a snippet. Only the shown page's papers are read, so `ts_headline` runs on a handful of files.
 */
async function withMatches(
  found: Found[],
  node: SearchNode | null,
  scopes: Scopes,
  database: Database,
): Promise<SearchHit[]> {
  const wanted = scopes.files.length > 0 ? wantedWords(node) : null;
  // The paper's id stays inside: addresses use its identifiers.
  const bare = ({
    scheme,
    value,
    shortId,
    title,
    authors,
    abstract,
    tldr,
    year,
    venue,
    rating,
    firstRating,
    outcome,
    pdf,
    cover,
  }: Found): SearchHit => ({
    ...{
      scheme,
      value,
      shortId,
      title,
      authors,
      abstract,
      tldr,
      year,
      venue,
      rating,
      firstRating,
      outcome,
      pdf,
      cover,
    },
    matches: [],
    matchCount: 0,
  });
  if (wanted === null || found.length === 0) return found.map(bare);

  const { rows } = await database.execute<{
    paper_id: string;
    path: string;
    kind: string;
    label: string | null;
    snippet: string;
    total: number;
  }>(sql`
    select page_id as paper_id, path, kind, total::int,
           coalesce(fields ->> 'title', fields ->> 'label', fields ->> 'signature') as label,
           ts_headline('english', text, ${wanted}, ${HEADLINE}) as snippet
    from (
      select d.*, row_number() over w as place, count(*) over (partition by d.page_id) as total
      from search_docs d
      where d.page_id = any(${sql.param(found.map((hit) => hit.id))}::uuid[])
        and d.scope = any(${sql.param(scopes.files)}::text[])
        and d.tsv @@ ${wanted}
      window w as (partition by d.page_id order by ts_rank_cd(d.tsv, ${wanted}) desc, d.path, d.n)
    ) ranked
    where place <= ${MATCHES_PER_HIT}
    order by page_id, place
  `);
  const byPaper = new Map<string, { matches: SearchMatch[]; total: number }>();
  for (const row of rows) {
    const entry = byPaper.get(row.paper_id) ?? { matches: [], total: row.total };
    entry.matches.push({ path: row.path, kind: row.kind, label: row.label, snippet: row.snippet });
    byPaper.set(row.paper_id, entry);
  }
  return found.map((hit) => {
    const entry = byPaper.get(hit.id);
    return { ...bare(hit), matches: entry?.matches ?? [], matchCount: entry?.total ?? 0 };
  });
}

/** Whether the database gave up on a statement for taking too long (the pool's `statement_timeout`). */
export function isStatementTimeout(err: unknown): boolean {
  for (let e = err; e instanceof Error; e = e.cause) if ((e as { code?: unknown }).code === '57014') return true;
  return false;
}

const topVenuesCache = ttlCache<string[]>(10 * 60_000, 20);

/** The venues with the most papers, for the home page's filter. Counting them reads every paper: kept ten minutes. */
export function topVenues(limit = 8, database: Database = getDb()): Promise<string[]> {
  const load = async () => {
    const { rows } = await database.execute<{ venue: string }>(sql`
      select venue from papers
      where merged_into is null and venue is not null
      group by venue
      order by count(*) desc, venue
      limit ${limit}
    `);
    return rows.map((r) => r.venue);
  };
  return database === getDb() ? topVenuesCache(String(limit), load) : load();
}

/** A paper whose title is like another's, as the "Add it?" page lists them (`app/new/paper`). */
export interface SimilarPaper {
  id: string;
  shortId: number;
  title: string;
  authors: string[];
  venue: string | null;
  year: number | null;
}

/**
 * Papers whose titles are like `title`, most alike first: the papers a new one may be another version of, which
 * often has its title reworded. Trigram similarity, which `papers_title_trgm_idx` serves.
 */
export async function similarPapers(title: string, limit = 5, database: Database = getDb()): Promise<SimilarPaper[]> {
  const text = title.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (text.length < 3) return [];
  const { rows } = await database.execute<SimilarPaper & Record<string, unknown>>(sql`
    select p.id, pg.short_id as "shortId", p.title, p.authors, p.venue, p.year
      from papers p
      join pages pg on pg.id = p.id
     where p.merged_into is null
       and (p.title % ${text} or ${text} <% p.title)
     order by greatest(similarity(p.title, ${text}), word_similarity(${text}, p.title)) desc, p.id
     limit ${limit}
  `);
  return rows;
}
