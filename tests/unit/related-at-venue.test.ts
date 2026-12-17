import { describe, expect, it } from 'vitest';
import { relatedSection } from '@/lib/related-at-venue';

describe('relatedSection', () => {
  it('lists each paper as a link to its page, in order', () => {
    const text = relatedSection(
      [
        { title: 'First  paper\n', shortId: 12 },
        { title: 'Second [draft] `x` with $\\alpha$', shortId: 3 },
      ],
      'https://acceptodds.com/papers/iclr2027-1',
    );
    expect(text).toBe(
      '# Related papers at ICLR\n\nFrom [acceptodds](https://acceptodds.com/papers/iclr2027-1).\n\n' +
        '- [First paper](/s/12){status}\n- [Second \\[draft\\] \\`x\\` with $\\alpha$](/s/3){status}\n',
    );
  });

  it('has no section when nothing is related', () => {
    expect(relatedSection([], 'https://acceptodds.com/papers/iclr2027-1')).toBeNull();
  });
});
