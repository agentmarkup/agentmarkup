import { describe, expect, it } from 'vitest';
import {
  generateContentSignalHeaderValue,
  generateContentSignalHeaders,
  generateMarkdownCanonicalHeaders,
  hasMatchingContentSignalHeaders,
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
    // The site's block has another path. With the same path the file is converted, see CORE-HEADERS-MERGE.
    const existing = [
      '/llms.txt',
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

  describe('CORE-HEADERS-MERGE: Content-Signal joins a rule block the site already has for its path', () => {
    // Cloudflare Pages serves only the last block of a path, so a second block drops the site's headers.
    const BEGIN = '# BEGIN agentmarkup Content-Signal';
    const END = '# END agentmarkup Content-Signal';
    const config = { aiTrain: 'no' } as const;
    const SIGNAL = 'Content-Signal: ai-train=no, search=yes, ai-input=yes';
    const userBlock = ['/*', '  X-Frame-Options: DENY', '  X-Test-First: one'];
    const merged = [...userBlock, `  ${BEGIN}`, `  ${SIGNAL}`, `  ${END}`, ''].join('\n');
    const pathLines = (headers: string, path: string) =>
      headers.split('\n').filter((line) => line === path);

    it('puts the managed lines inside the block, after its last header line', () => {
      const patched = patchHeadersFile([...userBlock, ''].join('\n'), config);
      expect(patched).toBe(merged);
      expect(pathLines(patched, '/*')).toHaveLength(1);
      expect(hasMatchingContentSignalHeaders(patched, config)).toBe(true);
    });

    it('handles a block at the end of a file without a trailing newline', () => {
      expect(patchHeadersFile(userBlock.join('\n'), config)).toBe(merged);
    });

    it('keeps tab indentation', () => {
      const existing = '/*\n\tX-Frame-Options: DENY\n';
      expect(patchHeadersFile(existing, config)).toBe(
        `${existing}\t${BEGIN}\n\t${SIGNAL}\n\t${END}\n`
      );
    });

    it('changes nothing else in a file with several blocks, comments and empty lines', () => {
      const before = ['# security', '/llms.txt', '  Cache-Control: public, max-age=300', '', '/docs/*'];
      const own = ['  X-Frame-Options: DENY', '  # kept below the headers'];
      const after = ['', '', '# other rules', '/*', '  X-Content-Type-Options: nosniff', '', ''];
      const signalConfig = { ...config, path: '/docs/*' };
      const patched = patchHeadersFile([...before, ...own, ...after].join('\n'), signalConfig);

      expect(patched).toBe(
        [...before, own[0], `  ${BEGIN}`, `  ${SIGNAL}`, `  ${END}`, own[1], ...after].join('\n')
      );
      expect(patchHeadersFile(patched, signalConfig)).toBe(patched);
    });

    it('uses the last block when the site repeats the path, the one Cloudflare Pages serves', () => {
      const existing = '/*\n  X-One: 1\n\n/a\n  X-A: 1\n\n/*\n  X-Two: 2\n';
      const patched = patchHeadersFile(existing, config);
      expect(patched).toBe(`${existing}  ${BEGIN}\n  ${SIGNAL}\n  ${END}\n`);
      expect(patchHeadersFile(patched, config)).toBe(patched);
    });

    it('joins the block of the mounted path', () => {
      const options = { contentSignalBasePath: '/docs' };
      const existing = '/*\n  X-Root: 1\n\n/docs/*\n  X-Docs: 1\n';
      const patched = patchHeadersFile(existing, config, options);
      expect(patched).toBe(`${existing}  ${BEGIN}\n  ${SIGNAL}\n  ${END}\n`);
      expect(patchHeadersFile(patched, config, options)).toBe(patched);
      expect(hasMatchingContentSignalHeaders(patched, config, '/docs')).toBe(true);
    });

    it('keeps the standalone block when no block of the site has the same path', () => {
      const existing = '/docs/*\n  X-Frame-Options: DENY\n';
      const standalone = `${existing}\n${BEGIN}\n/*\n  ${SIGNAL}\n${END}\n`;
      const patched = patchHeadersFile(existing, config);
      expect(patched).toBe(standalone);
      expect(patchHeadersFile(patched, config)).toBe(standalone);
      expect(patchHeadersFile(patchHeadersFile(patched, config), config)).toBe(standalone);
      expect(patchHeadersFile(patched, {})).toBe(
        standalone.replace('ai-train=no', 'ai-train=yes')
      );
    });

    const standaloneBlock = [BEGIN, '/*', `  ${SIGNAL}`, END];
    it.each([
      ['at the end', [...userBlock, '', ...standaloneBlock, ''], merged],
      ['at the start', [...standaloneBlock, '', ...userBlock, ''], merged],
      [
        'in the middle',
        ['/a', '  X-A: 1', '', ...standaloneBlock, '', ...userBlock, ''],
        `/a\n  X-A: 1\n\n${merged}`,
      ],
    ])('converts a file patched by an earlier version, standalone block %s', (_name, old, expected) => {
      const patched = patchHeadersFile(old.join('\n'), config);

      expect(patched).toBe(expected);
      expect(pathLines(patched, '/*')).toHaveLength(1);
      expect(pathLines(patched, BEGIN)).toHaveLength(0);
      expect(patchHeadersFile(patched, config)).toBe(patched);
    });

    it('converts the exact output of the earlier version', () => {
      const old = `${userBlock.join('\n')}\n\n${BEGIN}\n/*\n  ${SIGNAL}\n${END}\n`;
      expect(patchHeadersFile(old, config)).toBe(merged);
    });

    it('is stable over repeated runs and replaces a changed value in place', () => {
      const once = patchHeadersFile([...userBlock, '', '/b', '  X-B: 1', ''].join('\n'), config);
      const twice = patchHeadersFile(once, config);
      expect(once).toBe(`${merged}\n/b\n  X-B: 1\n`);
      expect(twice).toBe(once);
      expect(patchHeadersFile(twice, config)).toBe(once);

      const changed = patchHeadersFile(once, { aiTrain: 'yes', search: 'no' });
      expect(changed).toBe(once.replace(SIGNAL, 'Content-Signal: ai-train=yes, search=no, ai-input=yes'));
      expect(changed.match(/Content-Signal:/g)).toHaveLength(1);
    });

    it('stays stable next to the Markdown canonical block', () => {
      const options = {
        markdownCanonicalEntries: [{ markdownPath: '/a.md', canonicalUrl: 'https://example.com/a' }],
      };
      const once = patchHeadersFile(userBlock.join('\n'), config, options);
      expect(once).toBe(
        `${merged}\n# BEGIN agentmarkup Markdown canonicals\n/a.md\n  Link: <https://example.com/a>; rel="canonical"\n\n# END agentmarkup Markdown canonicals\n`
      );
      expect(patchHeadersFile(once, config, options)).toBe(once);
    });

    it('does not take a rule of the managed Markdown block for a block of the site', () => {
      const mirrorConfig = { ...config, path: '/a.md' };
      const options = {
        markdownCanonicalEntries: [{ markdownPath: '/a.md', canonicalUrl: 'https://example.com/a' }],
      };
      const once = patchHeadersFile(userBlock.join('\n'), mirrorConfig, options);
      expect(once.match(/Content-Signal:/g)).toHaveLength(1);
      expect(hasMatchingContentSignalHeaders(once, mirrorConfig)).toBe(true);
      const twice = patchHeadersFile(once, mirrorConfig, options);
      expect(twice).toBe(once);
      expect(patchHeadersFile(twice, mirrorConfig, options)).toBe(once);
      // The order the Vite adapter uses: Content-Signal first, canonicals after.
      const split = patchMarkdownCanonicalHeaders(
        patchHeadersFile(once, mirrorConfig),
        options.markdownCanonicalEntries
      );
      expect(split.match(/Content-Signal:/g)).toHaveLength(1);
    });

    it('moves the managed lines out again when the configured path no longer has a block of the site', () => {
      const moved = patchHeadersFile(merged, { ...config, path: '/docs/*' });
      expect(moved).toBe(
        `${userBlock.join('\n')}\n\n${BEGIN}\n/docs/*\n  ${SIGNAL}\n${END}\n`
      );
    });

    it("leaves the site's own equal Content-Signal line alone", () => {
      const existing = [...userBlock, '  content-signal: search=yes, ai-input=yes, ai-train=no', ''].join('\n');
      expect(patchHeadersFile(existing, config)).toBe(existing);
    });

    it("adds no second Content-Signal line or block next to the site's own different one", () => {
      const existing = [...userBlock, '  Content-Signal: ai-train=yes, search=yes, ai-input=yes', '', '/b', '  X-B: 1', ''].join('\n');
      const patched = patchHeadersFile(existing, config);
      expect(patched).toBe(existing);
      expect(patched.match(/Content-Signal:/g)).toHaveLength(1);
      expect(pathLines(patched, '/*')).toHaveLength(1);
      expect(hasMatchingContentSignalHeaders(patched, config)).toBe(false);
    });

    it("removes an earlier standalone block that would hide the site's own Content-Signal block", () => {
      const own = [...userBlock, '  Content-Signal: ai-train=yes, search=yes, ai-input=yes', ''].join('\n');
      const old = `${own}\n${BEGIN}\n/*\n  ${SIGNAL}\n${END}\n`;
      expect(patchHeadersFile(old, config)).toBe(own);
    });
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
