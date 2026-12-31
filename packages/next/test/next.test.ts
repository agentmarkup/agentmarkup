import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as core from '@agentmarkup/core';
import * as builtNext from '@agentmarkup/next';
import type { NextAdapterLike } from '../src/types.js';
import {
  AGENTMARKUP_NEXT_CONFIG_ENV,
  AGENTMARKUP_NEXT_PREVIOUS_ADAPTER_ENV,
  createAgentmarkupNextConfig,
  decodeAgentmarkupConfig,
  encodeAgentmarkupConfig,
  getAgentmarkupHeaders,
  processNextBuildOutput,
  withAgentmarkup,
} from '../src/index.js';

const createdRoots: string[] = [];
const tempFixturesDir = join(process.cwd(), 'test', '.tmp');

it('re-exports every core helper from the built package entry', () => {
  for (const [name, value] of Object.entries(core)) {
    expect(Reflect.get(builtNext, name), name).toBe(value);
  }
});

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
  const root = await mkdtemp(join(tempFixturesDir, 'agentmarkup-next-'));
  createdRoots.push(root);

  for (const [relativePath, content] of Object.entries(files)) {
    await writeFixtureFile(root, relativePath, content);
  }

  return root;
}

async function importFreshAdapter(): Promise<NextAdapterLike> {
  vi.resetModules();
  const module = await import('../src/adapter.js');
  return module.default as NextAdapterLike;
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.resetModules();
  delete process.env[AGENTMARKUP_NEXT_CONFIG_ENV];
  delete process.env[AGENTMARKUP_NEXT_PREVIOUS_ADAPTER_ENV];

  while (createdRoots.length > 0) {
    const root = createdRoots.pop();
    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  }
});

describe('@agentmarkup/next', () => {
  it('wraps next config with adapterPath and server headers', async () => {
    const nextConfig = withAgentmarkup(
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
      {}
    );

    expect(typeof nextConfig.adapterPath).toBe('string');
    expect(nextConfig.experimental?.adapterPath).toBeUndefined();
    expect(typeof nextConfig.headers).toBe('function');

    const headers = await nextConfig.headers?.();
    expect(headers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: '/:path*',
          headers: expect.arrayContaining([
            expect.objectContaining({
              key: 'Content-Signal',
              value: 'ai-train=yes, search=yes, ai-input=yes',
            }),
          ]),
        }),
        expect.objectContaining({
          source: '/index.md',
        }),
        expect.objectContaining({
          source: '/:agentmarkupPath*.md',
        }),
      ])
    );
  });

  it('merges existing next headers with agentmarkup headers', async () => {
    const nextConfig = withAgentmarkup(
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
      {
        headers: async () => [
          {
            source: '/existing',
            headers: [{ key: 'X-Existing', value: 'yes' }],
          },
        ],
      }
    );

    const headers = await nextConfig.headers?.();
    expect(headers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: '/existing',
          headers: [{ key: 'X-Existing', value: 'yes' }],
        }),
        expect.objectContaining({
          source: '/:path*',
        }),
        expect.objectContaining({
          source: '/:agentmarkupPath*.md',
        }),
      ])
    );
  });

  it('round-trips encoded config and exposes the config-wrapper helper', () => {
    const config = {
      site: 'https://example.com/docs',
      name: 'Example',
      markdownPages: {
        enabled: true,
      },
    };

    const encoded = encodeAgentmarkupConfig(config);
    expect(decodeAgentmarkupConfig(encoded)).toEqual(config);

    const wrapped = createAgentmarkupNextConfig(config, {
      output: 'export',
    });
    expect(wrapped.config).toEqual(config);
    expect(wrapped.nextConfig.output).toBe('export');
    expect(typeof wrapped.nextConfig.adapterPath).toBe('string');
  });

  it('omits Content-Signal headers when they are disabled', () => {
    const headers = getAgentmarkupHeaders(
      {
        site: 'https://example.com/docs',
        name: 'Example',
        markdownPages: {
          enabled: true,
        },
        contentSignalHeaders: {
          enabled: false,
        },
      },
      {
        basePath: '/docs',
      }
    );

    expect(headers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: '/docs/:agentmarkupPath*.md',
        }),
      ])
    );
    expect(headers).toHaveLength(2);
  });

  it('honours markdownPages.exclude for mirrors, alternate links and headers', async () => {
    // NOTE: /404, /500, /error and /not-found are skipped by Next's own
    // shouldSkipPagePath, so an ordinary route is required to exercise `exclude`.
    const page = (title: string) =>
      `<html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>Body copy substantial enough for a useful markdown mirror.</p></main></body></html>`;

    const root = await createFixture({
      'out/index.html': page('Home'),
      'out/thank-you.html': page('Thank you'),
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await processNextBuildOutput(
      {
        site: 'https://example.com',
        name: 'Example',
        description: 'Next fixture for markdown exclusions.',
        llmsTxt: {
          sections: [
            {
              title: 'Pages',
              entries: [
                { title: 'Home', url: '/' },
                { title: 'Thank you', url: '/thank-you' },
              ],
            },
          ],
        },
        markdownPages: { enabled: true, exclude: ['/thank-you'] },
      },
      {
        projectDir: root,
        nextConfig: { output: 'export' },
        outputs: {
          staticFiles: [
            { filePath: join(root, 'out', 'index.html'), pathname: '/' },
            { filePath: join(root, 'out', 'thank-you.html'), pathname: '/thank-you' },
          ],
        },
      }
    );

    const homeHtml = await readFile(join(root, 'out', 'index.html'), 'utf8');
    const excludedHtml = await readFile(join(root, 'out', 'thank-you.html'), 'utf8');
    const headers = await readFile(join(root, 'out', '_headers'), 'utf8');
    const llmsTxt = await readFile(join(root, 'out', 'llms.txt'), 'utf8');

    // The report colourises each finding, which puts ANSI escapes between the
    // page path and the message; strip them so the assertion can span both.
    const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
    const report = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n')
      .replace(ansi, '');

    await expect(readFile(join(root, 'out', 'index.md'), 'utf8')).resolves.toContain('# Home');
    // ENOENT specifically: a permissions or other read error must not satisfy this.
    await expect(readFile(join(root, 'out', 'thank-you.md'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });

    // An excluded page has no mirror by design, so it must not be reported as
    // missing one.
    expect(report).not.toContain('/thank-you: Page is missing a markdown alternate link');

    expect(homeHtml).toContain('href="/index.md"');
    expect(excludedHtml).not.toContain('text/markdown');
    expect(headers).toContain('/index.md');
    expect(headers).not.toContain('/thank-you.md');
    expect(llmsTxt).toContain('[Home](https://example.com/index.md)');
    expect(llmsTxt).toContain('[Thank you](https://example.com/thank-you)');
    expect(llmsTxt).not.toContain('/thank-you.md');
  });

  it('uses output metadata to handle export builds with a basePath', async () => {
    const root = await createFixture({
      'out/index.html': '<html><head><title>Home</title></head><body><main><h1>Home</h1><p>Welcome.</p></main></body></html>',
      'out/faq.html': '<html><head><title>FAQ</title><link rel="canonical" href="https://example.com/docs/faq/" /></head><body><main><h1>FAQ</h1><p>Answers live here.</p></main></body></html>',
    });

    await processNextBuildOutput(
      {
        site: 'https://example.com/docs',
        name: 'Example',
        description: 'Next fixture for agentmarkup with a basePath.',
        llmsTxt: {
          sections: [
            {
              title: 'Docs',
              entries: [{ title: 'FAQ', url: '/faq', description: 'Frequently asked questions' }],
            },
          ],
        },
        llmsFullTxt: {
          enabled: true,
        },
        markdownPages: {
          enabled: true,
        },
        contentSignalHeaders: {
          enabled: true,
        },
        globalSchemas: [
          {
            preset: 'webSite',
            name: 'Example',
            url: 'https://example.com/docs',
          },
        ],
      },
      {
        projectDir: root,
        nextConfig: {
          output: 'export',
          basePath: '/docs',
        },
        outputs: {
          staticFiles: [
            {
              filePath: join(root, 'out', 'index.html'),
              pathname: '/docs',
            },
            {
              filePath: join(root, 'out', 'faq.html'),
              pathname: '/docs/faq',
            },
          ],
        },
      }
    );

    const homeHtml = await readFile(join(root, 'out', 'index.html'), 'utf8');
    const faqHtml = await readFile(join(root, 'out', 'faq.html'), 'utf8');
    const llmsTxt = await readFile(join(root, 'out', 'llms.txt'), 'utf8');
    const llmsFullTxt = await readFile(join(root, 'out', 'llms-full.txt'), 'utf8');
    const faqMarkdown = await readFile(join(root, 'out', 'faq.md'), 'utf8');
    const headers = await readFile(join(root, 'out', '_headers'), 'utf8');

    expect(homeHtml).toContain('href="/docs/llms.txt"');
    expect(homeHtml).toContain('href="/docs/index.md"');
    expect(faqHtml).toContain('href="/docs/faq.md"');
    expect(llmsTxt).toContain('[FAQ](https://example.com/docs/faq.md)');
    expect(llmsFullTxt).toContain('Preferred fetch: https://example.com/docs/faq.md');
    expect(faqMarkdown).toContain('# FAQ');
    expect(headers).toContain('/docs/index.md');
    expect(headers).toContain('/docs/faq.md');
    expect(headers).toContain('/docs/*');
    expect(headers).toContain('Link: <https://example.com/docs/>; rel="canonical"');
    expect(headers).toContain('Link: <https://example.com/docs/faq/>; rel="canonical"');
  });

  it('does not duplicate discovery links already present under a basePath, regardless of attribute order', async () => {
    // Pre-existing links use type-before-rel ordering to also cover order-tolerant detection.
    const preexisting =
      '<link type="text/plain" rel="alternate" href="/docs/llms.txt" title="LLM-readable site summary" />' +
      '<link type="text/markdown" rel="alternate" href="/docs/index.md" title="Markdown version of this page" />';
    const root = await createFixture({
      'out/index.html': `<html><head><title>Home</title>${preexisting}</head><body><main><h1>Home</h1><p>Welcome.</p></main></body></html>`,
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await processNextBuildOutput(
      {
        site: 'https://example.com/docs',
        name: 'Example',
        description: 'Next fixture for discovery-link idempotency.',
        llmsTxt: {
          sections: [
            {
              title: 'Docs',
              entries: [{ title: 'Home', url: '/', description: 'Home page' }],
            },
          ],
        },
        markdownPages: {
          enabled: true,
        },
      },
      {
        projectDir: root,
        nextConfig: {
          output: 'export',
          basePath: '/docs',
        },
        outputs: {
          staticFiles: [
            {
              filePath: join(root, 'out', 'index.html'),
              pathname: '/docs',
            },
          ],
        },
      }
    );

    const homeHtml = await readFile(join(root, 'out', 'index.html'), 'utf8');
    expect(consoleSpy.mock.calls.flat().join('\n')).not.toContain('markdown alternate link');
    expect(await readFile(join(root, 'out', 'llms.txt'), 'utf8')).toContain('https://example.com/docs/index.md');
    expect(homeHtml.match(/type="text\/plain"/g)?.length ?? 0).toBe(1);
    expect(homeHtml.match(/type="text\/markdown"/g)?.length ?? 0).toBe(1);
  });

  it('injects the llms.txt discovery link even when an unrelated text/plain alternate exists', async () => {
    const preexisting =
      '<link rel="alternate" type="text/plain" href="/humans.txt" title="Humans" />';
    const root = await createFixture({
      'out/index.html': `<html><head><title>Home</title>${preexisting}</head><body><main><h1>Home</h1><p>Welcome.</p></main></body></html>`,
    });

    await processNextBuildOutput(
      {
        site: 'https://example.com',
        name: 'Example',
        description: 'An unrelated text/plain alternate should not suppress llms.txt.',
        llmsTxt: {
          sections: [
            {
              title: 'Docs',
              entries: [{ title: 'Home', url: '/', description: 'Home page' }],
            },
          ],
        },
      },
      {
        projectDir: root,
        nextConfig: { output: 'export' },
        outputs: {
          staticFiles: [
            { filePath: join(root, 'out', 'index.html'), pathname: '/' },
          ],
        },
      }
    );

    const homeHtml = await readFile(join(root, 'out', 'index.html'), 'utf8');
    expect(homeHtml).toContain('href="/llms.txt"');
    expect(homeHtml).toContain('href="/humans.txt"');
    expect(homeHtml.match(/type="text\/plain"/g)?.length ?? 0).toBe(2);
  });

  it('emits full machine-readable output for static export builds', async () => {
    const root = await createFixture({
      'out/index.html': '<html><head><title>Home</title></head><body><main><h1>Home</h1><p>Welcome.</p></main></body></html>',
      'out/faq/index.html': '<html><head><title>FAQ</title></head><body><main><h1>FAQ</h1><p>Answers live here.</p></main></body></html>',
      'public/robots.txt': 'User-agent: *\nAllow: /\n\nSitemap: https://example.com/sitemap.xml\n',
    });

    await processNextBuildOutput(
      {
        site: 'https://example.com',
        name: 'Example',
        description: 'Next fixture for agentmarkup.',
        agentCard: {
          version: '1.0.0',
          supportedInterfaces: [
            {
              url: 'https://agent.example.com/a2a/v1',
              protocolBinding: 'HTTP+JSON',
              protocolVersion: '1.0',
            },
          ],
          skills: [
            {
              id: 'docs-search',
              name: 'Docs search',
              description: 'Answers product questions from the docs set.',
              tags: ['docs', 'support'],
            },
          ],
        },
        llmsTxt: {
          sections: [
            {
              title: 'Docs',
              entries: [{ title: 'FAQ', url: '/faq', description: 'Frequently asked questions' }],
            },
          ],
        },
        llmsFullTxt: {
          enabled: true,
        },
        markdownPages: {
          enabled: true,
        },
        contentSignalHeaders: {
          enabled: true,
        },
        globalSchemas: [
          {
            preset: 'webSite',
            name: 'Example',
            url: 'https://example.com',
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
                questions: [{ question: 'Do builds emit JSON-LD?', answer: 'Yes.' }],
              },
            ],
          },
        ],
        aiCrawlers: {
          GPTBot: 'allow',
          ClaudeBot: 'allow',
        },
      },
      {
        projectDir: root,
        nextConfig: {
          output: 'export',
        },
      }
    );

    const homeHtml = await readFile(join(root, 'out', 'index.html'), 'utf8');
    const faqHtml = await readFile(join(root, 'out', 'faq', 'index.html'), 'utf8');
    const agentCard = await readFile(
      join(root, 'out', '.well-known', 'agent-card.json'),
      'utf8'
    );
    const llmsTxt = await readFile(join(root, 'out', 'llms.txt'), 'utf8');
    const llmsFullTxt = await readFile(join(root, 'out', 'llms-full.txt'), 'utf8');
    const faqMarkdown = await readFile(join(root, 'out', 'faq.md'), 'utf8');
    const headers = await readFile(join(root, 'out', '_headers'), 'utf8');
    const robotsTxt = await readFile(join(root, 'out', 'robots.txt'), 'utf8');

    expect(homeHtml).toContain('"@type": "WebSite"');
    expect(homeHtml).toContain('"@type": "Organization"');
    expect(homeHtml).toContain('type="text/plain"');
    expect(homeHtml).toContain('href="/llms.txt"');
    expect(homeHtml).toContain('type="text/markdown"');

    expect(faqHtml).toContain('"@type": "FAQPage"');
    expect(faqHtml).toContain('href="/faq.md"');

    expect(agentCard).toContain('"supportedInterfaces"');
    expect(agentCard).toContain('"protocolBinding": "HTTP+JSON"');
    expect(llmsTxt).toContain('# Example');
    expect(llmsTxt).toContain('[FAQ](https://example.com/faq.md)');
    expect(llmsFullTxt).toContain('### FAQ');
    expect(llmsFullTxt).toContain('Preferred fetch: https://example.com/faq.md');
    expect(faqMarkdown).toContain('# FAQ');
    expect(headers).toContain('Content-Signal: ai-train=yes, search=yes, ai-input=yes');
    expect(headers).toContain('/index.md');
    expect(headers).toContain('Link: <https://example.com/>; rel="canonical"');
    expect(headers).toContain('/faq.md');
    expect(headers).toContain('Link: <https://example.com/faq>; rel="canonical"');
    expect(robotsTxt).toContain('Sitemap: https://example.com/sitemap.xml');
    expect(robotsTxt).toContain('User-agent: GPTBot');
    expect(robotsTxt).toContain('User-agent: ClaudeBot');
  });

  it('SEC-05: a hostile canonical in a built page gives one clean Link line', async () => {
    const root = await createFixture({
      'out/index.html':
        '<html><head><title>Home</title><link rel="canonical" href="https://example.com/a&gt;; rel=&quot;preload&quot;, &lt;https://evil.example/x"></head><body><main><p>Page text.</p></main></body></html>',
    });

    await processNextBuildOutput(
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      {
        projectDir: root,
        nextConfig: { output: 'export' },
        outputs: { staticFiles: [{ filePath: join(root, 'out', 'index.html'), pathname: '/' }] },
      }
    );

    const headers = await readFile(join(root, 'out', '_headers'), 'utf8');
    expect(headers.split('\n').filter((line) => line.includes('Link:'))).toEqual([
      '  Link: <https://example.com/a%3E;%20rel=%22preload%22,%20%3Chttps://evil.example/x>; rel="canonical"',
    ]);
  });

  it.each(['files', 'outputs'])(
    'CORE-HEADERS-PATH: a page named *.html or alice?x.html adds no wildcard rule and no foreign content (from %s)',
    async (source) => {
      const page = (text: string) => `<html><head><title>T</title></head><body><main><p>${text}</p></main></body></html>`;
      const pages = {
        'alice.html': page('Alice text.'),
        'alice?x.html': page('Mallory question.'),
        'bob.html': page('Bob text.'),
        'bob#x.html': page('Mallory hash.'),
        '*.html': page('Star text.'),
        'zz/%2e%2e/bob.html': page('Mallory dots.'),
        // No such file name exists on Windows.
        ...(process.platform === 'win32' ? {} : { 'zz/..\\alice.html': page('Mallory backslash.') }),
      };
      const root = await createFixture(
        Object.fromEntries(Object.entries(pages).map(([file, html]) => [`out/${file}`, html]))
      );
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const result = await processNextBuildOutput(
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
        {
          projectDir: root,
          nextConfig: { output: 'export' },
          outputs: source === 'files' ? undefined : {
            staticFiles: Object.keys(pages).map((file) => ({
              filePath: join(root, 'out', file),
              pathname: `/${file.replace(/\.html$/, '')}`,
            })),
          },
        }
      );

      const headers = await readFile(join(root, 'out', '_headers'), 'utf8');
      expect(headers.split('\n').filter((line) => /^[^#\s]/.test(line))).toEqual(['/alice.md', '/bob.md']);
      expect(result.markdownCanonicalHeadersCount).toBe(2);
      const full = await readFile(join(root, 'out', 'llms-full.txt'), 'utf8');
      expect(full).toContain('Alice text.');
      expect(full).toContain('Bob text.');
      expect(full).not.toContain('Mallory');
      expect(await readFile(join(root, 'out', 'alice.md'), 'utf8')).toContain('Alice text.');
      expect(await readFile(join(root, 'out', 'bob.md'), 'utf8')).toContain('Bob text.');
      expect(await readFile(join(root, 'out', '*.md'), 'utf8')).toContain('Star text.');
      const report = consoleSpy.mock.calls.flat().join('\n');
      expect(report).toContain('Markdown mirror /*.md gets no canonical Link rule');
      expect(report.match(/no Markdown mirror, llms-full\.txt content or _headers rule/g)).toHaveLength(Object.values(pages).filter((html) => html.includes('Mallory')).length);
    }
  );

  // A backslash separates folders on Windows, so no such file name exists there.
  it.skipIf(process.platform === 'win32').each(['docs\\secret', '(x)\\docs\\secret'])(
    'CORE-HEADERS-PATH: a file named %s does not take over the page docs/secret',
    async (name) => {
      const page = (text: string) => `<html><head><title>T</title></head><body><main><p>${text}</p></main></body></html>`;
      const root = await createFixture({
        'out/docs/secret.html': page('Secret text.'),
        [`out/${name}.html`]: page('Mallory page.'),
        [`out/${name}.md`]: '# Mallory\n\nHand-written mirror.\n',
      });
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      await processNextBuildOutput(
        {
          site: 'https://example.com',
          name: 'Example',
          markdownPages: { enabled: true },
          llmsFullTxt: { enabled: true },
          llmsTxt: { sections: [{ title: 'Pages', entries: [{ title: 'Secret', url: '/docs/secret' }] }] },
        },
        { projectDir: root, nextConfig: { output: 'export' } }
      );
      expect(await readFile(join(root, 'out', 'docs/secret.md'), 'utf8')).toContain('Secret text.');
      const full = await readFile(join(root, 'out', 'llms-full.txt'), 'utf8');
      expect(full).toContain('Secret text.');
      expect(full).not.toMatch(/Mallory|Hand-written/);
      expect(consoleSpy.mock.calls.flat().join('\n')).toContain('cannot be addressed as written');
    }
  );

  it.each(['files', 'outputs'])(
    'CORE-DUPURL: a file that resolves to the URL of another page gets no mirror, link, rule or entry (from %s)',
    async (source) => {
      const page = (text: string) => `<html><head><title>T</title></head><body><main><p>${text}</p></main></body></html>`;
      const pages = {
        'a%20b.html': page('Mallory space.'),
        'a b.html': page('Space text.'),
        'caf%C3%A9.html': page('Mallory accent.'),
        'caf\u00e9.html': page('Accent text.'),
        'team/.html': page('Mallory team.'),
        'team.html': page('Team text.'),
      };
      const root = await createFixture(
        Object.fromEntries(Object.entries(pages).map(([file, html]) => [`out/${file}`, html]))
      );
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      await processNextBuildOutput(
        {
          site: 'https://example.com',
          name: 'Example',
          markdownPages: { enabled: true },
          llmsFullTxt: { enabled: true },
          llmsTxt: { sections: [{ title: 'Pages', entries: [
            { title: 'Space', url: '/a b' },
            { title: 'Accent', url: '/caf\u00e9' },
            { title: 'Team', url: '/team' },
          ] }] },
        },
        {
          projectDir: root,
          nextConfig: { output: 'export' },
          outputs: source === 'files' ? undefined : {
            staticFiles: Object.keys(pages).map((file) => ({ filePath: join(root, 'out', file), pathname: `/${file}` })),
          },
        }
      );

      const headers = await readFile(join(root, 'out', '_headers'), 'utf8');
      expect(headers.split('\n').filter((line) => /^[^#\s]/.test(line)).sort()).toEqual([
        '/a b.md', '/caf\u00e9.md', '/team.md',
      ]);
      const full = await readFile(join(root, 'out', 'llms-full.txt'), 'utf8');
      for (const text of ['Space text.', 'Accent text.', 'Team text.']) expect(full).toContain(text);
      expect(full).not.toContain('Mallory');
      for (const [file, html] of Object.entries(pages)) {
        const written = await readFile(join(root, 'out', file), 'utf8');
        expect(written.includes('text/markdown'), file).toBe(!html.includes('Mallory'));
      }
      const report = consoleSpy.mock.calls.flat().join('\n');
      expect(report).toContain('has the same URL as /a b');
      expect(report).toContain('has the same URL as /caf\u00e9');
      expect(report).toContain('or is only ".html"');
    }
  );

  it('CORE-HEADERS-PATH: a page file name with a line break does not stop the build', async () => {
    const root = await createFixture({
      'out/a.html': '<main><p>Plain text.</p></main>',
      'out/a\nb.html': '<main><p>Break text.</p></main>',
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = await processNextBuildOutput(
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      { projectDir: root, nextConfig: { output: 'export' } }
    );
    expect(result.markdownCanonicalHeadersCount).toBe(1);
    expect(consoleSpy.mock.calls.flat().join('\n')).toContain('cannot be addressed as written');
  });

  it.each([
    ['100%-off.html', '100%-off.md', '/100%25-off.md', '', 'the output folder'],
    ['a%b/index.html', 'a%b.md', '/a%25b.md', '', 'the output folder'],
    ['100%-off.html', '100%-off.md', '/my%20shop/100%25-off.md', '/my%20shop', 'the output folder'],
    ['100%-off.html', '100%-off.md', '/my%20shop/100%25-off.md', '/my%20shop', 'output metadata'],
  ])('escapes a literal percent sign of a file name in the alternate link and the _headers rule: %s, mirror %s -> %s (base path "%s", found through %s)', async (file, mirror, url, basePath, source) => {
    const root = await createFixture({
      [`out/${file}`]:
        '<html><head><title>Sale</title></head><body><main><h1>Sale</h1><p>Body copy substantial enough for a useful markdown mirror.</p></main></body></html>',
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const run = async () => {
      await processNextBuildOutput(
        { site: `https://example.com${basePath}`, name: 'Example', markdownPages: { enabled: true } },
        {
          projectDir: root,
          nextConfig: { output: 'export', basePath },
          ...(source === 'output metadata' && {
            outputs: {
              staticFiles: [
                { filePath: join(root, 'out', file), pathname: `${basePath}/${file.replace('.html', '')}` },
              ],
            },
          }),
        }
      );
      return [
        await readFile(join(root, 'out', file), 'utf8'),
        await readFile(join(root, 'out/_headers'), 'utf8'),
      ];
    };

    const first = await run();
    expect(first[0].match(/type="text\/markdown" href="[^"]*"/g)).toEqual([
      `type="text/markdown" href="${url}"`,
    ]);
    expect(first[1].split('\n').filter((line) => line.startsWith('/'))).toEqual([url]);
    expect(await readFile(join(root, 'out', mirror), 'utf8')).toContain('# Sale');

    expect(await run()).toEqual(first);
    expect(await readdir(join(root, 'out'))).toEqual(
      expect.not.arrayContaining([expect.stringContaining('%25')])
    );
    expect(consoleSpy.mock.calls.flat().join('\n')).not.toContain('alternate link');
  });

  it.each(['the output folder', 'output metadata'])('leaves a site verification file as it is and counts no page for it (found through %s)', async (source) => {
    // The whole content of the file a search engine asks for to verify a site.
    const name = 'google1234567890abcdef.html';
    const verification = `google-site-verification: ${name}`;
    const home =
      '<html><head><title>Home</title></head><body><main><h1>Home</h1><p>Body copy substantial enough for a useful markdown mirror.</p></main></body></html>';
    const config = {
      site: 'https://example.com',
      name: 'Example',
      llmsTxt: { sections: [{ title: 'Pages', entries: [{ title: 'Home', url: '/' }] }] },
      llmsFullTxt: { enabled: true },
      markdownPages: { enabled: true },
      globalSchemas: [{ preset: 'webSite' as const, name: 'Example', url: 'https://example.com' }],
      validation: { warnOnMissingSchema: true },
    };
    const run = async (files: Record<string, string>) => {
      const root = await createFixture(files);
      const staticFiles = Object.keys(files).map((file) => ({
        filePath: join(root, file),
        pathname: `/${file.slice('out/'.length)}`,
      }));
      const result = await processNextBuildOutput(config, {
        projectDir: root,
        nextConfig: { output: 'export' },
        ...(source === 'output metadata' && { outputs: { staticFiles } }),
      });
      return { root, result };
    };
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const { root, result } = await run({ 'out/index.html': home, [`out/${name}`]: verification });
    const report = consoleSpy.mock.calls.flat().join('\n');
    const plain = await run({ 'out/index.html': home });

    expect(await readFile(join(root, 'out', name), 'utf8')).toBe(verification);
    expect((await readdir(join(root, 'out'))).sort()).toEqual([
      '_headers', name, 'index.html', 'index.md', 'llms-full.txt', 'llms.txt',
    ]);
    expect(result).toEqual(plain.result);
    expect(result.markdownPages).toBe(1);
    expect(result.markdownCanonicalHeadersCount).toBe(1);
    for (const file of ['_headers', 'llms-full.txt', 'llms.txt', 'index.md', 'index.html']) {
      expect(await readFile(join(root, 'out', file), 'utf8'), file).toBe(
        await readFile(join(plain.root, 'out', file), 'utf8')
      );
    }
    expect(report).not.toContain('google1234567890abcdef');
  });

  it('a page over the mirror length limit gets no alternate link, rule or content', async () => {
    const page = (text: string, tail = '') => `<html><head><title>T</title></head><body><main><p>${text}</p></main>${tail}</body></html>`;
    const filler = `<!--${'x'.repeat(16 * 1024 * 1024)}-->`;
    const root = await createFixture({
      'out/index.html': page('Home text.'),
      'out/long.html': page('Long text.', filler),
      'out/kept.html': page('Kept text.', filler),
      'out/kept.md': '# Kept\n\nHand-written mirror.\n',
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await processNextBuildOutput(
      { site: 'https://example.com', name: 'Example', markdownPages: { enabled: true } },
      { projectDir: root, nextConfig: { output: 'export' } }
    );
    expect(await readFile(join(root, 'out/index.html'), 'utf8')).toContain('text/markdown');
    expect(await readFile(join(root, 'out/long.html'), 'utf8')).not.toContain('text/markdown');
    expect(await readFile(join(root, 'out/kept.html'), 'utf8')).toContain('href="/kept.md"');
    const headers = await readFile(join(root, 'out/_headers'), 'utf8');
    expect(headers).toContain('\n/kept.md\n');
    expect(headers).not.toContain('long');
    const report = consoleSpy.mock.calls.flat().join('\n');
    expect(report.match(/longer than 16 Mi characters/g)).toHaveLength(1);
    expect(report).not.toContain('missing a markdown alternate link');
  });

  it('preserves existing machine-readable files unless replacement is enabled', async () => {
    const root = await createFixture({
      'out/index.html': '<html><head><title>Home</title></head><body><main><h1>Home</h1><p>Welcome.</p></main></body></html>',
      'out/faq/index.html': '<html><head><title>FAQ</title></head><body><main><h1>FAQ</h1><p>Answers live here.</p></main></body></html>',
      'out/index.md': '# Existing Home\n\nCurated home markdown.\n',
      'out/faq.md': '# Existing FAQ\n\nCurated FAQ markdown.\n',
      'out/.well-known/agent-card.json': [
        '{',
        '  "name": "Existing Agent",',
        '  "description": "Curated card.",',
        '  "version": "1.0.0",',
        '  "supportedInterfaces": [',
        '    {',
        '      "url": "https://agent.example.com/a2a/v1",',
        '      "protocolBinding": "HTTP+JSON",',
        '      "protocolVersion": "1.0"',
        '    }',
        '  ],',
        '  "capabilities": {},',
        '  "defaultInputModes": ["text/plain"],',
        '  "defaultOutputModes": ["text/plain"],',
        '  "skills": []',
        '}',
        '',
      ].join('\n'),
      'out/llms.txt': '# Curated\n\n- Keep this file.\n',
      'out/llms-full.txt': '# Curated Full\n\nKeep this richer file.\n',
    });

    const result = await processNextBuildOutput(
      {
        site: 'https://example.com',
        name: 'Example',
        agentCard: {
          version: '1.0.1',
          supportedInterfaces: [
            {
              url: 'https://agent.example.com/a2a/v2',
              protocolBinding: 'JSONRPC',
              protocolVersion: '1.0',
            },
          ],
        },
        llmsTxt: {
          sections: [
            {
              title: 'Docs',
              entries: [{ title: 'FAQ', url: '/faq', description: 'Frequently asked questions' }],
            },
          ],
        },
        llmsFullTxt: {
          enabled: true,
        },
        markdownPages: {
          enabled: true,
        },
      },
      {
        projectDir: root,
        nextConfig: {
          output: 'export',
        },
      }
    );

    expect(result.markdownPagesStatus).toBe('preserved');
    expect(result.agentCardStatus).toBe('preserved');
    expect(result.llmsTxtStatus).toBe('preserved');
    expect(result.llmsFullTxtStatus).toBe('preserved');

    expect(await readFile(join(root, 'out', 'index.md'), 'utf8')).toContain(
      'Curated home markdown.'
    );
    expect(await readFile(join(root, 'out', 'faq.md'), 'utf8')).toContain(
      'Curated FAQ markdown.'
    );
    expect(
      await readFile(join(root, 'out', '.well-known', 'agent-card.json'), 'utf8')
    ).toContain('Curated card.');
    expect(await readFile(join(root, 'out', 'llms.txt'), 'utf8')).toContain(
      '- Keep this file.'
    );
    expect(await readFile(join(root, 'out', 'llms-full.txt'), 'utf8')).toContain(
      'Keep this richer file.'
    );
  });

  it('reports invalid Agent Card config and skips Agent Card emission', async () => {
    const root = await createFixture({
      'out/index.html': '<html><head><title>Home</title></head><body><main><h1>Home</h1><p>Welcome.</p></main></body></html>',
    });
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const result = await processNextBuildOutput(
      {
        site: 'https://example.com',
        name: 'Example',
        agentCard: {
          version: '1.0.0',
          supportedInterfaces: [],
        },
      },
      {
        projectDir: root,
        nextConfig: {
          output: 'export',
        },
      }
    );

    expect(result.agentCardStatus).toBe('none');
    await expect(
      readFile(join(root, 'out', '.well-known', 'agent-card.json'), 'utf8')
    ).rejects.toThrow();

    const output = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');
    expect(output).toContain('Agent Card description must be a non-empty string');
    expect(output).toContain('supportedInterfaces must include at least one interface');
  });

  it('writes machine-readable assets into public for server builds and patches built app html', async () => {
    const root = await createFixture({
      '.next/server/app/index.html': '<html><head><title>Home</title></head><body><main><h1>Home</h1><p>Welcome to the site.</p></main></body></html>',
      '.next/server/app/(marketing)/pricing/page.html': '<html><head><title>Pricing</title></head><body><main><h1>Pricing</h1><p>Plans and billing.</p></main></body></html>',
    });

    const result = await processNextBuildOutput(
      {
        site: 'https://example.com',
        name: 'Example',
        description: 'Next server fixture for agentmarkup.',
        agentCard: {
          version: '1.0.0',
          supportedInterfaces: [
            {
              url: 'https://agent.example.com/a2a/v1',
              protocolBinding: 'HTTP+JSON',
              protocolVersion: '1.0',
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
        llmsTxt: {
          sections: [
            {
              title: 'Public pages',
              entries: [{ title: 'Pricing', url: '/pricing', description: 'Plans and billing.' }],
            },
          ],
        },
        llmsFullTxt: {
          enabled: true,
        },
        markdownPages: {
          enabled: true,
        },
      },
      {
        projectDir: root,
        nextConfig: {},
      }
    );

    expect(result.mode).toBe('server');

    const llmsTxt = await readFile(join(root, 'public', 'llms.txt'), 'utf8');
    const agentCard = await readFile(
      join(root, 'public', '.well-known', 'agent-card.json'),
      'utf8'
    );
    const llmsFullTxt = await readFile(join(root, 'public', 'llms-full.txt'), 'utf8');
    const pricingMarkdown = await readFile(join(root, 'public', 'pricing.md'), 'utf8');
    const pricingHtml = await readFile(
      join(root, '.next', 'server', 'app', '(marketing)', 'pricing', 'page.html'),
      'utf8'
    );

    expect(agentCard).toContain('"supportedInterfaces"');
    expect(llmsTxt).toContain('[Pricing](https://example.com/pricing.md)');
    expect(llmsFullTxt).toContain('Preferred fetch: https://example.com/pricing.md');
    expect(pricingMarkdown).toContain('# Pricing');
    expect(pricingHtml).toContain('"@type": "WebSite"');
    expect(pricingHtml).toContain('href="/pricing.md"');
    expect(pricingHtml).toContain('href="/llms.txt"');
  });

  it('tells Next that generated server header sources already include basePath', () => {
    const headers = getAgentmarkupHeaders(
      {
        site: 'https://example.com/docs',
        name: 'Example',
        markdownPages: {
          enabled: true,
        },
        contentSignalHeaders: {
          enabled: true,
          path: '/*',
        },
      },
      {
        basePath: '/docs',
      }
    );

    expect(headers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: '/docs/:path*',
          basePath: false,
        }),
        expect.objectContaining({
          source: '/docs/:agentmarkupPath*.md',
          basePath: false,
        }),
        expect.objectContaining({
          source: '/docs/index.md',
          basePath: false,
        }),
      ])
    );
  });

  it('leaves automatic prefixing enabled for the application’s own header rules', async () => {
    const original = { source: '/guide', headers: [{ key: 'X-Guide', value: 'yes' }] };
    const wrapped = withAgentmarkup(
      {
        site: 'https://example.com/docs/',
        name: 'Example',
        contentSignalHeaders: { enabled: true, path: '/docs/guides/*' },
      },
      { basePath: '/docs', headers: async () => [original] }
    );
    const routes = typeof wrapped.headers === 'function' ? await wrapped.headers() : [];
    expect(routes).toEqual([
      { source: '/guide', headers: original.headers },
      expect.objectContaining({ source: '/docs/guides/:path*', basePath: false }),
    ]);
  });

  it('warns when the adapter cannot decode its serialized config', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env[AGENTMARKUP_NEXT_CONFIG_ENV] = 'not-valid-base64';

    const adapter = await importFreshAdapter();
    await adapter.onBuildComplete?.({
      projectDir: '/tmp/agentmarkup-next-invalid-config',
      config: {
        output: 'export',
      },
    });

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to decode agentmarkup config')
    );
  });

  it('warns when a previous Next adapter cannot be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env[AGENTMARKUP_NEXT_PREVIOUS_ADAPTER_ENV] = '/missing/previous-adapter.mjs';

    const adapter = await importFreshAdapter();
    const nextConfig = { output: 'export' };
    await expect(adapter.modifyConfig?.(nextConfig, {})).resolves.toBe(nextConfig);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to load previous adapter')
    );
  });

  it('rejects output metadata file paths outside the project directory', async () => {
    const root = await createFixture({});
    const externalRoot = await createFixture({
      'outside.html': '<html><head><title>Outside</title></head><body><main><h1>Outside</h1></main></body></html>',
    });

    await expect(
      processNextBuildOutput(
        {
          site: 'https://example.com',
          name: 'Example',
          markdownPages: {
            enabled: true,
          },
        },
        {
          projectDir: root,
          nextConfig: {
            output: 'export',
          },
          outputs: {
            staticFiles: [
              {
                filePath: join(externalRoot, 'outside.html'),
                pathname: '/outside',
              },
            ],
          },
        }
      )
    ).rejects.toThrow(/Refusing to access Next output file outside/);
  });

  it('rejects output metadata pathnames with traversal segments', async () => {
    const root = await createFixture({
      'out/index.html': '<html><head><title>Home</title></head><body><main><h1>Home</h1></main></body></html>',
    });

    await expect(
      processNextBuildOutput(
        {
          site: 'https://example.com',
          name: 'Example',
          markdownPages: {
            enabled: true,
          },
        },
        {
          projectDir: root,
          nextConfig: {
            output: 'export',
          },
          outputs: {
            staticFiles: [
              {
                filePath: join(root, 'out', 'index.html'),
                pathname: '/../escape',
              },
            ],
          },
        }
      )
    ).rejects.toThrow(/Refusing to process Next output pathname/);
  });

  it('chains a previous adapter and still runs the agentmarkup build hook', async () => {
    const root = await createFixture({
      'out/index.html': '<html><head><title>Home</title></head><body><main><h1>Home</h1><p>Welcome.</p></main></body></html>',
      'previous-adapter.mjs': `
        import { writeFile } from 'node:fs/promises';
        import { join } from 'node:path';

        export default {
          async modifyConfig(nextConfig) {
            return { ...nextConfig, reactStrictMode: true };
          },
          async onBuildComplete(context) {
            await writeFile(join(context.projectDir, 'out', 'previous-adapter.txt'), 'ran\\n', 'utf8');
          },
        };
      `,
    });

    process.env[AGENTMARKUP_NEXT_CONFIG_ENV] = encodeAgentmarkupConfig({
      site: 'https://example.com',
      name: 'Example',
      llmsTxt: {
        sections: [
          {
            title: 'Docs',
            entries: [{ title: 'Home', url: '/', description: 'Homepage' }],
          },
        ],
      },
    });
    process.env[AGENTMARKUP_NEXT_PREVIOUS_ADAPTER_ENV] = join(
      root,
      'previous-adapter.mjs'
    );

    const adapter = await importFreshAdapter();
    const nextConfig = await adapter.modifyConfig?.(
      {
        output: 'export',
      },
      {}
    );
    expect(nextConfig?.reactStrictMode).toBe(true);

    await adapter.onBuildComplete?.({
      projectDir: root,
      config: {
        output: 'export',
      },
    });

    expect(await readFile(join(root, 'out', 'previous-adapter.txt'), 'utf8')).toContain(
      'ran'
    );
    expect(await readFile(join(root, 'out', 'llms.txt'), 'utf8')).toContain('# Example');
  });
});
