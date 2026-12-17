import { describe, expect, it } from 'vitest';
import {
  fieldsText,
  fillMarkdown,
  fillMarkers,
  markdownFieldHrefs,
  markerHrefs,
  markerHtml,
  parseFieldList,
  type PaperFieldValues,
} from '@/lib/paper-fields';

const ACCEPTED: PaperFieldValues = { status: 'accepted', venue: 'ICLR 2027', score: 6.25 };

describe('parseFieldList', () => {
  it('reads known fields, in order and each once', () => {
    expect(parseFieldList('{status}')).toEqual(['status']);
    expect(parseFieldList('{ venue , status, venue } and on')).toEqual(['venue', 'status']);
  });

  it('refuses anything else', () => {
    for (const text of ['{}', '{foo}', '{status, foo}', '{Status}', 'status}', '{status']) {
      expect(parseFieldList(text)).toBeNull();
    }
  });
});

describe('fieldsText', () => {
  it('says the fields that have a value, in brackets', () => {
    expect(fieldsText(['venue', 'status', 'score'], ACCEPTED)).toBe('(ICLR 2027, Accepted, score 6.3)');
    expect(fieldsText(['score', 'status'], { status: 'under_review', venue: null, score: null })).toBe(
      '(Under review)',
    );
    expect(fieldsText(['score'], { status: null, venue: null, score: null })).toBe('');
    expect(fieldsText(['status'], undefined)).toBe('');
  });
});

describe('markers', () => {
  it('fills each marker by its href, and drops one with nothing to say', () => {
    const html = `<a href="/s/1">A</a>${markerHtml(['status'], '/s/1')}, <a href="/s/2">B</a>${markerHtml(['status'], '/s/2')}`;
    expect(markerHrefs(html)).toEqual(['/s/1', '/s/2']);
    expect(fillMarkers(html, new Map([['/s/1', ACCEPTED]]))).toBe(
      '<a href="/s/1">A</a> <span class="paper-fields">(Accepted)</span>, <a href="/s/2">B</a>',
    );
  });

  it('escapes the href and the values', () => {
    const href = '/abs/x?a=1&b="2"';
    const html = markerHtml(['venue'], href);
    expect(html).toBe('<span data-paper-fields="venue" data-href="/abs/x?a=1&amp;b=&quot;2&quot;"></span>');
    expect(markerHrefs(html)).toEqual([href]);
    expect(fillMarkers(html, new Map([[href, { ...ACCEPTED, venue: '<b>' }]]))).toBe(
      ' <span class="paper-fields">(&lt;b&gt;)</span>',
    );
  });
});

describe('Markdown', () => {
  it('fills the fields after a link, and leaves other braces as written', () => {
    const text =
      '- [A](/s/1){status, score}\n- [B](/s/2 "title"){venue}\n- [C](/s/3){foo}\n- [D](/s/4){status}\n- [E](https://e.org){status}\n';
    expect(markdownFieldHrefs(text)).toEqual(['/s/1', '/s/2', '/s/4', 'https://e.org']);
    expect(
      fillMarkdown(
        text,
        new Map([
          ['/s/1', ACCEPTED],
          ['/s/2', ACCEPTED],
        ]),
        (href) => href.startsWith('/s/'),
      ),
    ).toBe(
      '- [A](/s/1) (Accepted, score 6.3)\n- [B](/s/2 "title") (ICLR 2027)\n- [C](/s/3){foo}\n- [D](/s/4)\n- [E](https://e.org){status}\n',
    );
  });
});
