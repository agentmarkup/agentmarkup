import { describe, expect, it } from 'vitest';
import { audit } from '../src/audit.js';
import { extractLinks, findPortfolioItemPages } from '../src/clients.js';
import { discoverAgencyClients } from '../src/discover-clients.js';
import type { FetchResult } from '../src/net.js';
// Shared with core and the website: it judges growth between sizes, not one size
// against a time budget, and sets this file's test timeout.
import { expectLinearAsync } from '../../core/test/helpers/linear.js';
import { cpuNow } from './helpers/cpu-clock.js';

const SLASH_RUNS = [5000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000, 640_000];

/** Times `run` on growing runs of slashes: a timeout cannot interrupt a regex. */
const expectLinear = (run: (slashes: string) => unknown) =>
  expectLinearAsync((n) => '/'.repeat(n), async (slashes) => run(slashes), SLASH_RUNS, { now: cpuNow });

function fetched(url: string, finalUrl = url): FetchResult {
  return {
    requestedUrl: url,
    finalUrl,
    status: 200,
    ok: true,
    headers: { 'content-type': 'text/html' },
    body: '',
    bodyBytes: 0,
    redirects: 0,
    blocked: false,
  };
}

// Compared with toBe on a boolean so a failure does not print 640,000 slashes.
describe('AUD-PATHKEY trailing slashes are trimmed in linear time', () => {
  it(
    'AUD-PATHKEY findPortfolioItemPages stays linear on a run of slashes',
    async () => {
      await expectLinear((slashes) => {
        const href = `https://agency.example/work${slashes}acme`;
        const links = extractLinks(`<a href="${href}">Acme</a>`, 'https://agency.example/');
        const items = findPortfolioItemPages(links, 'https://agency.example/');
        expect(items.length).toBe(1);
        expect(items[0] === href).toBe(true);
      });
    }
  );

  it(
    'AUD-PATHKEY discoverAgencyClients stays linear on a slash-run link',
    async () => {
      await expectLinear(async (slashes) => {
        const discovery = await discoverAgencyClients(
          {
            agencyDomain: 'agency.example',
            homepageUrl: 'https://agency.example/',
            homepageStatus: 200,
            homepageHtml: `<html><body><a href="/work${slashes}acme">Acme</a></body></html>`,
          },
          { fetchImpl: async () => new Response('', { status: 404 }), minGapMs: 0 }
        );
        // Read once as an index page, then skipped as an item page: both go through pathKey.
        expect(discovery.pagesFetched.map((page) => page.role)).toEqual(['homepage', 'portfolio']);
      });
    }
  );

  it(
    'AUD-PATHKEY markdown mirror URL stays linear on a slash-run final URL',
    async () => {
      await expectLinear(async (slashes) => {
        const target = 'https://t.example/';
        const finalUrl = `https://t.example/a${slashes}b`;
        const requested: string[] = [];
        await audit(target, {
          fetchImpl: async (url) => {
            requested.push(url);
            return fetched(url, url === target ? finalUrl : url);
          },
          fetchedAt: '2026-12-24T00:00:00.000Z',
        });
        expect(requested.includes(`${finalUrl}.md`)).toBe(true);
      });
    }
  );

  it(
    'AUD-PATHKEY origin fallback stays linear on a slash-run target that is not a URL',
    async () => {
      await expectLinear(async (slashes) => {
        const target = `not a url${slashes}x`;
        const requested: string[] = [];
        await audit(`${target}//`, {
          fetchImpl: async (url) => {
            requested.push(url);
            return fetched(url);
          },
          fetchedAt: '2026-12-24T00:00:00.000Z',
        });
        expect(requested.includes(`${target}/robots.txt`)).toBe(true);
      });
    }
  );

  it('AUD-PATHKEY trailing slash still does not matter for skip', () => {
    const base = 'https://a.example/';
    const links = extractLinks('<a href="/work/acme/">A</a><a href="/work/acme">B</a>', base);
    expect(findPortfolioItemPages(links, base, ['https://a.example/work/acme//'])).toEqual([]);
    expect(findPortfolioItemPages(links, base)).toEqual(['https://a.example/work/acme/']);
  });
});
