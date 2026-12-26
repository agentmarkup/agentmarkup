import { describe, expect, it, vi } from 'vitest';
import { findMirrorOwners } from '../src/generators/mirror-owners.js';
import { normalizePagePath } from '../src/html.js';

/** The files that lose their URL, each with the file that keeps it. */
function losers(...files: string[]): Record<string, string> {
  const pages = files.map((file) => ({ file, pagePath: normalizePagePath(`/${file}`) }));
  const owners = findMirrorOwners('https://example.com/base/', pages);
  return Object.fromEntries([...owners].map(([page, owner]) => [page.file, owner.file]));
}

describe('findMirrorOwners', () => {
  // Names that differ only in case need a case-sensitive file system, so no build test covers them.
  it.each([
    ['index.html', 'INDEX.html'],
    ['docs/index.html', 'docs/INDEX.html'],
    ['docs/index.html', 'docs/Index.html'],
    ['docs/index.html', 'docs/index.HTML'],
    ['docs.html', 'docs.HTML'],
    ['docs/index.html', 'docs.HTML'],
    ['docs.html', 'docs/INDEX.html'],
  ])('CORE-DUPURL: %s keeps its URL beside %s', (real, other) => {
    expect(losers(real, other)).toEqual({ [other]: real });
    expect(losers(other, real)).toEqual({ [other]: real });
  });

  it.each([
    ['docs.html', 'do%63s.html'],
    ['caf\u00e9.html', 'caf%c3%a9.html'],
    ['caf\u00e9.html', 'caf%C3%A9.html'],
    ['a/b.html', 'a%2Fb.html'],
    ['a/b.html', 'a%2fb.html'],
    ['100%.html', '100%25.html'],
    ['index.html', '%69ndex.html'],
    ['index.html', '%49NDEX.html'],
    ['docs/index.html', 'docs/%69ndex.html'],
    ['docs/index.html', 'docs%2Findex.html'],
    ['docs/index.html', 'docs/index%2Ehtml.html'],
    ['docs/index.html', 'do%63s.html'],
    ['docs.html', 'docs%2Ehtml.html'],
    ['docs.html', 'docs%2ehtml.html'],
    ['docs.html', 'docs%2Findex.html'],
    ['a b.html', 'a%20b/%69ndex.html'],
  ])('CORE-DUPURL: %s keeps its URL beside the escaped %s', (real, other) => {
    expect(losers(real, other)).toEqual({ [other]: real });
    expect(losers(other, real)).toEqual({ [other]: real });
  });

  it('CORE-DUPURL: names with URLs of their own all keep them', () => {
    expect(losers('docs.html', 'Docs.html', 'INDEX/a.html', 'index/a.html', 'a+b.html', 'a b.html')).toEqual({});
    expect(losers('docs.html', 'do%2563s.html', 'caf\u00e9.html', 'caf%25C3%25A9.html')).toEqual({});
    expect(losers('INDEX.html', 'do%63s.html')).toEqual({});
    expect(losers('docs.html', 'docs/%69ndex/index.html')).toEqual({});
    expect(losers('docs/index.html', 'docs/%2569ndex.html', 'docs%252Ehtml.html')).toEqual({});
    expect(losers('x.html', 'x%3F.html', 'x%23.html', 'x%3Fy.html', 'a/b.html', 'a%5Cb.html')).toEqual({});
    expect(losers('100%.html', '100.html', '100%/index%.html')).toEqual({});
  });

  it('CORE-DUPURL: two entries of one name are equal in the order, and the first one given keeps the URL', () => {
    const pages = Array.from({ length: 100 }, () => ({ file: 'a.html', pagePath: '/a' }));
    // V8 keeps the order of entries that a comparator calls unequal both ways; the specification leaves it open.
    const sort = vi.spyOn(Array.prototype, 'sort');
    const owners = findMirrorOwners('https://example.com/', pages);
    const compare = sort.mock.calls[0][0] as (a: unknown, b: unknown) => number;
    const ranked = sort.mock.contexts[0] as unknown[];
    sort.mockRestore();

    expect([compare(ranked[0], ranked[1]), compare(ranked[1], ranked[0]), compare(ranked[0], ranked[0])]).toEqual([0, 0, 0]);
    expect(owners.size).toBe(99);
    expect([...owners.values()].every((owner) => owner === pages[0])).toBe(true);
  });
});
