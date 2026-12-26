import { describe, expect, it } from 'vitest';

import { expectLinear } from '../../packages/core/test/helpers/linear';
import { normalizationNote } from '../src/checker/scan-meta';
import type { SiteCheckResponse } from '../src/checker/types';

const ROOT = 'https://example.com/';

function result(normalizedFrom: string | undefined, targetUrl = ROOT): SiteCheckResponse {
  return { normalizedFrom, targetUrl } as SiteCheckResponse;
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('normalizationNote', () => {
  it.each([
    ['slashes before a last character', (size: number) => `${ROOT}${'/'.repeat(size)}x`],
    ['slashes before a query', (size: number) => `${ROOT}a${'/'.repeat(size)}?q`],
    ['slashes at the end', (size: number) => `${ROOT}${'/'.repeat(size)}`],
  ])('WEB-LINEAR-SCANMETA: reads an entered URL with a long run of slashes in linear time: %s', (_, make) => {
    // The old `/\/+$/` rescanned the rest of the run from each of its slashes:
    // 100,000 slashes before one more character froze the report for seconds.
    expectLinear((size) => result(make(size)), normalizationNote);
    expectLinear((size) => result(`${ROOT}docs`, make(size)), normalizationNote);
  });

  it.each([
    ['https://example.com', ROOT],
    ['https://example.com/', ROOT],
    ['https://example.com//', ROOT],
    ['https://example.com/', 'https://example.com'],
    ['https://example.com/docs/', 'https://example.com/docs'],
  ])('says nothing when %s and %s differ only in trailing slashes', (from, target) => {
    expect(normalizationNote(result(from, target))).toBeNull();
  });

  it.each([
    ['https://example.com/docs', ROOT],
    ['https://example.com/docs/', ROOT],
    ['https://example.com//docs', 'https://example.com/docs'],
    ['https://example.com/?q=/', ROOT],
    ['/', ROOT],
  ])('names the entered URL when %s is more than %s', (from, target) => {
    expect(normalizationNote(result(from, target))).toBe(`You entered ${from}; the checker scans the site root.`);
  });

  it('says nothing without an entered URL', () => {
    expect(normalizationNote(result(undefined))).toBeNull();
    expect(normalizationNote(result(''))).toBeNull();
  });

  it('decides as the old regex did for every mix of slashes and other characters', () => {
    const old = (url: string) => url.replace(/\/+$/, '');
    const random = seeded(121);
    const pieces = ['/', '//', 'a', '.', '?', '#', ' ', '\n', '\\', 'https://example.com'];
    const draw = () => {
      let out = '';
      for (let count = Math.floor(random() * 9); count > 0; count -= 1) out += pieces[Math.floor(random() * pieces.length)];
      return out;
    };
    let mismatch: [string, string] | null = null;
    for (let round = 0; round < 50_000 && mismatch === null; round += 1) {
      const from = draw();
      const target = draw();
      const expected = !from || old(from) === old(target) ? null : `You entered ${from}; the checker scans the site root.`;
      if (normalizationNote(result(from, target)) !== expected) mismatch = [from, target];
    }
    expect(mismatch).toBeNull();
  });
});
