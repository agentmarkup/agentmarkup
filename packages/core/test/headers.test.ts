import { describe, expect, it } from 'vitest';
import {
  generateContentSignalHeaderValue,
  generateContentSignalHeaders,
  generateMarkdownCanonicalHeaders,
  mirrorPathIssue,
  patchHeadersFile,
  patchMarkdownCanonicalHeaders,
} from '../src/generators/headers.js';

describe('Content-Signal headers', () => {
  it('generates a default Content-Signal header value', () => {
    expect(generateContentSignalHeaderValue()).toBe(
      'ai-train=yes, search=yes, ai-input=yes'
    );
  });

  it('creates a headers block with markers', () => {
    const headers = generateContentSignalHeaders();
    expect(headers).toContain('# BEGIN agentmarkup Content-Signal');
    expect(headers).toContain('/*');
    expect(headers).toContain('Content-Signal: ai-train=yes, search=yes, ai-input=yes');
  });

  it('patches an existing _headers file without losing previous rules', () => {
    const existing = [
      '/*',
      '  X-Content-Type-Options: nosniff',
      '',
      '/llms.txt',
      '  Cache-Control: public, max-age=300',
      '',
    ].join('\n');

    const patched = patchHeadersFile(existing, {});

    expect(patched).toContain('X-Content-Type-Options: nosniff');
    expect(patched).toContain('/llms.txt');
    expect(patched).toContain('Content-Signal: ai-train=yes, search=yes, ai-input=yes');
  });

  it('preserves an existing matching Content-Signal block', () => {
    const existing = [
      '/*',
      '  X-Content-Type-Options: nosniff',
      '',
      '# BEGIN agentmarkup Content-Signal',
      '/*',
      '  Content-Signal: ai-train=yes, search=yes, ai-input=yes',
      '# END agentmarkup Content-Signal',
      '',
    ].join('\n');

    expect(patchHeadersFile(existing, {})).toBe(existing);
  });

  it('preserves equivalent hand-written directives regardless of order or spacing', () => {
    const existing = '/*\n  Content-Signal: search=yes, ai-input=yes, ai-train = no\n';
    expect(patchHeadersFile(existing, { aiTrain: 'no' })).toBe(existing);
  });

  it('mounts a configured path exactly once and still validates it', () => {
    const options = { contentSignalBasePath: '/docs/' };
    const mounted = patchHeadersFile(null, { path: '/guide/*' }, options);
    expect(mounted).toContain('\n/docs/guide/*\n');
    expect(patchHeadersFile(mounted, { path: '/docs/guide/*' }, options)).toBe(mounted);
    expect(() => patchHeadersFile(null, { path: ' ' }, options)).toThrow(/non-empty/);
  });

  it('does not write a Content-Signal block when the config is disabled', () => {
    const existing = ['/*', '  X-Content-Type-Options: nosniff', ''].join('\n');
    const patched = patchHeadersFile(existing, { enabled: false });
    expect(patched).not.toContain('# BEGIN agentmarkup Content-Signal');
    expect(patched).not.toContain('Content-Signal:');
  });

  it('rejects Content-Signal paths with control characters', () => {
    expect(() =>
      generateContentSignalHeaders({
        path: '/*\n/evil',
      })
    ).toThrow(/Invalid contentSignalHeaders\.path/);
  });

  it('rejects runtime Content-Signal directive values outside yes or no', () => {
    expect(() =>
      generateContentSignalHeaders({
        aiTrain: 'maybe' as 'yes',
      })
    ).toThrow(/Invalid contentSignalHeaders\.aiTrain "maybe"/);
  });

  it('creates markdown canonical headers for markdown mirrors', () => {
    const headers = generateMarkdownCanonicalHeaders([
      {
        markdownPath: '/index.md',
        canonicalUrl: 'https://example.com/',
      },
      {
        markdownPath: '/faq.md',
        canonicalUrl: 'https://example.com/faq',
      },
    ]);

    expect(headers).toContain('# BEGIN agentmarkup Markdown canonicals');
    expect(headers).toContain('/index.md');
    expect(headers).toContain('Link: <https://example.com/>; rel="canonical"');
    expect(headers).toContain('/faq.md');
    expect(headers).toContain('Link: <https://example.com/faq>; rel="canonical"');
  });

  it('patches markdown canonical headers without losing previous rules', () => {
    const existing = [
      '/*',
      '  X-Content-Type-Options: nosniff',
      '',
      '/llms.txt',
      '  Cache-Control: public, max-age=300',
      '',
    ].join('\n');

    const patched = patchMarkdownCanonicalHeaders(existing, [
      {
        markdownPath: '/pricing.md',
        canonicalUrl: 'https://example.com/pricing',
      },
    ]);

    expect(patched).toContain('X-Content-Type-Options: nosniff');
    expect(patched).toContain('/pricing.md');
    expect(patched).toContain(
      'Link: <https://example.com/pricing>; rel="canonical"'
    );
  });

  it('preserves existing matching markdown canonical rules without markers', () => {
    const existing = [
      '/index.md',
      '  Link: <https://example.com/>; rel="canonical"',
      '',
      '/faq.md',
      '  Link: <https://example.com/faq>; rel="canonical"',
      '',
    ].join('\n');

    expect(
      patchMarkdownCanonicalHeaders(existing, [
        {
          markdownPath: '/index.md',
          canonicalUrl: 'https://example.com/',
        },
        {
          markdownPath: '/faq.md',
          canonicalUrl: 'https://example.com/faq',
        },
      ])
    ).toBe(existing);
  });

  it('rejects markdown canonical entries with control characters', () => {
    expect(() =>
      generateMarkdownCanonicalHeaders([
        {
          markdownPath: '/faq.md\n/x',
          canonicalUrl: 'https://example.com/faq',
        },
      ])
    ).toThrow(/Invalid markdown canonical markdownPath/);
  });

  it.each([
    'https://example.com/a>; rel="x", <https://evil.example/',
    'https://example.com/a"b',
    'https://example.com/a b',
    'https://example.com/a\u00a0b',
    'https://example.com/a\u2028b',
    'https://example.com/a\u0085b',
    'https://a"/x',
    'https://user:pw@example.com/a',
    'javascript:alert(1)',
    '//evil.example/x',
    '/relative',
    'example.com',
  ])('SEC-05: the header writer refuses a target that is no plain http(s) URL: %j', (canonicalUrl) => {
    const entries = [{ markdownPath: '/a.md', canonicalUrl }];
    const message = /Invalid markdown canonical canonicalUrl/;
    expect(() => generateMarkdownCanonicalHeaders(entries)).toThrow(message);
    expect(() => patchMarkdownCanonicalHeaders(null, entries)).toThrow(message);
    expect(() =>
      patchHeadersFile(null, { enabled: false }, { markdownCanonicalEntries: entries })
    ).toThrow(message);
  });

  it('SEC-05: the header writer keeps an accepted target as given', () => {
    const headers = generateMarkdownCanonicalHeaders([
      { markdownPath: '/a.md', canonicalUrl: 'https://example.com' },
      { markdownPath: '/b.md', canonicalUrl: 'https://example.com/a,b;c?d=1&e=(2)' },
    ]);
    expect(headers).toContain('Link: <https://example.com>; rel="canonical"');
    expect(headers).toContain('Link: <https://example.com/a,b;c?d=1&e=(2)>; rel="canonical"');
  });

  it('SEC-05: an authored rule with the same URL in another spelling still counts as present', () => {
    const existing = [
      '/index.md',
      '  Link: <https://example.com>; rel="canonical"',
      '',
      '/a.md',
      '  Link: <https://example.com/caf\u00e9>; rel="canonical"',
      '',
    ].join('\n');
    expect(
      patchMarkdownCanonicalHeaders(existing, [
        { markdownPath: '/index.md', canonicalUrl: 'https://example.com/' },
        { markdownPath: '/a.md', canonicalUrl: 'https://example.com/caf%C3%A9' },
      ])
    ).toBe(existing);
  });

  it.each(['/u/*.md', '/*/a.md', '/u/:id.md', '/a:b.md', 'a.md', 'https://example.com/a.md', '# x'])(
    'CORE-HEADERS-PATH: the header writer refuses a mirror path with * or : or without a leading slash: %j',
    (markdownPath) => {
      const entries = [{ markdownPath, canonicalUrl: 'https://example.com/a' }];
      const message = /Invalid markdown canonical markdownPath/;
      expect(() => generateMarkdownCanonicalHeaders(entries)).toThrow(message);
      expect(() => patchMarkdownCanonicalHeaders(null, entries)).toThrow(message);
      expect(() => patchHeadersFile(null, {}, { markdownCanonicalEntries: entries })).toThrow(message);
    }
  );

  it('CORE-HEADERS-PATH: a configured Content-Signal path keeps its wildcard', () => {
    const headers = patchHeadersFile(null, { path: '/docs/*' }, {
      markdownCanonicalEntries: [{ markdownPath: '/a.md', canonicalUrl: 'https://example.com/a' }],
    });
    expect(headers).toContain('\n/docs/*\n  Content-Signal:');
    expect(headers).toContain('\n/a.md\n  Link:');
  });

  it.each([
    ['a.html', '/a.md', null],
    ['a b/100%/caf\u00e9.html', '/a b/100%/caf\u00e9.md', null],
    ['a?x.html', '/a?x.md', 'unaddressable'],
    ['d#r/index.html', '/d#r.md', 'unaddressable'],
    ['a\nb.html', '/a\nb.md', 'unaddressable'],
    ['a\u007f.html', '/a\u007f.md', 'unaddressable'],
    ['a\u009b.html', '/a\u009b.md', 'unaddressable'],
    ['a\u2028.html', '/a\u2028.md', 'unaddressable'],
    ['a\u2029.html', '/a\u2029.md', 'unaddressable'],
    ['*?.html', '/*?.md', 'unaddressable'],
    ['aa/..\\docs\\secret.html', '/aa/../docs/secret.md', 'unaddressable'],
    ['a\\b.html', '/a/b.md', 'unaddressable'],
    ['../a.html', '/../a.md', 'unaddressable'],
    ['p/%2e%2e.html', '/p/%2e%2e.md', 'unaddressable'],
    ['p/.%2E.md', '/p/.%2E.md', 'unaddressable'],
    ['p/%2e%2E/q/index.html', '/p/%2e%2E/q.md', 'unaddressable'],
    ['p/%2e.html', '/p/%2e.md', 'unaddressable'],
    ['p/...html', '/p/...md', 'unaddressable'],
    ['..html', '/..md', 'unaddressable'],
    ['a.html.html', '/a.html.md', 'unaddressable'],
    ['a/index.html.html', '/a/index.html.md', 'unaddressable'],
    ['a.html/index.html', '/a.html.md', 'unaddressable'],
    ['a.html.md', '/a.html.md', null],
    ['.well-known/a..b/%2ex/....html', '/.well-known/a..b/%2ex/....md', null],
    ['*.html', '/*.md', 'wildcard'],
    ['*/a.html', '/*/a.md', 'wildcard'],
    ['Help:Contents.html', '/Help:Contents.md', 'wildcard'],
    ['a.html', '/v:one/a.md', 'wildcard'],
  ])('CORE-HEADERS-PATH: mirrorPathIssue(%j, %j) is %j', (file, markdownPath, issue) => {
    expect(mirrorPathIssue(file, markdownPath)).toBe(issue);
  });
});
