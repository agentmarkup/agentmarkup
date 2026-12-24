import { describe, expect, it } from 'vitest';

import { generateMarkdownCanonicalHeaders } from '../src/generators/headers.js';
import { generatePageMarkdown, resolveMarkdownCanonicalUrl } from '../src/generators/markdown.js';

const SITE = 'https://example.com';
const PAGE_PATH = '/page';
const OWN_URL = 'https://example.com/page';

/** The Link header line of a mirror: one target, nothing after it but the relation. */
const ONE_TARGET = /^ {2}Link: <https?:\/\/[^<>"\s]+>; rel="canonical"$/;

/** `href` is the attribute source, with references where the page has them. */
const pageWith = (...hrefs: string[]) => ({
  html: `${hrefs.map((href) => `<link rel="canonical" href="${href}">`).join('')}<main><p>x</p></main>`,
  pagePath: PAGE_PATH,
  siteUrl: SITE,
});
const canonicalOf = (...hrefs: string[]) => resolveMarkdownCanonicalUrl(pageWith(...hrefs));
const sourceOf = (...hrefs: string[]) => generatePageMarkdown(pageWith(...hrefs)).split('\n')[0];

function linkLines(canonicalUrl: string): string[] {
  return generateMarkdownCanonicalHeaders([{ markdownPath: '/page.md', canonicalUrl }])
    .split('\n')
    .filter((line) => !line.startsWith('#') && line.trim() !== '' && line !== '/page.md');
}

describe('SEC-05: canonical URL of a mirror', () => {
  it.each([
    [
      'a second link in references',
      'https://example.com/a&gt;; rel=&quot;preload&quot;, &lt;https://evil.example/x',
      'https://example.com/a%3E;%20rel=%22preload%22,%20%3Chttps://evil.example/x',
    ],
    [
      'numeric references',
      'https://example.com/a&#62;&#x3b; rel&#61;x&#44; &#60;https://evil.example/x',
      'https://example.com/a%3E;%20rel=x,%20%3Chttps://evil.example/x',
    ],
    ['raw angle brackets', 'https://example.com/a,<https://evil.example/>;rel=canonical', 'https://example.com/a,%3Chttps://evil.example/%3E;rel=canonical'],
    ['a quote', 'https://example.com/a&quot;b', 'https://example.com/a%22b'],
    ['a space', 'https://example.com/a b', 'https://example.com/a%20b'],
    ['metacharacters in query and fragment', 'https://example.com/?a=&gt;,&lt;&quot;#&gt;,&lt;&quot;', 'https://example.com/?a=%3E,%3C%22#%3E,%3C%22'],
    ['a user part that imitates a host', 'https://evil.example\\@example.com/', 'https://evil.example/@example.com/'],
  ])('SEC-05: a canonical cannot end the Link target: %s', (_name, href, expected) => {
    const canonical = canonicalOf(href);
    expect(canonical).toBe(expected);
    const [line, ...others] = linkLines(canonical!);
    expect(others).toEqual([]);
    expect(line).toMatch(ONE_TARGET);
  });

  it.each([
    ['https://[2001:db8::1]/a', 'https://[2001:db8::1]/a', 'https://[2001:db8::1]/a'],
    ['http://[2001:DB8::1]:8080/a[b](c)', 'http://[2001:db8::1]:8080/a[b](c)', 'http://[2001:db8::1]:8080/a%5Bb%5D%28c%29'],
  ])('SEC-05: the Source line keeps an IPv6 host: %s', (href, canonical, source) => {
    expect(canonicalOf(href)).toBe(canonical);
    expect(sourceOf(href)).toBe(`Source: ${source}`);
  });

  it.each([
    'javascript:alert(1)',
    'java&#9;script:alert(1)',
    'data:text/html,x',
    'ftp://example.com/a',
    '//evil.example/x',
    '/relative',
    'relative',
    'https:example.com/x',
    'https:\\\\evil.example',
    'https://',
    'https://user:pw@example.com/a',
    'https://user@example.com/a',
    'https://exa mple.com/',
    'https://a&quot;/x',
    'https://x&quot;,&lt;https://evil.example/&gt;;rel=canonical',
    "https://a'b/",
    'https://a;b,c/',
    '',
  ])('SEC-05: a canonical that is no plain http(s) URL gives way to the page URL: %s', (href) => {
    expect(canonicalOf(href)).toBe(OWN_URL);
    expect(sourceOf(href)).toBe(`Source: ${OWN_URL}`);
  });

  it.each(['&#10;X-Evil: 1', '&#13;', '&#9;', '&#x2028;', '&#x2029;', '\u0085', '&#127;'])(
    'SEC-05: a control character is refused before the URL parser drops it: %j',
    (character) => {
      expect(canonicalOf(`https://example.com/a${character}b`)).toBe(OWN_URL);
    }
  );

  it('SEC-05: an invalid canonical does not hide a valid one after it', () => {
    expect(canonicalOf('javascript:alert(1)', 'https://example.com/docs/')).toBe('https://example.com/docs/');
  });

  it('SEC-05: a cross-origin canonical is kept and serialised', () => {
    expect(canonicalOf('HTTPS://WWW.Example.net:443/A?q=&lt;x&gt;#f')).toBe('https://www.example.net/A?q=%3Cx%3E#f');
    expect(canonicalOf(' http://[::1]:8080/x ')).toBe('http://[::1]:8080/x');
  });

  it('SEC-05: the page URL is serialised too', () => {
    const own = (pagePath: string, siteUrl = SITE) => resolveMarkdownCanonicalUrl({ html: '', pagePath, siteUrl });
    expect(own('/u/a b>, <x')).toBe('https://example.com/u/a%20b%3E,%20%3Cx');
    expect(own('/u/q#a?b')).toBe('https://example.com/u/q%23a%3Fb');
    expect(own('/a', 'https://user:pw@example.com/docs/?q#f')).toBe('https://example.com/docs/a');
    expect(own('/a', 'javascript:alert(1)')).toBeNull();
    expect(own('/a', 'example.com')).toBeNull();
  });

  it('SEC-05: the page URL of an ordinary path is site plus path, unchanged', () => {
    const next = random();
    for (let run = 0; run < 500; run += 1) {
      const segments = Array.from({ length: next(4) }, () =>
        Array.from({ length: 1 + next(6) }, () => 'abcxyz019_-'[next(11)]).join('')
      );
      const pagePath = `/${segments.join('/')}${segments.length && next(3) === 0 ? '.v1' : ''}`;
      for (const site of [SITE, `${SITE}/`, `${SITE}/docs`, `${SITE}/docs/`]) {
        expect(resolveMarkdownCanonicalUrl({ html: '', pagePath, siteUrl: site })).toBe(
          `${site.replace(/\/$/, '')}${pagePath}`
        );
      }
    }
  });

  it('SEC-05 property: whatever the href, the header line has one target', () => {
    const pieces = [
      '<', '>', '"', "'", ',', ';', ' ', '\t', '\n', '\\', '&', '#', '?', '%', ':', '/', '@', '[', ']', '(', ')',
      '`', '{', '}', '|', '^', '\u2028', '\u0085', '\u00a0', '\u00e9', '\ud800', '&lt;', '&gt;', '&quot;', '&#60;', '&#x3e;',
      '&#10;', '&comma;', 'https://', 'http://', 'javascript:', 'a', 'example.com', 'rel=x',
    ];
    const next = random();
    let authored = 0;
    for (let run = 0; run < 100_000; run += 1) {
      let href = ['https://', 'https://example.com/', ''][next(3)];
      for (let count = next(12); count >= 0; count -= 1) {
        href += pieces[next(pieces.length)];
      }
      const canonical = canonicalOf(href.replaceAll('"', '&quot;'))!;
      authored += canonical === OWN_URL ? 0 : 1;
      const rows = linkLines(canonical);
      // A plain comparison first: 100,000 expect calls with messages take seconds.
      if (rows.length !== 1 || !ONE_TARGET.test(rows[0]) || new URL(canonical).href !== canonical) {
        expect.fail(`${JSON.stringify(href)} gave ${JSON.stringify(rows)}`);
      }
    }
    // The run means nothing when every href is refused.
    expect(authored).toBeGreaterThan(10_000);
  });
});

/** Seeded: `next(n)` is an integer below n. */
function random(): (limit: number) => number {
  let state = 20261224;
  return (limit) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % limit;
  };
}
