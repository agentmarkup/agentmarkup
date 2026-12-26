import { describe, expect, it } from 'vitest';
import { CRAWLER_AGENTS } from '../src/agents.js';
import { audit } from '../src/audit.js';
import { analyzeCrawlerAccess } from '../src/analyzers/crawler-access.js';
import {
  analyzeJsDependence,
  analyzeMachineReadable,
  analyzeMarkdown,
  analyzeMetadata,
  analyzeNotFoundHandling,
  analyzeRobots,
  analyzeSitemap,
  isRealTextResource,
  visibleText,
} from '../src/analyzers/site-checks.js';
import type { FetchResult } from '../src/net.js';
// Shared with core and the website: it judges growth between sizes, not one size
// against a time budget, and sets this file's test timeout.
import {
  expectLinear as expectLinearGrowth,
  expectLinearAsync,
} from '../../core/test/helpers/linear.js';
import { cpuNow } from './helpers/cpu-clock.js';

const DOUBLING_SIZES = [
  4096, 8192, 16_384, 32_768, 65_536, 131_072, 262_144, 524_288, 1_048_576,
];
/** The default body limit of `safeFetch`: page checks read all of it. */
const PAGE_SIZES = [...DOUBLING_SIZES, 5_242_880];

function page(body: string, contentType = 'text/html'): FetchResult {
  return {
    requestedUrl: 'https://example.com/',
    finalUrl: 'https://example.com/',
    status: 200,
    ok: true,
    headers: { 'content-type': contentType },
    body,
    bodyBytes: body.length,
    redirects: 0,
    blocked: false,
  };
}

const text = (body: string) => page(body, 'text/plain');
const repeat = (unit: string, chars: number) =>
  unit.repeat(Math.ceil(chars / unit.length));

/**
 * Grows the input step by step and fails at the first step whose CPU time grew
 * clearly faster than its size, so a superlinear scan fails in seconds instead of
 * hanging the run at 1 MiB (a test timeout cannot interrupt a synchronous regex).
 */
function expectLinear(
  make: (n: number) => string,
  run: (input: string) => unknown,
  sizes: readonly number[] = DOUBLING_SIZES
) {
  expectLinearGrowth(make, run, sizes, { now: cpuNow });
}

describe('N2 remote bodies are scanned in linear time', () => {
  it.each(['<', '<script>', '<script ', '<style>x', '<noscript><template>', '<>', '</script>', '<a>'])(
    'N2 visible text stays linear with doubling sizes: %j',
    (unit) => {
      expectLinear((n) => repeat(unit, n), (body) => analyzeJsDependence(page(body)), PAGE_SIZES);
      expectLinear(
        (n) => repeat(unit, n),
        (body) =>
          analyzeCrawlerAccess(page(body), [{ agent: CRAWLER_AGENTS[0], result: page(body) }]),
        PAGE_SIZES
      );
    }
  );

  it.each(['<div id="root" ', '<div id="root">', "<main id='app'> ", '<div '])(
    'N2 empty-root check stays linear with doubling sizes: %j',
    (unit) => {
      expectLinear((n) => repeat(unit, n), (body) => analyzeJsDependence(page(body)));
    }
  );

  it.each(['<', '<head ', '<head>', '<script ', '<style ', '<>'])(
    'N2 soft-404 comparison stays linear with doubling sizes: %j',
    (unit) => {
      expectLinear(
        (n) => repeat(unit, n),
        (body) => analyzeNotFoundHandling(page(body), page(body))
      );
    }
  );

  it.each<[string, (n: number) => string]>([
    ['<title', (n) => repeat('<title', n)],
    ['<title>', (n) => repeat('<title>', n)],
    ['<meta ', (n) => repeat('<meta ', n)],
    ['<link ', (n) => repeat('<link ', n)],
    [
      'one long content value',
      (n) => `<title>x</title><meta name=description content="${'a'.repeat(n)}>`,
    ],
    ['many content= in one tag', (n) => `<meta name=description ${repeat('content=" ', n)}>`],
    ['many rel= in one tag', (n) => `<link ${repeat('rel=x ', n)}>`],
  ])(
    'N2 metadata scan stays linear with doubling sizes: %s',
    (_name, make) => {
      expectLinear(make, (body) => analyzeMetadata(page(body)));
      expectLinear(make, (body) => analyzeMarkdown(page(body), text('')));
    }
  );

  it.each(['\n', ' \n', '\r', 'sitemap\n', 'sitemap '])(
    'N2 robots Sitemap detection stays linear with doubling sizes: %j',
    (unit) => {
      expectLinear(
        (n) => repeat(unit, n),
        (body) => analyzeSitemap(page('', 'application/xml'), text(body))
      );
    }
  );

  // `.` does not match U+2028, so `\s*(.+)$` retried every split of the spaces.
  it.each(['User-agent:', 'Content-Signal:', 'Disallow:'])(
    'N2 robots field values stay linear with doubling sizes: %s',
    (field) => {
      expectLinear(
        (n) => `${field}${' '.repeat(n)}x\u2028y`,
        (body) => analyzeRobots(text(body)),
        DOUBLING_SIZES.filter((n) => n <= 262_144)
      );
      expectLinear(
        (n) => `${field}${repeat(' \u2028', n)}x\u2028y`,
        (body) => analyzeRobots(text(body)),
        DOUBLING_SIZES.filter((n) => n <= 262_144)
      );
    }
  );

  const comments = (count: number) => `${'<!-- a -->'.repeat(count)}\nUser-agent: *\n`;
  it.each<[string, (body: string) => unknown]>([
    ['robots.txt', (body) => analyzeRobots(text(body))],
    ['llms.txt', (body) => analyzeMachineReadable(page(''), text(body))],
    ['markdown mirror', (body) => analyzeMarkdown(page(''), text(body))],
    ['sitemap', (body) => analyzeSitemap(page(body, 'application/xml'), text(''))],
  ])(
    'N2 HTML-body sniffing is not exponential in the number of comments: %s',
    (_name, run) => {
      expectLinear(comments, run, [20, 24, 28, 32, 60, 5000]);
      // Every size, so that growth shows between two small ones. With 4 KB and 64 KB
      // only, the first is barely measurable and a quadratic scan costs seconds at the second.
      expectLinear((n) => repeat('<!-- a ', n), run);
      expectLinear((n) => `<!doctype${' '.repeat(n)}`, run);
      expect(isRealTextResource(text(comments(60)))).toBe(true);
    }
  );

  it('N2 a comment ends at its first -->', () => {
    expect(isRealTextResource(text('<!-- a -->x<!-- b --><!doctype html>'))).toBe(true);
    expect(isRealTextResource(text('<!-- a -->\n<!doctype html>'))).toBe(false);
    expect(isRealTextResource(text('\uFEFF <!-- a --><!-- b -->\n<!DOCTYPE  html>'))).toBe(false);
    expect(isRealTextResource(text('<html>'))).toBe(false);
  });
});

describe('N2 llms.txt link validation is linear', () => {
  it.each<[string, (n: number) => string]>([
    ...['[', '[x](', '[](', '[\\](', '`[', '[a](b) [', '[]()'].map(
      (unit): [string, (n: number) => string] => [unit, (n) => repeat(unit, n)]
    ),
    ['[ with one escaped link end', (n) => `${'['.repeat(n)}\\](x)`],
    ['[ with one bad escape', (n) => `${'['.repeat(n)}\\\r](x)`],
    ['[ in lines of 4 KB', (n) => repeat(`${'['.repeat(4095)}\n`, n)],
  ])(
    'N2 analyzeMachineReadable(llms.txt) stays linear with doubling sizes: %j',
    (_name, make) => {
      expectLinear(make, (body) => analyzeMachineReadable(page(''), text(body)));
    }
  );

  it('N2 audit() is not held past its deadline by a hostile llms.txt', async () => {
    // The checks run after the last request, where the deadline cannot stop them.
    const deadlineMs = 1000;
    await expectLinearAsync(
      (n) => text('['.repeat(n)),
      async (llms) => {
        const report = await audit('https://example.com/', {
          fetchedAt: 'x',
          deadlineMs,
          fetchImpl: async (url) => (url.endsWith('/llms.txt') ? llms : page('<title>t</title>')),
        });
        expect(report.findings.map((f) => f.code)).toContain('llms.invalid');
      },
      [16_384, 65_536, 262_144, 1_048_576],
      { ceilingMs: deadlineMs, now: cpuNow }
    );
  });
});

describe('N2 pages with more than 1 MB of markup', () => {
  const words = ' word'.repeat(5000);
  const giantStyle = `<style>${'.a{color:red}'.repeat(90_000)}</style>`;
  const giantScript = `<script>${'x=1;'.repeat(290_000)}</script>`;
  const head = (title: string) =>
    `<title>${title}</title><meta name="description" content="d"><link rel="canonical" href="/">`;

  it('N2 a different not-found page behind the same giant style is not called identical', () => {
    const home = page(`<head>${head('Home')}${giantStyle}</head><h1>Home</h1>${words}`);
    const other = page(`<head>${head('Gone')}${giantStyle}</head><h1>Page not found</h1>`);
    expect(analyzeNotFoundHandling(home, other)[0]).toMatchObject({
      code: 'notfound.soft-404-custom',
      level: 'warn',
    });
    expect(analyzeNotFoundHandling(home, home)[0].code).toBe('notfound.soft-404');
  });

  it('N2 visible text that differs only after 1 MB is not called identical', () => {
    const long = '<p>x</p>'.repeat(140_000);
    const [found] = analyzeNotFoundHandling(page(`${long}Home`), page(`${long}Not found`));
    expect(found.code).toBe('notfound.soft-404-custom');
  });

  it('N2 head tags and text behind a giant style or script are read', () => {
    for (const block of [giantStyle, giantScript]) {
      const large = page(`<head>${block}${head('Home')}</head><div id="root">${words}</div>`);
      expect(analyzeMetadata(large)[0].code).toBe('meta.complete');
      expect(analyzeJsDependence(large)[0]).toMatchObject({
        code: 'js.server-rendered',
      });
    }
  });

  it('N2 an empty root behind a giant script is still an empty shell', () => {
    const [found] = analyzeJsDependence(page(`${giantScript}<div id="root"></div>`));
    expect(found).toMatchObject({ code: 'js.empty-shell', level: 'error' });
  });

  const SHELL = '<div id="root"></div>';
  const sprite = `<svg>${'<symbol id="i"><path d="M0 0h24v24H0z"/></symbol>'.repeat(24_000)}</svg>`;
  const dataImage = `<img alt="" src="data:image/png;base64,${'A'.repeat(1_150_000)}">`;

  it.each([
    ['a sprite before the root (case E)', `${sprite}${SHELL}`],
    ['a data-URI image after the root (case F)', `${SHELL}${dataImage}`],
  ])('N2 a JavaScript shell stays an error with %s', async (_name, body) => {
    const html = `<head>${head('SPA')}</head><body>${body}<script src="/app.js"></script></body>`;
    const report = await audit('https://example.com/', {
      fetchedAt: 'x',
      fetchImpl: async (url) => (new URL(url).pathname === '/' ? page(html) : text('')),
    });
    expect(report.findings.find((f) => f.code.startsWith('js.'))).toMatchObject({
      code: 'js.empty-shell',
      level: 'error',
      evidence: 'raw text length=3; empty root container detected',
    });
    expect(report.summary.worst).toBe('error');
  });

  it('N2 text after 1 MB of markup still counts (case G)', () => {
    for (const body of [`${sprite}<main>${words}</main>`, `${SHELL}${sprite}${words}`]) {
      expect(analyzeJsDependence(page(body))[0]).toMatchObject({
        code: 'js.server-rendered',
        evidence: `raw text length=${words.length - 1}`,
      });
    }
  });

  it('N2 a crawler that gets 30% of a 4 MB article is reported (case H)', () => {
    const article = '<p>Real words for readers and crawlers.</p>'.repeat(95_000);
    const thin = article.slice(0, article.length * 0.3);
    const probe = (body: string) =>
      analyzeCrawlerAccess(page(article), [{ agent: CRAWLER_AGENTS[0], result: page(body) }])[0];
    expect(probe(thin).code).toBe('crawler.content-differential');
    expect(probe(article).code).toBe('crawler.accessible');
  });

  it('N2 a page with an unclosed script keeps its text', () => {
    expect(visibleText('<script>abc')).toBe('abc');
  });
});
