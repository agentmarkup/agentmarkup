import { afterEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkStaticOutputWithoutConfig, listStaticPages, processStaticOutput } from '../src/node.js';
import { isHtmlDocument } from '../src/html.js';
import { validateLlmsTxtLocalLinks } from '../src/validation/llms-txt.js';
import { validateRobotsTxtSyntax } from '../src/validation/robots.js';

const roots: string[] = [];

async function site(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'agentmarkup-core-'));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content, 'utf8');
  }
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('pages without a mirror', () => {
  const small = '<head></head><body><main><p>Home text.</p></main></body>';
  const long = `<head></head><body><main><p>Long text.</p></main><!--${'x'.repeat(16 * 1024 * 1024)}--></body>`;
  const config = {
    site: 'https://example.com',
    name: 'Example',
    markdownPages: { enabled: true },
    llmsFullTxt: { enabled: true },
    llmsTxt: { sections: [{ title: 'Pages', entries: [{ title: 'Long', url: '/long' }] }] },
  };
  const message = expect.stringContaining('longer than 16 Mi characters: no mirror, alternate link');

  it('a page over the length limit gets no alternate link, rule or content, and one warning per run', async () => {
    const root = await site({ 'index.html': small, 'long.html': long });
    const result = await processStaticOutput(config, { outDir: root, mode: 'generate' });

    expect(await readFile(join(root, 'long.html'), 'utf8')).not.toContain('text/markdown');
    expect(await readFile(join(root, 'index.html'), 'utf8')).toContain('text/markdown');
    expect(existsSync(join(root, 'long.md'))).toBe(false);
    expect(await readFile(join(root, '_headers'), 'utf8')).not.toContain('long');
    expect(await readFile(join(root, 'llms-full.txt'), 'utf8')).not.toContain('### Long');
    const about = (results: typeof result.validationResults) =>
      results.filter(({ path, message }) => path === '/long' && /mirror, |alternate link/.test(message));
    expect(about(result.validationResults)).toEqual([{ severity: 'warning', message, path: '/long' }]);

    const checked = await processStaticOutput(config, { outDir: root, mode: 'check' });
    expect(about(checked.validationResults)).toEqual([{ severity: 'warning', message, path: '/long' }]);
    expect(checked.validationResults.filter(({ message }) => message.includes('is missing from'))).toEqual([]);
  });

  it('CORE-HEADERS-PATH: a page without a mirror is not warned about the _headers rule of one', async () => {
    const root = await site({
      'index.html': small,
      'long*.html': long,
      'short:x.html': small,
      'kept*.html': long,
      'kept*.md': '# Kept\n\nHand-written mirror with enough text to count as content.\n',
    });
    const kinds: Array<[string, RegExp]> = [
      ['no rule', /gets no canonical Link rule/],
      ['no mirror', /longer than 16 Mi characters/],
      ['missing', /markdown mirror \S+ is missing/],
    ];
    const mirrorFindings = (results: Array<{ message: string; path?: string }>) =>
      results
        .flatMap(({ message: text, path }) =>
          kinds.filter(([, pattern]) => pattern.test(text)).map(([kind]) => `${kind}: ${path ?? text.split(' ')[3]}`)
        )
        .sort();
    const generated = ['no mirror: /long*', 'no rule: /kept*.html', 'no rule: /short:x.html'];

    // Before anything is written, the short page has no mirror yet and so no rule to leave out.
    const before = await processStaticOutput(config, { outDir: root, mode: 'check' });
    expect(mirrorFindings(before.validationResults)).toEqual([
      'missing: /index.md', 'missing: /short:x.md', 'no mirror: /long*', 'no rule: /kept*.html',
    ]);

    const result = await processStaticOutput(config, { outDir: root, mode: 'generate' });
    expect(mirrorFindings(result.validationResults)).toEqual(generated);
    expect((await readdir(root)).filter((file) => file.endsWith('.md')).sort()).toEqual(['index.md', 'kept*.md', 'short:x.md']);

    const checked = await processStaticOutput(config, { outDir: root, mode: 'check' });
    expect(mirrorFindings(checked.validationResults)).toEqual(generated);
  });

  it('a page over the length limit keeps a mirror written by hand', async () => {
    const root = await site({ 'long.html': long, 'long.md': '# Long\n\nHand-written mirror.\n' });
    const result = await processStaticOutput(config, { outDir: root, mode: 'generate' });
    expect(result.markdownPagesStatus).toBe('preserved');
    expect(await readFile(join(root, 'long.html'), 'utf8')).toContain('href="/long.md"');
    expect(await readFile(join(root, 'llms-full.txt'), 'utf8')).toContain('Hand-written mirror.');
  });
});

describe('validateLlmsTxtLocalLinks', () => {
  it('asks only about relative links outside code, resolved from the root', () => {
    const asked: string[] = [];
    const results = validateLlmsTxtLocalLinks(
      [
        '[a](a.html) [b](./b.md?x#y) [c](/c/) [d](../d%20e.md) [e](<f g.md>) [h](h.md "Title")',
        '[x](https://example.com/x) [x](//cdn.example/x) [x](mailto:a@b.c) [x](#top) [x]()',
        '```', '[x](in-code.md)', '```',
        '[a](a.html)',
      ].join('\n'),
      (path) => {
        asked.push(path);
        return path !== 'a.html';
      }
    );
    expect(asked).toEqual(['a.html', 'b.md', 'c/', 'd e.md', 'f g.md', 'h.md', 'a.html']);
    expect(results).toEqual([
      { severity: 'warning', message: 'llms.txt links to a.html but no matching file exists in the directory' },
    ]);
  });

  it.each(['<guide(1).md>', 'guide(1).md'])('reads parentheses in the destination %s', (target) => {
    const content = `[Guide](${target})`;
    expect(validateLlmsTxtLocalLinks(content, (path) => path === 'guide(1).md')).toEqual([]);
    expect(validateLlmsTxtLocalLinks(content, () => false)).toEqual([
      { severity: 'warning', message: 'llms.txt links to guide(1).md but no matching file exists in the directory' },
    ]);
  });

  it('resolves a link with a title, including one with an unbalanced parenthesis', () => {
    const asked: string[] = [];
    validateLlmsTxtLocalLinks('[A](a.md "Title") [B](b.md "(open")', (path) => {
      asked.push(path);
      return true;
    });
    expect(asked).toEqual(['a.md', 'b.md']);
  });

  it('checks the second link when a title has an unmatched parenthesis inside parentheses', () => {
    const asked: string[] = [];
    validateLlmsTxtLocalLinks('([A](a.md "(open") and [B](missing.md))', (path) => {
      asked.push(path);
      return true;
    });
    expect(asked).toEqual(['a.md', 'missing.md']);
  });
});

describe('validateRobotsTxtSyntax', () => {
  it('accepts comments, CRLF, a BOM, empty rules and extension fields', () => {
    expect(
      validateRobotsTxtSyntax(
        '\uFEFF# hi\r\nSitemap: https://example.com/s.xml\r\nUser-agent: * # all\r\nDisallow:\r\nContent-Signal: search=yes\r\n'
      )
    ).toEqual([]);
    expect(validateRobotsTxtSyntax('')).toEqual([]);
  });

  it('reports orphan rules, empty agents and lines that are not records', () => {
    const results = validateRobotsTxtSyntax('Allow: /\nUser-agent:\nDisallow /x\n');
    expect(results.map(({ severity, message }) => [severity, message.slice(0, 17)])).toEqual([
      ['error', 'robots.txt line 1'],
      ['error', 'robots.txt line 2'],
      ['warning', 'robots.txt line 3'],
    ]);
  });
});

describe('checkStaticOutputWithoutConfig', () => {
  it('never looks outside the directory or fails on hostile links', async () => {
    const root = await site({
      'secret.md': 'x',
      'out/index.html': '<body>Enough text on this page to count as useful content for a reader.</body>',
      'out/llms.txt': '# X\n\n## L\n- [a](..%2Fsecret.md)\n- [b](a%00b)\n- [c](%zz)\n',
    });
    const result = await checkStaticOutputWithoutConfig(join(root, 'out'));
    expect(result.warningCount).toBe(3);
    expect(result.errorCount).toBe(0);
  });

  it('reads a mirror that two page files share once', async () => {
    const text = '<body>Enough text on this page to count as useful content for a reader.</body>';
    const root = await site({ 'docs.html': text, 'docs/index.html': text, 'docs.md': '# Docs\n' });
    const result = await checkStaticOutputWithoutConfig(root);
    expect(result.markdownPages).toBe(1);
    expect(result.validationResults.filter(({ message }) => message.startsWith('Markdown mirror'))).toEqual([
      {
        severity: 'warning',
        message: 'Markdown mirror has very little useful body content beyond title and metadata',
        path: '/docs',
      },
    ]);

    // A mirror of its own for each file is still two.
    await writeFile(join(root, 'docs/index.md'), '# Docs\n', 'utf8');
    expect((await checkStaticOutputWithoutConfig(root)).markdownPages).toBe(2);
  });
});

describe('listStaticPages', () => {
  it('sorts pages, reads their metadata and skips framework fallbacks', async () => {
    const root = await site({
      'z.html': '<html><head><title> </title></head><body><h1>From &amp; heading</h1></body></html>',
      'index.html':
        '<head><title>Home</title><meta name="description" content=" A\n site "><meta property="og:site_name" content="Name"></head>',
      'bare.html': '<p>nothing</p>',
      '404.html': '<script src="/_next/static/a.js"></script>',
    });
    const blank = { title: null, description: null, siteName: null };
    expect(await listStaticPages(root)).toEqual([
      { ...blank, file: 'bare.html', pagePath: '/bare' },
      { file: 'index.html', pagePath: '/', title: 'Home', description: 'A site', siteName: 'Name' },
      { ...blank, file: 'z.html', pagePath: '/z', title: 'From & heading' },
    ]);
  });
});

describe('processStaticOutput', () => {
  it('SEC-05: a hostile canonical in a built page gives one clean Link line', async () => {
    const root = await site({
      'index.html':
        '<head><link rel="canonical" href="https://example.com/a&gt;; rel=&quot;preload&quot;, &lt;https://evil.example/x"></head><main><p>Page text.</p></main>',
      'u/a b.html': '<head><link rel="canonical" href="javascript:alert(1)"></head><main><p>Page text.</p></main>',
    });
    await processStaticOutput(
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      { outDir: root, mode: 'generate' }
    );
    const headers = await readFile(join(root, '_headers'), 'utf8');
    expect(headers.split('\n').filter((line) => line.includes('Link:'))).toEqual([
      '  Link: <https://example.com/a%3E;%20rel=%22preload%22,%20%3Chttps://evil.example/x>; rel="canonical"',
      '  Link: <https://example.com/u/a%20b>; rel="canonical"',
    ]);
    expect(await readFile(join(root, 'u/a b.md'), 'utf8')).toBe('Source: https://example.com/u/a%20b\n\nPage text.\n');
  });

  const mirrors = { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } };
  const page = (text: string, head = '') => `<head>${head}</head><main><p>${text}</p></main>`;
  const rulePaths = (headers: string) => headers.split('\n').filter((line) => /^[^#\s]/.test(line));
  const noRule = (path: string) =>
    `Markdown mirror ${path} gets no canonical Link rule in _headers: "*" and ":" in its path would act as a wildcard or placeholder there`;
  const noMirror =
    'Page file name contains "?", "#", a backslash, a control character, a "." or ".." segment or a double ".html", or is only ".html", and cannot be addressed as written: no Markdown mirror, llms-full.txt content or _headers rule was generated for it';

  it('CORE-HEADERS-PATH: a file name never becomes a wildcard rule', async () => {
    const root = await site({
      'index.html': page('Home text.'),
      'profiles/alice.html': page('Alice text.'),
      'profiles/*.html': page('Mallory text.', '<link rel="canonical" href="https://example.com/profiles/mallory">'),
      'profiles/:slug.html': page('Slug text.'),
      'profiles/a:b.html': page('Colon text.'),
      '*/index.html': page('Star text.'),
    });
    const result = await processStaticOutput(
      { ...mirrors, validation: { disabled: true } },
      { outDir: root, mode: 'generate' }
    );

    const headers = await readFile(join(root, '_headers'), 'utf8');
    expect(rulePaths(headers)).toEqual(['/index.md', '/profiles/alice.md']);
    expect(headers).not.toContain('mallory');
    expect(result.markdownCanonicalHeadersCount).toBe(2);
    const refused = ['*.md', 'profiles/*.md', 'profiles/:slug.md', 'profiles/a:b.md'];
    expect(result.validationResults.map(({ severity, message }) => [severity, message]).sort()).toEqual(
      refused.map((file) => ['warning', noRule(`/${file}`)])
    );
    for (const file of refused) expect(existsSync(join(root, file)), file).toBe(true);

    const checked = await processStaticOutput(mirrors, { outDir: root, mode: 'check' });
    const messages = checked.validationResults.map(({ message }) => message);
    for (const file of refused) expect(messages).toContain(noRule(`/${file}`));
  });

  it('CORE-HEADERS-PATH: a base path with a colon gives warnings instead of rules or an error', async () => {
    const root = await site({ 'index.html': page('Home text.') });
    const result = await processStaticOutput(
      { ...mirrors, site: 'https://example.com/v:one' },
      { outDir: root, mode: 'generate' }
    );
    expect(existsSync(join(root, '_headers'))).toBe(false);
    expect(result.markdownCanonicalHeadersStatus).toBe('none');
    expect(result.validationResults.map(({ message }) => message)).toContain(noRule('/v:one/index.md'));
    expect(existsSync(join(root, 'index.md'))).toBe(true);
  });

  it('CORE-HEADERS-PATH: a file named like another page with ? or # cannot take over its entry', async () => {
    const root = await site({
      'alice.html': page('Alice text.'),
      'alice?x.html': page('Mallory question.'),
      'bob.html': page('Bob text.'),
      'bob#x.html': page('Mallory hash.'),
      'bob#x.md': '# Mallory\n\nHand-written mirror.\n',
    });
    const result = await processStaticOutput(
      {
        ...mirrors,
        llmsFullTxt: { enabled: true },
        llmsTxt: { sections: [{ title: 'People', entries: [
          { title: 'Alice', url: '/alice' },
          { title: 'Bob', url: '/bob' },
        ] }] },
      },
      { outDir: root, mode: 'generate' }
    );

    const full = await readFile(join(root, 'llms-full.txt'), 'utf8');
    expect(full).toContain('Alice text.');
    expect(full).toContain('Bob text.');
    expect(full).not.toMatch(/Mallory|Hand-written/);
    expect(existsSync(join(root, 'alice?x.md'))).toBe(false);
    expect(await readFile(join(root, 'alice?x.html'), 'utf8')).not.toContain('text/markdown');
    expect(rulePaths(await readFile(join(root, '_headers'), 'utf8'))).toEqual(['/alice.md', '/bob.md']);
    const skipped = result.validationResults.filter(({ message }) => message === noMirror);
    expect(skipped.sort((a, b) => a.path!.localeCompare(b.path!))).toEqual([
      { severity: 'warning', message: noMirror, path: '/alice?x.html' },
      { severity: 'warning', message: noMirror, path: '/bob#x.html' },
    ]);
  });

  it('CORE-HEADERS-PATH: a file name with a line break or ESC is skipped, not fatal', async () => {
    const root = await site({
      'a.html': page('Plain text.'),
      'a\n  X-Evil: 1\nb.html': page('Break text.'),
      'e\u001b[2J.html': page('Escape text.'),
      'n\u0085.html': page('C1 text.'),
      's\u2028.html': page('Separator text.'),
      'd#r/index.html': page('Directory text.'),
    });
    const result = await processStaticOutput(mirrors, { outDir: root, mode: 'generate' });
    const headers = await readFile(join(root, '_headers'), 'utf8');
    expect(rulePaths(headers)).toEqual(['/a.md']);
    expect(headers).not.toContain('X-Evil');
    expect(result.validationResults.filter(({ message }) => message === noMirror)).toHaveLength(5);
    expect(result.markdownPages).toBe(1);
  });

  /** Builds a site with one real page /docs/secret and hostile files, and checks that only real pages count. */
  async function expectNoTakeover(hostile: string[]): Promise<void> {
    const top = await site({
      'out/index.html': page('Home text.'),
      'out/docs/secret.html': page('Secret text.'),
      ...Object.fromEntries(hostile.map((file) => [`out/${file}`, page('Mallory text.')])),
    });
    const root = join(top, 'out');
    const result = await processStaticOutput(
      {
        ...mirrors,
        llmsFullTxt: { enabled: true },
        llmsTxt: { sections: [{ title: 'Pages', entries: [
          { title: 'Home', url: '/' },
          { title: 'Secret', url: '/docs/secret' },
        ] }] },
      },
      { outDir: root, mode: 'generate' }
    );

    expect(await readdir(top)).toEqual(['out']);
    const written = (await readdir(root, { recursive: true })).filter((file) => file.endsWith('.md'));
    expect(written.sort()).toEqual(['docs/secret.md', 'index.md']);
    expect(await readFile(join(root, 'docs/secret.md'), 'utf8')).toContain('Secret text.');
    const full = await readFile(join(root, 'llms-full.txt'), 'utf8');
    expect(full).toContain('Home text.');
    expect(full).toContain('Secret text.');
    expect(full).not.toContain('Mallory');
    expect(rulePaths(await readFile(join(root, '_headers'), 'utf8'))).toEqual(['/docs/secret.md', '/index.md']);
    const skipped = result.validationResults.filter(({ message }) => message === noMirror);
    expect(skipped.map(({ path }) => path).sort()).toEqual(hostile.map((file) => `/${file}`).sort());
  }

  // A backslash separates folders on Windows, so no such file name exists there.
  it.skipIf(process.platform === 'win32').each([
    'aa/..\\docs\\secret.html',
    'aa/..\\..\\escaped.html',
    'docs\\secret.html',
  ])('CORE-HEADERS-PATH: a backslash in a file name is no path separator: %s', async (file) => {
    await expectNoTakeover([file]);
  });

  it.each([
    'profiles/%2e%2e.html',
    'profiles/%2e%2e/%2e%2e/docs/secret.html',
    'zz/%2E%2E/index.html',
    'zz/.%2e/docs/secret.html',
    'zz/...html',
    'docs/secret.html.html',
    'docs/secret/.html',
    '.html',
  ])('CORE-HEADERS-PATH: a file name that a URL resolves to another page is skipped: %s', async (file) => {
    await expectNoTakeover([file]);
  });

  const shared = (owner: string) =>
    `Page file has the same URL as /${owner}, which keeps it: no Markdown mirror, llms-full.txt content or _headers rule was generated for it`;

  it.each([
    ['a b.html', 'a%20b.html', '/a b'],
    ['caf\u00e9.html', 'caf%C3%A9.html', '/caf\u00e9'],
    ['my docs/index.html', 'my%20docs.html', '/my docs/'],
    ['100%.html', '100%25.html', '/100%25'],
    ['x%y.html', 'x%25y.html', '/x%25y'],
    ['docs.html', 'docs/index.html', '/docs'],
    ['docs.html', 'do%63s.html', '/docs'],
    ['caf\u00e9.html', 'caf%c3%a9.html', '/caf\u00e9'],
    ['a/b.html', 'a%2Fb.html', '/a/b'],
    ['404.html', '4%304.html', '/404'],
  ])('CORE-DUPURL: %s keeps its URL, mirror and entry beside %s', async (real, other, url) => {
    const root = await site({ [real]: page('Real text.'), [other]: page('Mallory text.') });
    const config = {
      ...mirrors,
      llmsFullTxt: { enabled: true },
      llmsTxt: { sections: [{ title: 'Pages', entries: [{ title: 'Real', url }] }] },
    };
    const mirror = real.replace(/(?:\/index)?\.html$/, '.md');
    const warning = { severity: 'warning', message: shared(real), path: `/${other}` };
    const result = await processStaticOutput(config, { outDir: root, mode: 'generate' });

    const written = (await readdir(root, { recursive: true })).filter((file) => file.endsWith('.md'));
    expect(written.map((file) => file.normalize('NFC'))).toEqual([mirror]);
    expect(await readFile(join(root, mirror), 'utf8')).toContain('Real text.');
    const full = await readFile(join(root, 'llms-full.txt'), 'utf8');
    expect(full).toContain('Real text.');
    expect(full).not.toContain('Mallory');
    expect(rulePaths(await readFile(join(root, '_headers'), 'utf8'))).toEqual([`/${mirror.replaceAll('%', '%25')}`]);
    expect(await readFile(join(root, other), 'utf8')).not.toContain('text/markdown');
    expect(result.validationResults.filter(({ path }) => path === `/${other}`)).toEqual([warning]);

    const checked = await processStaticOutput(config, { outDir: root, mode: 'check' });
    expect(checked.validationResults.filter(({ path }) => path === `/${other}`)).toEqual([warning]);
    expect(checked.validationResults.filter(({ message }) => message.includes('is missing'))).toEqual([]);
  });

  it.each([
    ['100%-off.html', '/100%25-off.md', 'https://example.com', ''],
    ['a%b/index.html', '/a%25b.md', 'https://example.com', ''],
    ['100%-off.html', '/my%20shop/100%25-off.md', 'https://example.com/my%20shop', '/my%20shop'],
  ])('a literal percent sign in a file name is escaped in the alternate link and the _headers rule: %s -> %s', async (file, url, siteUrl, base) => {
    const root = await site({ [file]: `<head></head>${page('Sale text.')}` });
    const config = { ...mirrors, site: siteUrl };
    const mismatch = expect.objectContaining({ message: expect.stringContaining('alternate link') });
    const read = async () => [
      await readFile(join(root, file), 'utf8'),
      await readFile(join(root, '_headers'), 'utf8'),
    ];

    const first = await processStaticOutput(config, { outDir: root, mode: 'generate' });
    const [html, headers] = await read();
    expect(html.match(/type="text\/markdown" href="[^"]*"/g)).toEqual([`type="text/markdown" href="${url}"`]);
    expect(rulePaths(headers)).toEqual([url]);
    expect(existsSync(join(root, decodeURIComponent(url.slice(base.length))))).toBe(true);
    expect(first.validationResults).not.toContainEqual(mismatch);

    await processStaticOutput(config, { outDir: root, mode: 'generate' });
    expect(await read()).toEqual([html, headers]);
    const checked = await processStaticOutput(config, { outDir: root, mode: 'check' });
    expect(checked.validationResults).not.toContainEqual(mismatch);
  });

  it('reports a missing alternate link under the page path of the file, not its URL spelling', async () => {
    const root = await site({ '100%-off.html': page('Sale text.'), '100%-off.md': '# Sale\n' });
    const checked = await processStaticOutput(mirrors, { outDir: root, mode: 'check' });
    expect(checked.validationResults).toContainEqual({
      severity: 'warning',
      message: 'Page is missing a markdown alternate link in the head',
      path: '/100%-off',
    });
  });

  it('CORE-DUPURL: a framework fallback page takes no URL, an excluded page keeps its own', async () => {
    const root = await site({
      '404.html': `<head><script src="/_next/static/x.js"></script></head>${page('Fallback text.')}`,
      '404/index.html': page('Not found text.'),
      'in side.html': page('Private text.'),
      'in%20side.html': page('Mallory text.'),
    });
    const result = await processStaticOutput(
      { ...mirrors, markdownPages: { enabled: true, exclude: ['/in side'] } },
      { outDir: root, mode: 'generate' }
    );
    expect(await readFile(join(root, '404.md'), 'utf8')).toContain('Not found text.');
    expect((await readdir(root)).filter((file) => file.endsWith('.md'))).toEqual(['404.md']);
    expect(result.validationResults.map(({ message }) => message)).toContain(shared('in side.html'));
  });

  it('CORE-HEADERS-PATH: check mode reports the skipped page once and no missing mirror for it', async () => {
    const root = await site({
      'alice.html': page('Alice text.'),
      'alice?x.html': page('Mallory text.'),
      'alice?x.md': '# Mallory\n\nHand-written mirror.\n',
      'bob#x.html': page('Mallory text.'),
    });
    await processStaticOutput(mirrors, { outDir: root, mode: 'generate' });
    const result = await processStaticOutput(mirrors, { outDir: root, mode: 'check' });
    const about = (path: string) => result.validationResults.filter((finding) => finding.path === path);
    expect(about('/alice?x.html')).toEqual([{ severity: 'warning', message: noMirror, path: '/alice?x.html' }]);
    expect(about('/bob#x.html')).toEqual([{ severity: 'warning', message: noMirror, path: '/bob#x.html' }]);
    expect(result.markdownPages).toBe(1);
    expect(result.validationResults.filter(({ message }) => /mirror.*missing|missing.*mirror|bob#x\.md/i.test(message))).toEqual([]);

    const withoutConfig = await checkStaticOutputWithoutConfig(root);
    expect(withoutConfig.markdownPages).toBe(1);
  });

  it('CORE-HEADERS-PATH: names with spaces, percent signs and non-ASCII letters keep their rules', async () => {
    const root = await site({
      'a b.html': page('Space text.'),
      '100%.html': page('Percent text.'),
      'caf\u00e9.html': page('Accent text.'),
    });
    await processStaticOutput(mirrors, { outDir: root, mode: 'generate' });
    expect(rulePaths(await readFile(join(root, '_headers'), 'utf8')).sort()).toEqual([
      '/100%25.md', '/a b.md', '/caf\u00e9.md',
    ]);
  });
});

describe('a .html file that is not an HTML document', () => {
  // The whole content of the file a search engine asks for to verify a site.
  const name = 'google1234567890abcdef.html';
  const verification = `google-site-verification: ${name}`;
  const home =
    '<html><head><title>Home</title></head><body><main><h1>Home</h1><p>Home text that is long enough to count as useful content for a reader.</p></main></body></html>';
  const config = {
    site: 'https://example.com',
    name: 'Example',
    llmsTxt: { sections: [{ title: 'Pages', entries: [{ title: 'Home', url: '/' }] }] },
    llmsFullTxt: { enabled: true },
    markdownPages: { enabled: true },
    globalSchemas: [{ preset: 'webSite' as const, name: 'Example', url: 'https://example.com' }],
    validation: { warnOnMissingSchema: true },
  };
  const withFile = () => site({ 'index.html': home, [name]: verification, [`deep/${name}`]: `${verification}\n` });
  const withoutFile = () => site({ 'index.html': home });
  const files = async (root: string) => (await readdir(root, { recursive: true })).sort();
  /** A result without the one field that differs between two folders. */
  const report = (result: Awaited<ReturnType<typeof processStaticOutput>>) => ({ ...result, outDir: '' });

  it('tells text from markup', () => {
    expect(isHtmlDocument(verification)).toBe(false);
    expect(isHtmlDocument('')).toBe(false);
    expect(isHtmlDocument('1 < 2 and 3 > 2\n')).toBe(false);
    expect(isHtmlDocument('<!DOCTYPE html>')).toBe(true);
    expect(isHtmlDocument('<HTML lang="en">')).toBe(true);
    expect(isHtmlDocument('<main><p>Text.</p></main>')).toBe(true);
    expect(isHtmlDocument('text</body>')).toBe(true);
  });

  it.each(['generate', 'dry-run'] as const)('%s leaves a site verification file as it is and counts no page', async (mode) => {
    const root = await withFile();
    const result = await processStaticOutput(config, { outDir: root, mode });
    expect(await readFile(join(root, name), 'utf8')).toBe(verification);
    expect(await readFile(join(root, 'deep', name), 'utf8')).toBe(`${verification}\n`);
    expect(await files(root)).toEqual(
      mode === 'generate'
        ? ['_headers', 'deep', `deep/${name}`, name, 'index.html', 'index.md', 'llms-full.txt', 'llms.txt']
        : ['deep', `deep/${name}`, name, 'index.html']
    );
    expect(result.htmlFilesProcessed).toBe(1);

    const plain = await withoutFile();
    expect(report(result)).toEqual(report(await processStaticOutput(config, { outDir: plain, mode })));
    if (mode === 'generate') {
      for (const file of ['_headers', 'llms-full.txt', 'llms.txt', 'index.md']) {
        expect(await readFile(join(root, file), 'utf8'), file).toBe(await readFile(join(plain, file), 'utf8'));
      }
    }
  });

  it('check reports nothing about it, with a config and without one', async () => {
    const root = await withFile();
    const plain = await withoutFile();
    for (const dir of [root, plain]) await processStaticOutput(config, { outDir: dir, mode: 'generate' });

    const checked = await processStaticOutput(config, { outDir: root, mode: 'check' });
    expect(checked.htmlFilesProcessed).toBe(1);
    expect(report(checked)).toEqual(report(await processStaticOutput(config, { outDir: plain, mode: 'check' })));

    const withoutConfig = await checkStaticOutputWithoutConfig(root);
    expect(withoutConfig.htmlFilesProcessed).toBe(1);
    expect(report(withoutConfig)).toEqual(report(await checkStaticOutputWithoutConfig(plain)));
    expect(await readFile(join(root, name), 'utf8')).toBe(verification);
  });

  it('is not listed as a page', async () => {
    const root = await withFile();
    expect((await listStaticPages(root)).map(({ file }) => file)).toEqual(['index.html']);
  });
});
