import { describe, expect, it } from 'vitest';
import { paperText, samePaperProbability } from '@/server/same-paper';

describe('paperText', () => {
  it('shows the authors only when they may be shown', () => {
    const paper = { title: 'T', abstract: 'A', authors: ['Ada', 'Grace'] };
    expect(paperText(paper)).toBe('Title: T\nAuthors: Ada, Grace\nAbstract: A');
    expect(paperText({ ...paper, authors: null })).toBe('Title: T\nAuthors: not shown (anonymous)\nAbstract: A');
    expect(paperText({ ...paper, authors: [], abstract: null })).toBe('Title: T\nAuthors: not given');
  });
});

describe('samePaperProbability', () => {
  it('gives no answer without a key, so nothing merges', async () => {
    const key = process.env.NANOGPT_API_KEY;
    delete process.env.NANOGPT_API_KEY;
    try {
      expect(
        await samePaperProbability(
          { title: 'a', abstract: null, authors: [] },
          { title: 'a', abstract: null, authors: [] },
        ),
      ).toBeNull();
    } finally {
      if (key !== undefined) process.env.NANOGPT_API_KEY = key;
    }
  });
});
