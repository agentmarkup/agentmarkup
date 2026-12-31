import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { build } from 'vite';
import type { Plugin } from 'vite';
import type { AgentMarkupConfig } from '@agentmarkup/core';
import { agentmarkup } from '../src/plugin.js';

const createdRoots: string[] = [];
const tempFixturesDir = join(process.cwd(), 'test', '.tmp');

async function writeFixtureFile(
  root: string,
  relativePath: string,
  content: string
): Promise<void> {
  const filePath = join(root, relativePath);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, 'utf8');
}

async function createFixture(files: Record<string, string>): Promise<string> {
  await mkdir(tempFixturesDir, { recursive: true });
  const root = await mkdtemp(join(tempFixturesDir, 'agentmarkup-vite-'));
  createdRoots.push(root);

  for (const [relativePath, content] of Object.entries(files)) {
    await writeFixtureFile(root, relativePath, content);
  }

  return root;
}

async function buildFixture(
  root: string,
  config: AgentMarkupConfig,
  inputs: string[],
  extraPlugins: Plugin[] = []
): Promise<void> {
  const inputMap = Object.fromEntries(
    inputs.map((input) => [
      input === 'index.html' ? 'index' : input.replace(/\.html$/, ''),
      join(root, input),
    ])
  );

  await build({
    root,
    logLevel: 'silent',
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        input: inputMap,
      },
    },
    plugins: [agentmarkup(config), ...extraPlugins],
  });
}

async function readDistFile(root: string, relativePath: string): Promise<string> {
  return readFile(join(root, 'dist', relativePath), 'utf8');
}

function countJsonLdScripts(html: string): number {
  return (html.match(/<script type="application\/ld\+json">/g) ?? []).length;
}

afterEach(async () => {
  vi.restoreAllMocks();

  while (createdRoots.length > 0) {
    const root = createdRoots.pop();
    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  }
});

describe('agentmarkup integration', () => {
  it('CORE-HEADERS-PATH: a page named *.html or alice?x.html adds no wildcard rule and no foreign content', async () => {
    const page = (text: string) => `<html><head><title>T</title></head><body><main><p>${text}</p></main></body></html>`;
    const root = await createFixture({
      'index.html': page('Home text.'),
      'alice?x.html': page('Mallory question.'),
      'public/bob#x.md': '# Mallory\n\nHand-written mirror.\n',
      // No such file name exists on Windows.
      ...(process.platform === 'win32' ? {} : {
        'public/zz/..\\alice.html': page('Mallory page.'),
        'public/zz/..\\alice.md': '# Mallory\n\nHand-written mirror.\n',
      }),
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
        markdownPages: { enabled: true },
        llmsFullTxt: { enabled: true },
        llmsTxt: { sections: [{ title: 'People', entries: [
          { title: 'Alice', url: '/alice' },
          { title: 'Bob', url: '/bob' },
        ] }] },
      },
      ['index.html', 'alice?x.html'],
      [{
        name: 'user-pages',
        generateBundle() {
          for (const [fileName, text] of Object.entries({
            'alice.html': 'Alice text.',
            'bob.html': 'Bob text.',
            'bob#x.html': 'Mallory hash.',
            '*.html': 'Star text.',
            'zz/%2e%2e/bob.html': 'Mallory dots.',
          })) {
            this.emitFile({ type: 'asset', fileName, source: page(text) });
          }
        },
      }]
    );

    const headers = await readDistFile(root, '_headers');
    expect(headers.split('\n').filter((line) => /^[^#\s]/.test(line))).toEqual([
      '/alice.md', '/bob.md', '/index.md',
    ]);
    const full = await readDistFile(root, 'llms-full.txt');
    expect(full).toContain('Alice text.');
    expect(full).toContain('Bob text.');
    expect(full).not.toMatch(/Mallory|Hand-written/);
    expect(await readDistFile(root, '*.md')).toContain('Star text.');
    await expect(readDistFile(root, 'alice?x.md')).rejects.toThrow(/ENOENT/);
    expect(await readDistFile(root, 'alice?x.html')).not.toContain('text/markdown');
    expect(await readDistFile(root, 'index.html')).toContain('text/markdown');
    const report = consoleSpy.mock.calls.flat().join('\n');
    expect(report).toContain('Markdown mirror /*.md gets no canonical Link rule');
    expect(report.match(/no Markdown mirror, llms-full\.txt content or _headers rule/g)).toHaveLength(3);
  });

  // A backslash separates folders on Windows, so no such file name exists there.
  it.skipIf(process.platform === 'win32')('CORE-HEADERS-PATH: a static file named docs\\secret does not take over the page docs/secret', async () => {
    const page = (text: string) => `<html><head><title>T</title></head><body><main><p>${text}</p></main></body></html>`;
    const root = await createFixture({
      'docs/secret.html': page('Secret text.'),
      'public/docs\\secret.html': page('Mallory page.'),
      'public/docs\\secret.md': '# Mallory\n\nHand-written mirror.\n',
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
        markdownPages: { enabled: true },
        llmsFullTxt: { enabled: true },
        llmsTxt: { sections: [{ title: 'Pages', entries: [{ title: 'Secret', url: '/docs/secret' }] }] },
      },
      ['docs/secret.html']
    );
    expect(await readDistFile(root, 'docs/secret.md')).toContain('Secret text.');
    const full = await readDistFile(root, 'llms-full.txt');
    expect(full).toContain('Secret text.');
    expect(full).not.toMatch(/Mallory|Hand-written/);
  });

  it('CORE-DUPURL: a file that resolves to the URL of another page gets no mirror, link, rule or entry', async () => {
    const page = (text: string) => `<html><head><title>T</title></head><body><main><p>${text}</p></main></body></html>`;
    const root = await createFixture({
      'a b.html': page('Space text.'),
      'a%20b.html': page('Mallory space.'),
      'public/caf%C3%A9.md': '# Mallory\n\nHand-written mirror.\n',
      'public/docs/secret/.md': '# Mallory\n\nHand-written mirror.\n',
      'public/docs/secret/.html': page('Mallory suffix.'),
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
        markdownPages: { enabled: true },
        llmsFullTxt: { enabled: true },
        llmsTxt: { sections: [{ title: 'Pages', entries: [
          { title: 'Space', url: '/a b' },
          { title: 'Accent', url: '/caf\u00e9' },
          { title: 'Secret', url: '/docs/secret' },
        ] }] },
      },
      ['a b.html', 'a%20b.html'],
      [{
        name: 'user-pages',
        generateBundle() {
          for (const [fileName, text] of Object.entries({
            'caf\u00e9.html': 'Accent text.',
            'docs/secret.html': 'Secret text.',
            'team.html': 'Team text.',
            'team/.html': 'Mallory team.',
          })) {
            this.emitFile({ type: 'asset', fileName, source: page(text) });
          }
        },
      }]
    );

    const headers = await readDistFile(root, '_headers');
    expect(headers.split('\n').filter((line) => /^[^#\s]/.test(line)).sort()).toEqual([
      '/a b.md', '/caf\u00e9.md', '/docs/secret.md', '/team.md',
    ]);
    const full = await readDistFile(root, 'llms-full.txt');
    for (const text of ['Space text.', 'Accent text.', 'Secret text.']) expect(full).toContain(text);
    expect(full).not.toMatch(/Mallory|Hand-written/);
    await expect(readDistFile(root, 'a%20b.md')).rejects.toThrow(/ENOENT/);
    await expect(readDistFile(root, 'team/.md')).rejects.toThrow(/ENOENT/);
    expect(await readDistFile(root, 'a b.html')).toContain('text/markdown');
    expect(await readDistFile(root, 'a%20b.html')).not.toContain('text/markdown');
    const report = consoleSpy.mock.calls.flat().join('\n');
    expect(report).toContain('has the same URL as /a b.html');
    expect(report).toContain('has the same URL as /caf\u00e9.md');
    expect(report).toContain('or is only ".html"');
    // The pages emitted above have no link of their own; the file that was refused is not reported again.
    expect(report).not.toMatch(/a%20b.*missing a markdown alternate link/);
  });

  it('CORE-DUPURL: a page without a head or body loses the link it was given when another page keeps its URL', async () => {
    const root = await createFixture({
      'docs.html': '<main><p>Docs text.</p></main>',
      'docs/index.html': '<main><p>Index text.</p></main>',
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      ['docs.html', 'docs/index.html']
    );
    expect(await readDistFile(root, 'docs.html')).toContain('href="/docs.md"');
    expect(await readDistFile(root, 'docs/index.html')).toBe('<main><p>Index text.</p></main>');
    expect(await readDistFile(root, 'docs.md')).toContain('Docs text.');
    expect(consoleSpy.mock.calls.flat().join('\n')).toContain('has the same URL as /docs.html');
  });

  it.each([
    ['100%-off.html', '100%-off.md', '/100%25-off.md', 'https://example.com'],
    ['a%b/index.html', 'a%b.md', '/a%25b.md', 'https://example.com'],
    ['100%-off.html', '100%-off.md', '/my%20shop/100%25-off.md', 'https://example.com/my%20shop'],
  ])('a literal percent sign in a file name is escaped in the alternate link and the _headers rule: %s, %s -> %s', async (file, mirror, url, site) => {
    const root = await createFixture({
      [file]: '<html><head><title>T</title></head><body><main><p>Sale text.</p></main></body></html>',
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(root, { site, name: 'Example', markdownPages: { enabled: true } }, [file]);

    const html = await readDistFile(root, file);
    expect(html.match(/type="text\/markdown" href="[^"]*"/g)).toEqual([`type="text/markdown" href="${url}"`]);
    const headers = await readDistFile(root, '_headers');
    expect(headers.split('\n').filter((line) => /^[^#\s]/.test(line))).toEqual([url]);
    expect(await readDistFile(root, mirror)).toContain('Sale text.');
    expect(consoleSpy.mock.calls.flat().join('\n')).not.toContain('alternate link');
  });

  it('a page with a literal percent sign in its name loses its link when another page keeps its URL', async () => {
    const root = await createFixture({
      '100%-off.html': '<main><p>Sale text.</p></main>',
      '100%-off/index.html': '<main><p>Index text.</p></main>',
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      ['100%-off.html', '100%-off/index.html']
    );
    expect(await readDistFile(root, '100%-off.html')).toContain('href="/100%25-off.md"');
    expect(await readDistFile(root, '100%-off/index.html')).toBe('<main><p>Index text.</p></main>');
    expect(consoleSpy.mock.calls.flat().join('\n')).toContain('has the same URL as /100%-off.html');
  });

  it('reports a missing alternate link under the page path of the file, not its URL spelling', async () => {
    const root = await createFixture({ 'index.html': '<main><p>Home text.</p></main>' });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      ['index.html'],
      [{
        name: 'user-pages',
        generateBundle() {
          this.emitFile({ type: 'asset', fileName: '100%-off.html', source: '<main><p>Sale text.</p></main>' });
        },
      }]
    );
    const report = consoleSpy.mock.calls.flat().join('\n');
    expect(report).toMatch(/\/100%-off\b.*missing a markdown alternate link|missing a markdown alternate link.*\/100%-off\b/);
    expect(report).not.toContain('%25');
  });

  it('CORE-HEADERS-PATH: a page file name with a line break does not stop the build', async () => {
    const root = await createFixture({ 'index.html': '<main><p>Home text.</p></main>' });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      ['index.html'],
      [{
        name: 'user-pages',
        generateBundle() {
          this.emitFile({ type: 'asset', fileName: 'a\nb.html', source: '<main><p>Break text.</p></main>' });
        },
      }]
    );
    expect(await readDistFile(root, '_headers')).toContain('\n/index.md\n');
    expect(consoleSpy.mock.calls.flat().join('\n')).toContain('cannot be addressed as written');
  });

  // Two 16 MB pages: about 2 s alone, several times that on a busy machine.
  it('a page over the mirror length limit gets no alternate link, rule or content', { timeout: 60_000 }, async () => {
    const page = (text: string, tail = '') => `<html><head><title>T</title></head><body><main><p>${text}</p></main>${tail}</body></html>`;
    const filler = `<!--${'x'.repeat(16 * 1024 * 1024)}-->`;
    const root = await createFixture({
      'index.html': page('Home text.'),
      'long.html': page('Long text.', filler),
      'kept.html': page('Kept text.', filler),
      'public/kept.md': '# Kept\n\nHand-written mirror.\n',
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      ['index.html', 'long.html', 'kept.html']
    );
    expect(await readDistFile(root, 'index.html')).toContain('text/markdown');
    expect(await readDistFile(root, 'long.html')).not.toContain('text/markdown');
    expect(await readDistFile(root, 'kept.html')).toContain('href="/kept.md"');
    const headers = await readDistFile(root, '_headers');
    expect(headers).toContain('\n/kept.md\n');
    expect(headers).not.toContain('long');
    const report = consoleSpy.mock.calls.flat().join('\n');
    expect(report.match(/longer than 16 Mi characters/g)).toHaveLength(1);
    expect(report).not.toContain('missing a markdown alternate link');
  });

  it('CORE-HEADERS-PATH: a page without a mirror is not warned about the _headers rule of one', async () => {
    const page = (text: string, tail = '') => `<html><head><title>T</title></head><body><main><p>${text}</p></main>${tail}</body></html>`;
    const root = await createFixture({ 'index.html': page('Home text.') });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      ['index.html'],
      [{
        name: 'user-pages',
        generateBundle() {
          this.emitFile({ type: 'asset', fileName: 'long*.html', source: page('Long text.', `<!--${'x'.repeat(16 * 1024 * 1024)}-->`) });
          this.emitFile({ type: 'asset', fileName: 'short*.html', source: page('Short text.') });
          this.emitFile({ type: 'asset', fileName: 'kept*.html', source: page('Kept text.') });
          this.emitFile({ type: 'asset', fileName: 'kept*.md', source: '# Kept\n\nHand-written mirror.\n' });
        },
      }]
    );
    await expect(readDistFile(root, 'long*.md')).rejects.toThrow(/ENOENT/);
    expect(await readDistFile(root, 'short*.md')).toContain('Short text.');
    expect(await readDistFile(root, 'kept*.md')).toContain('Hand-written mirror.');
    // Only the lines about this build's own files are counted: another build may still be printing.
    const report = consoleSpy.mock.calls
      .flat()
      .join('\n')
      .split('\n')
      .filter((line) => /\/(?:long|short|kept)\*/.test(line))
      .join('\n');
    expect(report.match(/longer than 16 Mi characters/g)).toHaveLength(1);
    expect(report.match(/gets no canonical Link rule/g)).toHaveLength(2);
    expect(report).toContain('Markdown mirror /short*.md gets no canonical Link rule');
    expect(report).toContain('Markdown mirror /kept*.md gets no canonical Link rule');
  });

  it('checks coverage and inlines content from the final mirrors after writeBundle', async () => {
    const root = await createFixture({
      'index.html': '<html><head><title>Home</title></head><body><main>Home</main></body></html>',
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      {
        site: 'https://example.com/docs/',
        name: 'Docs',
        markdownPages: { enabled: true },
        llmsFullTxt: { enabled: true },
        llmsTxt: { sections: [{ title: 'Pages', entries: [
          { title: 'Home', url: '/' },
          { title: 'Late', url: '/late/#first' },
          { title: 'Missing', url: '/missing/' },
        ] }] },
      },
      ['index.html'],
      [{
        name: 'final-mirrors',
        async writeBundle() {
          await writeFixtureFile(root, 'dist/late.md', '# Late\n\nFinal prerendered guide content.\n');
          await writeFixtureFile(root, 'dist/index.md', '# Home\n\nFinal homepage content.\n');
        },
      }]
    );

    const report = consoleSpy.mock.calls.flat().join('\n');
    expect(report).toContain('mirror https://example.com/docs/missing.md but no markdown file');
    expect(report).not.toContain('mirror https://example.com/docs/late.md');
    expect(report).toContain('2 inlined entries');
    const full = await readDistFile(root, 'llms-full.txt');
    expect(full).toContain('Final prerendered guide content.');
    expect(full).toContain('Final homepage content.');
    expect(await readDistFile(root, 'index.html')).toContain('href="/docs/index.md"');
    expect(await readDistFile(root, '_headers')).toContain('/docs/index.md\n');
  });

  it('emits llms.txt, injects JSON-LD, and patches robots.txt in a real Vite build', async () => {
    const root = await createFixture({
      'src/main.js': 'console.log("agentmarkup fixture");\n',
      'public/robots.txt': 'User-agent: *\nAllow: /\n\nSitemap: https://example.com/sitemap.xml\n',
      'index.html': [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <title>Home</title>',
        '  </head>',
        '  <body>',
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n'),
      'faq/index.html': [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <title>FAQ</title>',
        '    <link rel="canonical" href="https://example.com/faq/" />',
        '  </head>',
        '  <body>',
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n'),
    });

    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
        description: 'Integration fixture for agentmarkup.',
        llmsTxt: {
          sections: [
            {
              title: 'Docs',
              entries: [
                {
                  title: 'FAQ',
                  url: '/faq',
                  description: 'Frequently asked questions',
                },
              ],
            },
          ],
        },
        llmsFullTxt: {
          enabled: true,
        },
        globalSchemas: [
          {
            preset: 'webSite',
            name: 'Example',
            url: 'https://example.com',
            description: 'Integration fixture for agentmarkup.',
          },
          {
            preset: 'organization',
            name: 'Example Inc.',
            url: 'https://example.com',
            logo: 'https://example.com/logo.png',
          },
        ],
        pages: [
          {
            path: '/faq',
            schemas: [
              {
                preset: 'faqPage',
                url: 'https://example.com/faq',
                questions: [
                  {
                    question: 'Do builds emit JSON-LD?',
                    answer: 'Yes.',
                  },
                ],
              },
            ],
          },
        ],
        aiCrawlers: {
          GPTBot: 'allow',
          ClaudeBot: 'allow',
        },
        markdownPages: {
          enabled: true,
        },
        contentSignalHeaders: {
          enabled: true,
        },
      },
      ['index.html', 'faq/index.html']
    );

    const llmsTxt = await readDistFile(root, 'llms.txt');
    const llmsFullTxt = await readDistFile(root, 'llms-full.txt');
    const robotsTxt = await readDistFile(root, 'robots.txt');
    const headers = await readDistFile(root, '_headers');
    const homeMarkdown = await readDistFile(root, 'index.md');
    const faqMarkdown = await readDistFile(root, 'faq.md');
    const homeHtml = await readDistFile(root, 'index.html');
    const faqHtml = await readDistFile(root, 'faq/index.html');

    expect(llmsTxt).toContain('# Example');
    expect(llmsTxt).toContain('[FAQ](https://example.com/faq.md)');
    expect(llmsFullTxt).toContain('### FAQ');
    expect(llmsFullTxt).toContain('Preferred fetch: https://example.com/faq.md');

    expect(robotsTxt).toContain('User-agent: *\nAllow: /');
    expect(robotsTxt).toContain('Sitemap: https://example.com/sitemap.xml');
    expect(robotsTxt).toContain('# BEGIN agentmarkup AI crawlers');
    expect(robotsTxt).toContain('User-agent: GPTBot');
    expect(robotsTxt).toContain('User-agent: ClaudeBot');

    expect(homeHtml).toContain('"@type": "WebSite"');
    expect(homeHtml).toContain('"@type": "Organization"');
    expect(homeHtml).toContain('type="text/plain"');
    expect(homeHtml).toContain('href="/llms.txt"');
    expect(homeHtml).toContain('type="text/markdown"');
    expect(homeHtml).not.toContain('"@type": "FAQPage"');
    expect(countJsonLdScripts(homeHtml)).toBe(2);

    expect(faqHtml).toContain('"@type": "WebSite"');
    expect(faqHtml).toContain('"@type": "Organization"');
    expect(faqHtml).toContain('"@type": "FAQPage"');
    expect(faqHtml).toContain('href="/llms.txt"');
    expect(faqHtml).toContain('href="/faq.md"');
    expect(countJsonLdScripts(faqHtml)).toBe(3);

    expect(homeMarkdown).toContain('# Home');
    expect(faqMarkdown).toContain('# FAQ');
    expect(headers).toContain('Content-Signal: ai-train=yes, search=yes, ai-input=yes');
    expect(headers).toContain('/index.md');
    expect(headers).toContain('Link: <https://example.com/>; rel="canonical"');
    expect(headers).toContain('/faq.md');
    expect(headers).toContain('Link: <https://example.com/faq/>; rel="canonical"');
  });

  it('reports validation warnings during a real Vite build', async () => {
    const root = await createFixture({
      'src/main.js': 'console.log("agentmarkup warnings fixture");\n',
      'public/robots.txt': 'User-agent: *\nDisallow: /\n',
      'index.html': [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <title>Home</title>',
        '  </head>',
        '  <body>',
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n'),
      'about/index.html': [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <title>About</title>',
        '  </head>',
        '  <body>',
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n'),
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
        llmsTxt: {
          sections: [
            {
              title: 'Pages',
              entries: [{ title: 'Home', url: '/' }],
            },
          ],
        },
        pages: [
          {
            path: '/',
            schemas: [
              {
                preset: 'product',
                name: 'Widget',
                url: 'https://example.com',
              },
            ],
          },
        ],
        aiCrawlers: {
          GPTBot: 'allow',
        },
        validation: {
          warnOnMissingSchema: true,
        },
      },
      ['index.html', 'about/index.html']
    );

    const output = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');

    expect(output).toContain("Product schema missing 'sku' field");
    expect(output).toContain('No structured data configured for this page');
    expect(output).toContain('/about');
    // Note: public/robots.txt is not copied into the bundle during programmatic
    // Vite builds, so the robots.txt conflict warning cannot be tested here.
    // That path is covered by the unit test in robots-txt.test.ts.
  });

  it('leaves a site verification file from public as it is and reports nothing about it', async () => {
    const name = 'google1234567890abcdef.html';
    const verification = `google-site-verification: ${name}`;
    const root = await createFixture({
      'index.html':
        '<html><head><title>Home</title></head><body><main><h1>Home</h1><p>Home text that is long enough to count as useful content for a reader.</p></main></body></html>',
      [`public/${name}`]: verification,
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
        llmsTxt: { sections: [{ title: 'Pages', entries: [{ title: 'Home', url: '/' }] }] },
        llmsFullTxt: { enabled: true },
        markdownPages: { enabled: true },
        globalSchemas: [{ preset: 'webSite', name: 'Example', url: 'https://example.com' }],
        validation: { warnOnMissingSchema: true },
      },
      ['index.html']
    );

    expect(await readDistFile(root, name)).toBe(verification);
    expect((await readdir(join(root, 'dist'))).sort()).toEqual([
      '_headers', name, 'index.html', 'index.md', 'llms-full.txt', 'llms.txt',
    ]);
    expect(await readDistFile(root, '_headers')).not.toContain('google');
    expect(await readDistFile(root, 'llms-full.txt')).not.toContain('google');
    expect(consoleSpy.mock.calls.flat().join('\n')).not.toContain('google1234567890abcdef');
  });

  it('reports thin HTML warnings from final emitted files', async () => {
    const root = await createFixture({
      'src/main.js': 'console.log("agentmarkup thin-html fixture");\n',
      'index.html': [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <title>Home</title>',
        '  </head>',
        '  <body>',
        '    <div id="root"></div>',
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n'),
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
      },
      ['index.html']
    );

    const output = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');

    expect(output).toContain('Page body has very little indexable HTML');
    expect(output).toContain('/:');
  });

  it('validates final emitted HTML after late writeBundle prerendering', async () => {
    const root = await createFixture({
      'src/main.js': 'console.log("agentmarkup late-prerender fixture");\n',
      'index.html': [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <title>Home</title>',
        '  </head>',
        '  <body>',
        '    <div id="root"></div>',
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n'),
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
      },
      ['index.html'],
      [
        {
          name: 'late-prerender-fixture',
          async writeBundle() {
            const htmlPath = join(root, 'dist', 'index.html');
            const html = await readFile(htmlPath, 'utf8');
            await writeFile(
              htmlPath,
              html.replace(
                '<div id="root"></div>',
                [
                  '<div id="root">',
                  '<main>',
                  '<h1>Home</h1>',
                  '<p>This page was prerendered after Vite emitted the HTML shell, so the final built file contains real indexable content.</p>',
                  '</main>',
                  '</div>',
                ].join('')
              ),
              'utf8'
            );
          },
        },
      ]
    );

    const output = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');

    expect(output).not.toContain('Page body has very little indexable HTML');
  });

  it('preserves existing llms.txt and robots.txt and skips duplicate JSON-LD types', async () => {
    const existingLlms = '# Existing\n\n## Docs\n\n- [Guide](https://example.com/guide)\n';
    const existingRobots = [
      'User-agent: *',
      'Allow: /',
      '',
      'User-agent: GPTBot',
      'Allow: /',
      '',
      'User-agent: ClaudeBot',
      'Allow: /',
      '',
    ].join('\n');

    const root = await createFixture({
      'src/main.js': 'console.log("agentmarkup preserve fixture");\n',
      'public/llms.txt': existingLlms,
      'public/robots.txt': existingRobots,
      'index.html': [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <title>Home</title>',
        '    <script type="application/ld+json">',
        JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          name: 'Example',
          url: 'https://example.com',
        }),
        '    </script>',
        '  </head>',
        '  <body>',
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n'),
    });

    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
        llmsTxt: {
          sections: [
            {
              title: 'Generated',
              entries: [{ title: 'Home', url: '/', description: 'Generated content' }],
            },
          ],
        },
        globalSchemas: [
          {
            preset: 'webSite',
            name: 'Example',
            url: 'https://example.com',
          },
        ],
        aiCrawlers: {
          GPTBot: 'allow',
          ClaudeBot: 'allow',
        },
      },
      ['index.html']
    );

    const llmsTxt = await readDistFile(root, 'llms.txt');
    const robotsTxt = await readDistFile(root, 'robots.txt');
    const homeHtml = await readDistFile(root, 'index.html');

    expect(llmsTxt).toBe(existingLlms);
    expect(robotsTxt).toBe(existingRobots);
    expect(countJsonLdScripts(homeHtml)).toBe(1);
  });

  it('injects an llms.txt discovery link when the site ships a public llms.txt file', async () => {
    const root = await createFixture({
      'src/main.js': 'console.log("agentmarkup llms discovery fixture");\n',
      'public/llms.txt': '# Existing\n\n## Docs\n\n- [Guide](https://example.com/guide)\n',
      'index.html': [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <title>Home</title>',
        '  </head>',
        '  <body>',
        '    <main><h1>Home</h1><p>Readable HTML.</p></main>',
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n'),
    });

    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
      },
      ['index.html']
    );

    const homeHtml = await readDistFile(root, 'index.html');
    const llmsTxt = await readDistFile(root, 'llms.txt');

    expect(homeHtml).toContain('type="text/plain"');
    expect(homeHtml).toContain('href="/llms.txt"');
    expect(llmsTxt).toContain('# Existing');
  });

  it('skips markdown mirrors, alternate links and canonical headers for excluded pages', async () => {
    const page = (title: string, heading: string) =>
      [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        `    <title>${title}</title>`,
        '  </head>',
        '  <body>',
        `    <main><h1>${heading}</h1><p>Readable body copy for markdown output.</p></main>`,
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n');

    const root = await createFixture({
      'src/main.js': 'console.log("agentmarkup markdown exclude fixture");\n',
      'index.html': page('Home', 'Home'),
      '404.html': page('Not found', 'Not found'),
    });

    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
        markdownPages: {
          enabled: true,
          exclude: ['/404'],
        },
      },
      ['index.html', '404.html']
    );

    const headers = await readDistFile(root, '_headers');
    const notFoundHtml = await readDistFile(root, '404.html');
    const homeHtml = await readDistFile(root, 'index.html');

    await expect(readDistFile(root, 'index.md')).resolves.toContain('# Home');
    await expect(readDistFile(root, '404.md')).rejects.toThrow();

    expect(headers).toContain('/index.md');
    expect(headers).not.toContain('/404.md');

    expect(homeHtml).toContain('href="/index.md"');
    expect(notFoundHtml).not.toContain('text/markdown');
  });

  it('emits markdown canonical headers even without Content-Signal enabled', async () => {
    const root = await createFixture({
      'src/main.js': 'console.log("agentmarkup markdown headers fixture");\n',
      'index.html': [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <title>Home</title>',
        '  </head>',
        '  <body>',
        '    <main><h1>Home</h1><p>Readable body copy for markdown output.</p></main>',
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n'),
    });

    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
        markdownPages: {
          enabled: true,
        },
      },
      ['index.html']
    );

    const headers = await readDistFile(root, '_headers');
    expect(headers).toContain('/index.md');
    expect(headers).toContain('Link: <https://example.com/>; rel="canonical"');
    expect(headers).not.toContain('Content-Signal:');
  });

  it('SEC-05: a hostile canonical in a built page gives one clean Link line', async () => {
    const root = await createFixture({
      'index.html':
        '<!doctype html><html><head><title>Home</title><link rel="canonical" href="https://example.com/a&gt;; rel=&quot;preload&quot;, &lt;https://evil.example/x"></head><body><main><p>Page text.</p></main></body></html>',
    });

    await buildFixture(
      root,
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      ['index.html']
    );

    const headers = await readDistFile(root, '_headers');
    expect(headers.split('\n').filter((line) => line.includes('Link:'))).toEqual([
      '  Link: <https://example.com/a%3E;%20rel=%22preload%22,%20%3Chttps://evil.example/x>; rel="canonical"',
    ]);
  });

  it.each(['public', 'bundle'])('merges both blocks into _headers from the %s', async (source) => {
    const authored = '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n';
    const root = await createFixture({
      'src/main.js': 'console.log("agentmarkup existing headers fixture");\n',
      'public/_headers': authored,
      'index.html': [
        '<!doctype html>',
        '<html lang="en">',
        '  <head>',
        '    <meta charset="UTF-8" />',
        '    <title>Home</title>',
        '  </head>',
        '  <body>',
        '    <main><h1>Home</h1><p>Readable body copy for markdown output.</p></main>',
        '    <script type="module" src="/src/main.js"></script>',
        '  </body>',
        '</html>',
      ].join('\n'),
    });

    await buildFixture(
      root,
      {
        site: 'https://example.com',
        name: 'Example',
        markdownPages: {
          enabled: true,
        },
        contentSignalHeaders: {
          enabled: true,
        },
      },
      ['index.html'],
      source === 'bundle' ? [{
        name: 'custom-headers',
        enforce: 'pre',
        generateBundle() {
          this.emitFile({
            type: 'asset',
            fileName: '_headers',
            source: authored + '  X-Custom: from-plugin\n',
          });
        },
      }] : []
    );

    const headers = await readDistFile(root, '_headers');

    expect(headers).toContain(authored);
    if (source === 'bundle') expect(headers).toContain('X-Custom: from-plugin');
    expect(headers).toContain('Content-Signal: ai-train=yes, search=yes, ai-input=yes');
    expect(headers).toContain('/index.md');
    expect(headers).toContain('Link: <https://example.com/>; rel="canonical"');
  });
});
