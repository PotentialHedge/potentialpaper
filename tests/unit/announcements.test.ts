import { describe, expect, it } from 'vitest';
import { parseDismissed, withDismissed } from '@/lib/announcements';
import { announcementHtmlProblem, sanitizeAnnouncementHtml } from '@/server/announcement-html';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('dismissed announcements', () => {
  it('adds an id newest last, once', () => {
    expect(withDismissed(undefined, A)).toBe(A);
    expect(withDismissed(`${A} ${B}`, A)).toBe(`${B} ${A}`);
  });

  it('keeps only ids, and reads an undecoded cookie', () => {
    expect(parseDismissed(`${A} junk <script>`)).toEqual([A]);
    expect(parseDismissed(`${A}%20${B}`)).toEqual([A, B]);
  });

  it('keeps the most recent 20', () => {
    let value: string | undefined;
    for (let i = 0; i < 25; i++) value = withDismissed(value, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const ids = parseDismissed(value);
    expect(ids).toHaveLength(20);
    expect(ids.at(-1)).toBe('00000000-0000-4000-8000-000000000024');
  });
});

describe('HTML announcements', () => {
  const ad =
    '<div style="display:flex; gap:12px; align-items:center"><img src="https://qedmarket.com/icon.svg" alt="" width="28" height="28">' +
    '<a href="https://qedmarket.com" class="bg-ink" style="background:var(--color-ink); color:var(--color-bg); padding:6px 16px">Open</a></div>';

  it('allows layout, classes, safe styles and https images', () => {
    expect(announcementHtmlProblem(ad)).toBeNull();
    const clean = sanitizeAnnouncementHtml(ad);
    expect(clean).toContain('style="background:var(--color-ink);color:var(--color-bg);padding:6px 16px"');
    expect(clean).toContain('class="bg-ink"');
    expect(clean).toContain('rel="noopener"');
  });

  it('refuses scripts, handlers, frames and forms', () => {
    expect(announcementHtmlProblem('<script>alert(1)</script>')).toMatch(/<script>/);
    expect(announcementHtmlProblem('<img src="https://x.org/a.png" onerror="alert(1)">')).toMatch(/onerror/);
    expect(announcementHtmlProblem('<iframe src="https://x.org"></iframe>')).toMatch(/iframe/);
    expect(announcementHtmlProblem('<form><input></form>')).toMatch(/form/);
    expect(announcementHtmlProblem('<a href="javascript:alert(1)">x</a>')).toMatch(/javascript/);
    expect(announcementHtmlProblem('<a href=" java\tscript:alert(1)">x</a>')).toMatch(/javascript/);
    expect(announcementHtmlProblem('<img src="http://x.org/a.png">')).toMatch(/http:/);
    expect(announcementHtmlProblem('<img src="//x.org/a.png">')).toMatch(/\/\//);
  });

  it('refuses styles that load, escape or overlay', () => {
    expect(announcementHtmlProblem('<div style="background:url(https://x.org/t.png)">x</div>')).toMatch(/background/);
    expect(announcementHtmlProblem('<div style="background:image-set(\'a.png\' 1x)">x</div>')).toMatch(/background/);
    expect(announcementHtmlProblem('<div style="color:\\75 rl(x)">x</div>')).toMatch(/color/);
    expect(announcementHtmlProblem('<div style="position:fixed; inset:0">x</div>')).toMatch(/position/);
  });

  it('strips what it refuses, as a second lock', () => {
    const clean = sanitizeAnnouncementHtml(
      '<p onclick="x()" style="color:red; background:url(https://x.org/t.png)">Hi<script>alert(1)</script></p>',
    );
    expect(clean).toBe('<p style="color:red">Hi</p>');
  });
});
