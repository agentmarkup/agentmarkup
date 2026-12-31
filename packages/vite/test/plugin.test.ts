import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IndexHtmlTransformContext, ResolvedConfig } from 'vite';
import { agentmarkup } from '../src/plugin.js';

const HTML = '<html><head></head><body></body></html>';

function countJsonLdScripts(html: string): number {
  return (html.match(/<script type="application\/ld\+json">/g) ?? []).length;
}

function getTransformHandler(plugin: ReturnType<typeof agentmarkup>) {
  const hook = plugin.transformIndexHtml;

  if (!hook || typeof hook === 'function') {
    throw new Error('Expected transformIndexHtml hook object');
  }

  return hook.handler;
}

describe('agentmarkup plugin', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('matches page-specific schemas using the served path', async () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      pages: [
        {
          path: '/faq',
          schemas: [
            {
              preset: 'faqPage',
              url: 'https://example.com/faq',
              questions: [{ question: 'Q1?', answer: 'A1.' }],
            },
          ],
        },
      ],
    });

    const result = await getTransformHandler(plugin)(HTML, {
      path: '/faq',
      filename: '/virtual/build/faq/index.html',
    } as IndexHtmlTransformContext);

    expect(result).toContain('"@type": "FAQPage"');
  });

  it('injects JSON-LD before a case-insensitive closing head tag', async () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      globalSchemas: [
        {
          preset: 'webSite',
          name: 'Example',
          url: 'https://example.com',
        },
      ],
    });

    const result = await getTransformHandler(plugin)('<html><HEAD></HEAD><body></body></html>', {
      path: '/',
      filename: '/virtual/build/index.html',
    } as IndexHtmlTransformContext);

    expect(result).toContain('"@type": "WebSite"');
    expect(result.indexOf('<script type="application/ld+json">')).toBeLessThan(
      result.indexOf('</HEAD>')
    );
  });

  it('falls back to injecting before <body> when </head> is missing', async () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      globalSchemas: [
        {
          preset: 'webSite',
          name: 'Example',
          url: 'https://example.com',
        },
      ],
    });

    const result = await getTransformHandler(plugin)('<html><body></body></html>', {
      path: '/',
      filename: '/virtual/build/index.html',
    } as IndexHtmlTransformContext);

    expect(result).toContain('"@type": "WebSite"');
    expect(result.indexOf('<script type="application/ld+json">')).toBeLessThan(
      result.indexOf('<body>')
    );
  });

  it('injects JSON-LD only once when malformed HTML contains multiple closing head tags', async () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      globalSchemas: [
        {
          preset: 'webSite',
          name: 'Example',
          url: 'https://example.com',
        },
      ],
    });

    const result = await getTransformHandler(plugin)(
      '<html><head></head><body></head></body></html>',
      {
        path: '/',
        filename: '/virtual/build/index.html',
      } as IndexHtmlTransformContext
    );

    expect(countJsonLdScripts(result)).toBe(1);
  });

  it('reports pages with no schemas when warnOnMissingSchema is enabled', async () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      validation: {
        warnOnMissingSchema: true,
      },
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    plugin.buildStart?.call(plugin);
    await getTransformHandler(plugin)(HTML, {
      path: '/about',
      filename: '/virtual/build/about/index.html',
    } as IndexHtmlTransformContext);

    await plugin.closeBundle?.call(plugin);

    const output = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');

    expect(output).toContain('/about');
    expect(output).toContain('No structured data configured for this page');
  });

  it('resets validation state between build runs', async () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      validation: {
        warnOnMissingSchema: true,
      },
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    plugin.buildStart?.call(plugin);
    await getTransformHandler(plugin)(HTML, {
      path: '/about',
      filename: '/virtual/build/about/index.html',
    } as IndexHtmlTransformContext);
    await plugin.closeBundle?.call(plugin);

    const firstOutput = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');
    expect(firstOutput).toContain('/about');

    consoleSpy.mockClear();

    plugin.buildStart?.call(plugin);
    await plugin.closeBundle?.call(plugin);

    const secondOutput = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');

    expect(secondOutput).not.toContain('/about');
    expect(secondOutput).not.toContain('No structured data configured for this page');
  });

  it('resets generated artifact counters between build runs', async () => {
    const plugin = agentmarkup({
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
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const emitFile = vi.fn();
    const bundle = {};

    plugin.buildStart?.call(plugin);
    plugin.generateBundle?.call(
      { emitFile } as unknown as Parameters<NonNullable<typeof plugin.generateBundle>>[0],
      {} as Parameters<NonNullable<typeof plugin.generateBundle>>[0],
      bundle
    );
    await plugin.closeBundle?.call(plugin);

    const firstOutput = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');
    expect(firstOutput).toContain('llms.txt generated (1 entry, 1 section)');

    consoleSpy.mockClear();

    plugin.buildStart?.call(plugin);
    await plugin.closeBundle?.call(plugin);

    const secondOutput = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');
    expect(secondOutput).not.toContain('llms.txt generated');
  });

  it('also resets build state when configResolved runs again', async () => {
    const plugin = agentmarkup({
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
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const emitFile = vi.fn();
    const bundle = {};

    plugin.buildStart?.call(plugin);
    plugin.generateBundle?.call(
      { emitFile } as unknown as Parameters<NonNullable<typeof plugin.generateBundle>>[0],
      {} as Parameters<NonNullable<typeof plugin.generateBundle>>[0],
      bundle
    );
    await plugin.closeBundle?.call(plugin);

    consoleSpy.mockClear();

    plugin.configResolved?.({
      root: '/tmp/agentmarkup-vite',
      publicDir: '/tmp/agentmarkup-vite/public',
      build: {
        outDir: 'dist',
        write: true,
        ssr: false,
      },
    } as ResolvedConfig);
    await plugin.closeBundle?.call(plugin);

    const output = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');
    expect(output).not.toContain('llms.txt generated');
  });

  it('validates existing JSON-LD even without configured schemas', async () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
    });

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await getTransformHandler(plugin)(
      [
        '<html><head>',
        '<script type="application/ld+json">',
        JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          name: 'Example',
        }),
        '</script>',
        '</head><body><div id="root"></div></body></html>',
      ].join(''),
      {
        path: '/',
        filename: '/virtual/build/index.html',
      } as IndexHtmlTransformContext
    );

    await plugin.closeBundle?.call(plugin);

    const output = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');

    expect(output).toContain("WebSite schema missing required field 'url'");
  });

  it('adds a markdown alternate link when markdown pages are enabled', async () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      markdownPages: {
        enabled: true,
      },
    });

    const result = await getTransformHandler(plugin)(HTML, {
      path: '/docs/guide',
      filename: '/virtual/build/docs/guide/index.html',
    } as IndexHtmlTransformContext);

    expect(result).toContain('type="text/markdown"');
    expect(result).toContain('href="/docs/guide.md"');
  });

  it.each([
    ['a build passes a file name', '/100%-off.html', undefined],
    ['the dev server passes an encoded URL', '/100%25-off.html', {}],
  ])('escapes a literal percent sign in the alternate link once: %s', async (_, path, server) => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      markdownPages: { enabled: true },
    });

    const result = await getTransformHandler(plugin)(HTML, {
      path,
      filename: '/virtual/build/100%-off.html',
      server,
    } as IndexHtmlTransformContext);

    expect(result).toContain('href="/100%25-off.md"');
  });

  it.each([false, true])('writes one combined _headers file (already in bundle: %s)', (existing) => {
    const plugin = agentmarkup({
      site: 'https://example.com/docs/',
      name: 'Example',
      markdownPages: { enabled: true },
      contentSignalHeaders: { enabled: true },
    });
    const authored = '/assets/*\n  Cache-Control: public, max-age=3600\n';
    const bundle = {
      'index.html': { type: 'asset', source: '<html><body><h1>Home</h1></body></html>' },
      ...(existing && { _headers: { type: 'asset', source: authored } }),
    };
    const emitFile = vi.fn();
    type GenerateBundle = NonNullable<typeof plugin.generateBundle>;
    plugin.generateBundle?.call(
      { emitFile } as unknown as Parameters<GenerateBundle>[0],
      {} as Parameters<GenerateBundle>[0],
      bundle as unknown as Parameters<GenerateBundle>[1]
    );

    const emitted = emitFile.mock.calls.filter(([asset]) => asset.fileName === '_headers');
    expect(emitted).toHaveLength(existing ? 0 : 1);
    const headers = existing ? bundle._headers?.source : emitted[0][0].source;
    expect(headers).toMatch(existing ? /^\/assets\/\*/ : /^# BEGIN agentmarkup/);
    if (existing) expect(headers).toContain(authored);
    expect(headers).toContain('Content-Signal: ai-train=yes, search=yes, ai-input=yes');
    expect(headers).toContain('/docs/index.md\n  Link: <https://example.com/docs/>; rel="canonical"');
  });

  it('emits an A2A Agent Card asset when configured', () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      description: 'Machine-readable example site.',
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
    });

    const emitFile = vi.fn();
    plugin.generateBundle?.call(
      { emitFile } as unknown as Parameters<NonNullable<typeof plugin.generateBundle>>[0],
      {} as Parameters<NonNullable<typeof plugin.generateBundle>>[0],
      {}
    );

    expect(emitFile).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'asset',
        fileName: '.well-known/agent-card.json',
      })
    );

    const asset = emitFile.mock.calls.find(
      ([entry]) => entry && entry.fileName === '.well-known/agent-card.json'
    )?.[0];
    expect(String(asset?.source ?? '')).toContain('"supportedInterfaces"');
    expect(String(asset?.source ?? '')).toContain('"skills"');
  });

  it('reports invalid Agent Card config and skips Agent Card emission', async () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      agentCard: {
        version: '1.0.0',
        supportedInterfaces: [],
      },
    });

    const emitFile = vi.fn();
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    plugin.generateBundle?.call(
      { emitFile } as unknown as Parameters<NonNullable<typeof plugin.generateBundle>>[0],
      {} as Parameters<NonNullable<typeof plugin.generateBundle>>[0],
      {}
    );
    await plugin.closeBundle?.call(plugin);

    expect(
      emitFile.mock.calls.some(
        ([entry]) => entry && entry.fileName === '.well-known/agent-card.json'
      )
    ).toBe(false);

    const output = consoleSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .join('\n');
    expect(output).toContain('Agent Card description must be a non-empty string');
    expect(output).toContain('supportedInterfaces must include at least one interface');
  });

  it('skips HTML injection, asset emission, and reporting during SSR builds', async () => {
    const plugin = agentmarkup({
      site: 'https://example.com',
      name: 'Example',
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
            title: 'Pages',
            entries: [{ title: 'Home', url: '/' }],
          },
        ],
      },
      aiCrawlers: {
        GPTBot: 'allow',
      },
    });

    plugin.configResolved?.({
      build: { ssr: true },
      publicDir: '/tmp',
    } as ResolvedConfig);

    const result = await getTransformHandler(plugin)(HTML, {
      path: '/',
      filename: '/virtual/build/index.html',
    } as IndexHtmlTransformContext);

    expect(result).toBe(HTML);

    const emitFile = vi.fn();
    plugin.generateBundle?.call(
      { emitFile } as unknown as Parameters<NonNullable<typeof plugin.generateBundle>>[0],
      {} as Parameters<NonNullable<typeof plugin.generateBundle>>[0],
      {}
    );

    expect(emitFile).not.toHaveBeenCalled();

    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await plugin.closeBundle?.call(plugin);
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  describe('a .html file that is not an HTML document', () => {
    // The whole content of the file a search engine asks for to verify a site.
    const name = 'google1234567890abcdef.html';
    const verification = `google-site-verification: ${name}`;
    const config = {
      site: 'https://example.com',
      name: 'Example',
      llmsTxt: { sections: [{ title: 'Pages', entries: [{ title: 'Home', url: '/' }] }] },
      llmsFullTxt: { enabled: true },
      markdownPages: { enabled: true },
      validation: { warnOnMissingSchema: true },
    };
    const webSite = { preset: 'webSite' as const, name: 'Example', url: 'https://example.com' };
    const printed = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.flat().join('\n');

    it.each([[], [webSite]])('transformIndexHtml returns a site verification file as it is (schemas: %#)', async (...globalSchemas) => {
      const plugin = agentmarkup({ ...config, globalSchemas });
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      plugin.buildStart?.call(plugin);
      const result = await getTransformHandler(plugin)(verification, {
        path: `/${name}`,
        filename: `/virtual/build/${name}`,
      } as IndexHtmlTransformContext);
      await plugin.closeBundle?.call(plugin);

      expect(result).toBe(verification);
      expect(printed(consoleSpy)).not.toContain('google1234567890abcdef');
      expect(printed(consoleSpy)).not.toContain('JSON-LD');
    });

    it('generateBundle gives it no mirror, header rule or finding', async () => {
      const plugin = agentmarkup({ ...config, globalSchemas: [webSite] });
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const bundle = {
        'index.html': {
          type: 'asset',
          source: '<html><head></head><body><main><h1>Home</h1><p>Home text.</p></main></body></html>',
        },
        [name]: { type: 'asset', source: verification },
        [`deep/${name}`]: { type: 'asset', source: new TextEncoder().encode(verification) },
      };
      const emitFile = vi.fn();
      type GenerateBundle = NonNullable<typeof plugin.generateBundle>;

      plugin.buildStart?.call(plugin);
      plugin.generateBundle?.call(
        { emitFile } as unknown as Parameters<GenerateBundle>[0],
        {} as Parameters<GenerateBundle>[0],
        bundle as unknown as Parameters<GenerateBundle>[1]
      );
      await plugin.closeBundle?.call(plugin);

      expect(bundle[name].source).toBe(verification);
      expect(bundle[`deep/${name}`].source).toEqual(new TextEncoder().encode(verification));
      const emitted = Object.fromEntries(
        emitFile.mock.calls.map(([asset]) => [asset.fileName, asset.source])
      );
      expect(Object.keys(emitted).sort()).toEqual(['_headers', 'index.md', 'llms-full.txt', 'llms.txt']);
      expect(emitted._headers).not.toContain('google');
      expect(emitted['llms-full.txt']).not.toContain('google');
      expect(printed(consoleSpy)).not.toContain('google1234567890abcdef');
    });
  });
});
