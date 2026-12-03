import { describe, expect, it } from 'vitest';
import { htmlHrefs, pageHref } from '@/lib/page-hrefs';

const ORIGIN = 'https://potentialpaper.com';

describe('pageHref', () => {
  it('reads short, identifier and keyed addresses, as paths or URLs on the site', () => {
    expect(pageHref('/s/42', ORIGIN)).toEqual({ shortId: 42 });
    expect(pageHref('https://potentialpaper.com/s/42#x', ORIGIN)).toEqual({ shortId: 42 });
    expect(pageHref('/abs/1706.03762', ORIGIN)).toEqual({
      address: { kind: 'paper', id: { scheme: 'arxiv', value: '1706.03762' } },
    });
    expect(pageHref('/forum?id=abcDEF123', ORIGIN)).toEqual({
      address: { kind: 'paper', id: { scheme: 'openreview', value: 'abcDEF123' } },
    });
    expect(pageHref('/v/iclr/2027', ORIGIN)).toEqual({ address: { kind: 'venue', key: 'iclr/2027' } });
  });

  it('leaves out other sites and paths that are no page', () => {
    expect(pageHref('https://arxiv.org/abs/1706.03762', ORIGIN)).toBeNull();
    expect(pageHref('/history/s/42', ORIGIN)).toBeNull();
    expect(pageHref('/settings', ORIGIN)).toBeNull();
    expect(pageHref('#section', ORIGIN)).toBeNull();
  });
});

describe('htmlHrefs', () => {
  it('reads the hrefs of rendered links, entities decoded', () => {
    const html = '<p><a href="/s/1" rel="nofollow">a</a> and <a href="/forum?id=x&amp;y=1">b</a></p>';
    expect(htmlHrefs(html)).toEqual(['/s/1', '/forum?id=x&y=1']);
  });
});
