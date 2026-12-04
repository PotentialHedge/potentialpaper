import { describe, expect, it } from 'vitest';
import { versionRequestMail } from '@/lib/version-mails';

const base = {
  handle: 'potentialpaper',
  identifier: 'https://openreview.net/forum?id=abc',
  probability: 0.5,
  decideUrl: 'https://example.org/versions/requests/r1',
};

describe('versionRequestMail', () => {
  it('shows both papers: title, authors and abstract', () => {
    const mail = versionRequestMail({
      ...base,
      added: {
        title: 'Old title',
        url: 'https://example.org/s/1',
        authors: ['A. One', 'B. Two'],
        abstract: 'First abstract.',
      },
      into: { title: 'New title', url: 'https://example.org/s/2', authors: null, abstract: null },
    });
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain('Old title');
      expect(part).toContain('A. One, B. Two');
      expect(part).toContain('First abstract.');
      expect(part).toContain('New title');
      expect(part).toContain('Authors hidden while under review.');
      expect(part).toContain('No abstract.');
    }
    expect(mail.text.indexOf('Old title')).toBeLessThan(mail.text.indexOf('New title'));
    expect(mail.text).toContain('https://example.org/versions/requests/r1?do=merge');
    expect(mail.text).toContain('https://example.org/versions/requests/r1?do=reject');
  });

  it('says when no authors are known', () => {
    const mail = versionRequestMail({
      ...base,
      added: { title: 'T', url: 'https://example.org/s/1', authors: [], abstract: 'x' },
      into: { title: 'U', url: 'https://example.org/s/2', authors: ['C'], abstract: 'y' },
    });
    expect(mail.text).toContain('No authors known.');
  });
});
