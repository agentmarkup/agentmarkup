import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadConfig, run } from '../src/index.js';

const createdRoots: string[] = [];
const tempFixturesDir = join(process.cwd(), 'test', '.tmp');

interface Fixture {
  root: string;
  outDir: string;
}

const BASE_CONFIG = `export default {
  site: 'https://example.com',
  name: 'Example',
  description: 'Example site',
  llmsTxt: {
    sections: [
      { title: 'Docs', entries: [{ title: 'Home', url: 'https://example.com/' }] },
    ],
  },
  globalSchemas: [
    { preset: 'webSite', name: 'Example', url: 'https://example.com' },
  ],
  markdownPages: { enabled: true },
  aiCrawlers: { GPTBot: 'disallow' },
};
`;

async function writeFixtureFile(
  root: string,
  relativePath: string,
  content: string
): Promise<void> {
  const filePath = join(root, relativePath);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, 'utf8');
}

async function createFixture(files: Record<string, string>): Promise<Fixture> {
  await mkdir(tempFixturesDir, { recursive: true });
  const root = await mkdtemp(join(tempFixturesDir, 'agentmarkup-cli-'));
  createdRoots.push(root);
  for (const [relativePath, content] of Object.entries(files)) {
    await writeFixtureFile(root, relativePath, content);
  }
  return { root, outDir: join(root, 'dist') };
}

const page = (title: string): string =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${title} body content goes here so the mirror is substantial enough to be useful.</p></body></html>`;

const written = (stream: 'stdout' | 'stderr'): string =>
  vi.mocked(process[stream].write).mock.calls.map(([chunk]) => String(chunk)).join('');
const stdout = (): string => written('stdout');
const stderr = (): string => written('stderr');

/** Every file with its content and mtime, to prove a command wrote nothing. */
async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    files[file] = `${(await stat(file)).mtimeMs}:${await readFile(file, 'utf8')}`;
  }
  return files;
}

const jsonLdPage = (jsonLd: string): string =>
  page('Home').replace('</head>', `<script type="application/ld+json">${jsonLd}</script></head>`);

const HAND_WRITTEN = {
  'site/index.html': jsonLdPage(
    '{"@context":"https://schema.org","@type":"WebSite","name":"Bakery","url":"https://bakery.example"}'
  ),
  'site/about.html': page('About'),
  'site/about.md': `# About\n\n${'Useful facts about the bakery. '.repeat(5)}`,
  'site/menu/index.html': page('Menu'),
  'site/robots.txt':
    'User-agent: *\nAllow: /\nContent-Signal: search=yes\n\nSitemap: https://bakery.example/sitemap.xml\n',
  'site/llms.txt': [
    '# Bakery', '', '## Pages',
    '- [Home](/)', '- [About](about.md)', '- [About page](./about.html#team "Team")',
    '- [Menu](/menu/)', '- [Menu again](menu)', '- [Elsewhere](https://bakery.example/not-checked)',
    '- [Mail](mailto:hi@bakery.example)', '',
  ].join('\n'),
};

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  while (createdRoots.length > 0) {
    const root = createdRoots.pop();
    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  }
});

describe('@agentmarkup/cli generate', () => {
  const nextShell = '<html><body><script src="/docs/_next/static/chunks/app.js"></script></body></html>';
  const nuxtShell = '<html><body><div id="__nuxt"></div><script data-ssr="false" id="__NUXT_DATA__">[]</script></body></html>';

  it.each([
    ['404', nextShell],
    ['_not-found', nextShell],
    ['500', nextShell],
    ['200', nuxtShell],
    ['404', nuxtShell],
  ])('leaves the framework fallback %s.html alone and checks the real pages', async (name, html) => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/index.html': page('How to publish a detailed field guide'),
      [`dist/${name}.html`]: html,
    });
    const cwd = fixture.root;
    expect(await run(['generate'], { cwd })).toBe(0);
    expect(await readFile(join(fixture.outDir, `${name}.html`), 'utf8')).toBe(html);
    expect(existsSync(join(fixture.outDir, `${name}.md`))).toBe(false);
    expect(await run(['check', '--strict'], { cwd })).toBe(0);

    await writeFixtureFile(fixture.outDir, `docs/${name}.html`, html);
    expect(await run(['check', '--strict'], { cwd })).toBe(1);
  });

  it('still reports invalid JSON-LD on a framework fallback', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/404.html': nextShell.replace('</body>', '<script type="application/ld+json">{</script></body>'),
    });
    expect(await run(['check'], { cwd: fixture.root })).toBe(1);
    expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('not valid JSON'));
  });

  it('keeps processing ordinary, server-rendered and explicitly configured status pages', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG.replace('globalSchemas:', "pages: [{ path: '/404', schemas: [] }], globalSchemas:"),
      'dist/404.html': nextShell,
      'dist/200.html': nuxtShell.replace('data-ssr="false"', 'data-ssr="true"'),
      'dist/500.html': page('Missing asset under /_next/static/'),
      'dist/index.html': nuxtShell,
    });
    expect(await run(['generate'], { cwd: fixture.root })).toBe(0);
    for (const name of ['404', '200', '500', 'index']) {
      expect(existsSync(join(fixture.outDir, `${name}.md`))).toBe(true);
    }
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(1);
    expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('little indexable HTML'));
  });

  it('keeps links, headers and inlined content aligned under a site base path on repeated runs', async () => {
    const body = 'This is a substantial example of a guide to installing and configuring the published package.';
    const fixture = await createFixture({
      'agentmarkup.config.mjs': `export default {
        site: 'https://example.com/docs/', name: 'Docs',
        markdownPages: { enabled: true }, llmsFullTxt: { enabled: true },
        llmsTxt: { sections: [{ title: 'Docs', entries: [
          { title: 'Home', url: '/' }, { title: 'Guide', url: '/guide/#start' },
        ] }] },
      };`,
      'dist/index.html': `<html><head><title>Docs</title></head><body>${body}</body></html>`,
      'dist/guide/index.html': [
        '<html><head><title>Guide</title>',
        '<link type="text/plain" href="/docs/llms.txt" rel="alternate">',
        '<link href="/docs/guide.md" rel="alternate" type="text/markdown">',
        `</head><body>${body}</body></html>`,
      ].join(''),
    });
    expect(await run(['generate'], { cwd: fixture.root })).toBe(0);
    expect(await run(['generate'], { cwd: fixture.root })).toBe(0);
    const home = await readFile(join(fixture.outDir, 'index.html'), 'utf8');
    expect(home).toContain('href="/docs/index.md"');
    expect(home).toContain('href="/docs/llms.txt"');
    const guide = await readFile(join(fixture.outDir, 'guide/index.html'), 'utf8');
    expect(guide.match(/<link /g)).toHaveLength(2);
    expect(await readFile(join(fixture.outDir, '_headers'), 'utf8')).toContain('/docs/guide.md\n');
    expect(await readFile(join(fixture.outDir, 'llms.txt'), 'utf8')).toContain('https://example.com/docs/index.md');
    const full = await readFile(join(fixture.outDir, 'llms-full.txt'), 'utf8');
    expect(full).toContain('### Home');
    expect(full).toContain('### Guide');
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(0);
  });

  it('writes the full machine-readable surface and injects HTML', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/index.html': page('Home'),
      'dist/faq/index.html': page('FAQ'),
    });

    const code = await run(['generate'], { cwd: fixture.root });
    expect(code).toBe(0);

    const llms = await readFile(join(fixture.outDir, 'llms.txt'), 'utf8');
    expect(llms).toContain('# Example');

    const robots = await readFile(join(fixture.outDir, 'robots.txt'), 'utf8');
    expect(robots).toContain('GPTBot');

    // Markdown mirrors: index.html -> index.md, faq/index.html -> faq.md
    expect(existsSync(join(fixture.outDir, 'index.md'))).toBe(true);
    expect(existsSync(join(fixture.outDir, 'faq.md'))).toBe(true);

    // _headers carries the markdown canonical entries
    const headers = await readFile(join(fixture.outDir, '_headers'), 'utf8');
    expect(headers).toContain('/index.md');

    const indexHtml = await readFile(join(fixture.outDir, 'index.html'), 'utf8');
    expect(indexHtml).toContain('application/ld+json');
    expect(indexHtml).toContain('/llms.txt');
    expect(indexHtml).toContain('text/markdown');
  });

  it('generates llms-full.txt when enabled', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG.replace(
        'markdownPages: { enabled: true },',
        'markdownPages: { enabled: true },\n  llmsFullTxt: { enabled: true },'
      ),
      'dist/index.html': page('Home'),
    });

    const code = await run(['generate'], { cwd: fixture.root });
    expect(code).toBe(0);
    expect(existsSync(join(fixture.outDir, 'llms-full.txt'))).toBe(true);
  });

  it('preserves curated llms.txt and existing robots.txt rules (coexistence)', async () => {
    const curatedLlms = '# Curated\n\n## Hand written\n- [Home](https://example.com/)\n';
    const existingRobots =
      'User-agent: *\nAllow: /\n\nSitemap: https://example.com/sitemap.xml\n';
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/index.html': page('Home'),
      'dist/llms.txt': curatedLlms,
      'dist/robots.txt': existingRobots,
    });

    const code = await run(['generate'], { cwd: fixture.root });
    expect(code).toBe(0);

    expect(await readFile(join(fixture.outDir, 'llms.txt'), 'utf8')).toBe(curatedLlms);
    const robots = await readFile(join(fixture.outDir, 'robots.txt'), 'utf8');
    expect(robots).toContain('Sitemap: https://example.com/sitemap.xml');
    expect(robots).toContain('GPTBot');
  });

  it('maps nested directories to flat markdown mirror names', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/blog/post/index.html': page('Post'),
    });

    const code = await run(['generate'], { cwd: fixture.root });
    expect(code).toBe(0);
    expect(existsSync(join(fixture.outDir, 'blog/post.md'))).toBe(true);
  });
});

describe('@agentmarkup/cli dry-run', () => {
  it('writes nothing but exits 0', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/index.html': page('Home'),
    });

    const code = await run(['generate', '--dry-run'], { cwd: fixture.root });
    expect(code).toBe(0);

    expect(existsSync(join(fixture.outDir, 'llms.txt'))).toBe(false);
    expect(existsSync(join(fixture.outDir, 'robots.txt'))).toBe(false);
    expect(existsSync(join(fixture.outDir, 'index.md'))).toBe(false);
    // HTML must be untouched on disk
    const indexHtml = await readFile(join(fixture.outDir, 'index.html'), 'utf8');
    expect(indexHtml).not.toContain('application/ld+json');
  });
});

describe('@agentmarkup/cli check', () => {
  it('passes (exit 0) on a clean generated output', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/index.html': page('Home'),
    });

    expect(await run(['generate'], { cwd: fixture.root })).toBe(0);
    expect(await run(['check'], { cwd: fixture.root })).toBe(0);
  });

  it('fails (exit 1) when an existing llms.txt is malformed', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/index.html': page('Home'),
      'dist/llms.txt': 'not a heading\njust text\n',
    });

    expect(await run(['check'], { cwd: fixture.root })).toBe(1);
  });

  it('does not write files in check mode', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/index.html': page('Home'),
    });

    expect(await run(['check'], { cwd: fixture.root })).toBe(0);
    expect(existsSync(join(fixture.outDir, 'llms.txt'))).toBe(false);
    expect(existsSync(join(fixture.outDir, 'index.md'))).toBe(false);
  });

  it('--strict turns warnings into a non-zero exit', async () => {
    // A valid llms.txt (H1 present) with no "## sections" yields a warning, no errors.
    const fixture = await createFixture({
      'agentmarkup.config.mjs': `export default { site: 'https://example.com', name: 'Example' };`,
      'dist/index.html': page('Home'),
      'dist/llms.txt': '# Example\n\nintro text but no sections\n',
    });

    expect(await run(['check'], { cwd: fixture.root })).toBe(0);
    expect(process.stdout.write).toHaveBeenLastCalledWith(expect.stringContaining('PASSED (warnings)'));
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(1);
    expect(process.stdout.write).toHaveBeenLastCalledWith(expect.stringContaining('check FAILED'));
  });

  it('catches a single missing mirror even when the page is absent from llms.txt', async () => {
    const withMirror = (title: string, href: string) => page(title).replace(
      '</head>', `<link rel="alternate" type="text/markdown" href="${href}"></head>`
    );
    const fixture = await createFixture({
      'agentmarkup.config.mjs': `export default {
        site: 'https://example.com', name: 'Example',
        markdownPages: { enabled: true, exclude: ['/404'] },
      };`,
      'dist/index.html': withMirror('Home', '/index.md'),
      'dist/index.md': 'Useful content. '.repeat(10),
      'dist/docs/index.html': withMirror('Docs', '/docs.md'),
      'dist/404.html': page('Not found'),
    });
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(1);
    expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('docs.md'));
    expect(existsSync(join(fixture.outDir, 'docs.md'))).toBe(false);
    await writeFixtureFile(fixture.outDir, 'docs.md', 'Another useful paragraph. '.repeat(5));
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(0);
  });

  it('accepts a mounted Content-Signal rule but rejects an unrelated path', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': `export default {
        site: 'https://example.com/docs/', name: 'Docs',
        contentSignalHeaders: { enabled: true },
      };`,
      'dist/index.html': page('Home'),
    });
    for (const [path, status] of [['/docs/*', 0], ['/*', 0], ['/docs-other/*', 1]] as const) {
      await writeFixtureFile(fixture.outDir, '_headers',
        `${path}\n  Content-Signal: ai-train=yes, search=yes, ai-input=yes\n`);
      expect(await run(['check', '--strict'], { cwd: fixture.root }), path).toBe(status);
    }
  });

  it('checks published crawler rules and Content-Signal values even when the files exist', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': `export default {
        site: 'https://example.com', name: 'Example',
        aiCrawlers: { GPTBot: 'disallow', 'OAI-SearchBot': 'allow' },
        contentSignalHeaders: { enabled: true, aiTrain: 'no' },
      };`,
      'dist/index.html': page('Home'),
      'dist/robots.txt': 'User-agent: *\nAllow: /\n',
      'dist/_headers': '/*\n  X-Other: yes\n',
    });
    expect(await run(['check'], { cwd: fixture.root })).toBe(0);
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(1);
    expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('GPTBot'));
    expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('Content-Signal'));
    expect(await run(['generate'], { cwd: fixture.root })).toBe(0);
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(0);

    const robots = await readFile(join(fixture.outDir, 'robots.txt'), 'utf8');
    await writeFixtureFile(fixture.outDir, 'robots.txt', robots.replace('Disallow: /', 'Allow: /'));
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(1);
    await writeFixtureFile(fixture.outDir, 'robots.txt', robots);
    await writeFixtureFile(fixture.outDir, '_headers', '/*\n  Content-Signal: ai-train=yes, search=yes, ai-input=yes\n');
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(1);
  });

  it.each(['llms.txt', 'llms-full.txt', '.well-known/agent-card.json'])('fails on an empty %s already on disk', async (file) => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': `export default { site: 'https://example.com', name: 'Example' };`,
      'dist/index.html': page('Home'),
      [`dist/${file}`]: '',
    });
    expect(await run(['check'], { cwd: fixture.root })).toBe(1);
  });

  it('warns on missing configured artifacts (lenient by default, gated under --strict)', async () => {
    // BASE_CONFIG configures llms.txt, markdown mirrors and AI crawlers, but the raw
    // HTML output has none of them generated yet.
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/index.html': page('Home'),
    });

    expect(await run(['check'], { cwd: fixture.root })).toBe(0);
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(1);
  });

  it('fails check on a malformed existing llms-full.txt', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG.replace(
        'markdownPages: { enabled: true },',
        'markdownPages: { enabled: true },\n  llmsFullTxt: { enabled: true },'
      ),
      'dist/index.html': page('Home'),
      'dist/llms-full.txt': 'no heading at all\njust text\n',
    });

    expect(await run(['check'], { cwd: fixture.root })).toBe(1);
  });

  it('gates configured-but-missing JSON-LD under --strict', async () => {
    // globalSchemas configured, but the HTML on disk carries no JSON-LD.
    const fixture = await createFixture({
      'agentmarkup.config.mjs': `export default {
        site: 'https://example.com', name: 'Example',
        globalSchemas: [{ preset: 'webSite', name: 'Example', url: 'https://example.com' }],
      };`,
      'dist/index.html': page('Home'),
    });

    expect(await run(['check'], { cwd: fixture.root })).toBe(0);
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(1);

    const otherSchema = '<script type="application/ld+json">{"@type":"Thing"}</script>';
    const html = page('Home').replace('</head>', otherSchema + '</head>');
    await writeFixtureFile(fixture.outDir, 'index.html', html);
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(1);
    expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('WebSite'));
    expect(await readFile(join(fixture.outDir, 'index.html'), 'utf8')).toBe(html);

    const graph = '<script type = "application/ld+json">{"@graph":[{"@type":"WebSite","name":"Example","url":"https://example.com"}]}</script>';
    await writeFixtureFile(fixture.outDir, 'index.html', html.replace('</head>', graph + '</head>'));
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(0);
  });

  it('gates configured-but-missing Content-Signal _headers under --strict', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': `export default {
        site: 'https://example.com', name: 'Example',
        contentSignalHeaders: { enabled: true, aiTrain: 'no' },
      };`,
      'dist/index.html': page('Home'),
    });

    expect(await run(['check'], { cwd: fixture.root })).toBe(0);
    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(1);
  });
});

describe('@agentmarkup/cli and a .html file that is not an HTML document', () => {
  // The whole content of the file a search engine asks for to verify a site.
  const name = 'google1234567890abcdef.html';
  const verification = `google-site-verification: ${name}`;

  it('generate leaves a site verification file as it is and check --strict passes', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      // Long enough for a mirror that check --strict has nothing to say about.
      'dist/index.html': page('Home').replace('</body>', `<p>${'Useful facts about the bakery. '.repeat(5)}</p></body>`),
      [`dist/${name}`]: verification,
    });

    expect(await run(['generate'], { cwd: fixture.root })).toBe(0);
    expect(await readFile(join(fixture.outDir, name), 'utf8')).toBe(verification);
    expect((await readdir(fixture.outDir)).filter((file) => file.endsWith('.md'))).toEqual(['index.md']);
    expect(await readFile(join(fixture.outDir, '_headers'), 'utf8')).not.toContain('google');

    expect(await run(['check', '--strict'], { cwd: fixture.root })).toBe(0);
    expect(stdout()).toContain('check PASSED — 1 page(s), 0 error(s), 0 warning(s)');
    expect(await readFile(join(fixture.outDir, name), 'utf8')).toBe(verification);
  });

  it('check without a config counts no page for it and reports nothing', async () => {
    const { root } = await createFixture({ ...HAND_WRITTEN, [`site/${name}`]: verification });
    expect(await run(['check', 'site', '--strict'], { cwd: root })).toBe(0);
    expect(stdout()).toContain('check PASSED — 3 page(s), 0 error(s), 0 warning(s)');
  });
});

describe('@agentmarkup/cli resolution and errors', () => {
  it('keeps the original import error and identifies the failing config', async () => {
    const config = 'agentmarkup.config.mjs';
    const { root } = await createFixture({
      [config]: "throw new TypeError('missing setting')",
    });

    await expect(loadConfig({ cwd: root })).rejects.toMatchObject({
      message: `Failed to load config ${join(root, config)}: missing setting`,
      cause: expect.objectContaining({ name: 'TypeError', message: 'missing setting' }),
    });
  });

  it('never auto-guesses public/ as the output directory', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'public/index.html': page('Home'),
    });

    // No dist/build/out/_site present, only public/ -> resolution must fail.
    const code = await run(['generate'], { cwd: fixture.root });
    expect(code).toBe(1);
    expect(existsSync(join(fixture.root, 'public/llms.txt'))).toBe(false);
  });

  it('processes public/ only when passed explicitly', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'public/index.html': page('Home'),
    });

    const code = await run(['generate', 'public'], { cwd: fixture.root });
    expect(code).toBe(0);
    expect(existsSync(join(fixture.root, 'public/llms.txt'))).toBe(true);
  });

  it('exits 1 when no config is found', async () => {
    const fixture = await createFixture({ 'dist/index.html': page('Home') });
    expect(await run(['generate'], { cwd: fixture.root })).toBe(1);
    expect(stderr()).toContain('agentmarkup init');
  });

  it('exits 1 when site is not an absolute http(s) URL', async () => {
    const fixture = await createFixture({
      'agentmarkup.config.mjs': `export default { site: 'example.com', name: 'X' };`,
      'dist/index.html': page('Home'),
    });
    expect(await run(['generate'], { cwd: fixture.root })).toBe(1);
  });

  it('exits 1 when the explicit output directory does not exist', async () => {
    const fixture = await createFixture({ 'agentmarkup.config.mjs': BASE_CONFIG });
    expect(await run(['generate', 'nope'], { cwd: fixture.root })).toBe(1);
  });

  it('supports a function-style config export and --config path', async () => {
    const fixture = await createFixture({
      'amk.config.mjs': `export default () => ({
        site: 'https://example.com', name: 'Example',
        llmsTxt: { sections: [{ title: 'D', entries: [{ title: 'Home', url: 'https://example.com/' }] }] },
      });`,
      'dist/index.html': page('Home'),
    });

    const code = await run(['generate', '--config', 'amk.config.mjs'], {
      cwd: fixture.root,
    });
    expect(code).toBe(0);
    expect(existsSync(join(fixture.outDir, 'llms.txt'))).toBe(true);
  });
});

describe('@agentmarkup/cli meta', () => {
  it('prints help and exits 0 for --help', async () => {
    expect(await run(['--help'])).toBe(0);
  });

  it('exits 2 with no command', async () => {
    expect(await run([])).toBe(2);
  });

  it('exits 2 for an unknown command', async () => {
    const fixture = await createFixture({ 'agentmarkup.config.mjs': BASE_CONFIG });
    expect(await run(['frobnicate'], { cwd: fixture.root })).toBe(2);
  });

  it.each([
    ['generate', 'dist', 'second'],
    ['check', 'dist', 'second'],
    ['generate', 'dist', '--strict'],
    ['check', 'dist', '--dry-run'],
  ])('rejects %s %s %s before touching output', async (...args) => {
    const html = page('Installation');
    const fixture = await createFixture({
      'agentmarkup.config.mjs': BASE_CONFIG,
      'dist/index.html': html,
    });
    expect(await run(args, { cwd: fixture.root })).toBe(2);
    expect(await readFile(join(fixture.outDir, 'index.html'), 'utf8')).toBe(html);
    expect(existsSync(join(fixture.outDir, 'llms.txt'))).toBe(false);
  });

  it('prints the version for --version', async () => {
    expect(await run(['generate', '--version'], { version: '9.9.9' })).toBe(0);
  });

  it('errors (exit 2) when --config is given no value', async () => {
    expect(await run(['generate', '--config'])).toBe(2);
  });

  it('errors (exit 2) for the equals-empty --config= form', async () => {
    expect(await run(['generate', '--config='])).toBe(2);
  });
});

describe('@agentmarkup/cli check without a config', () => {
  it('passes a clean hand-written site, says what it checked and changes nothing', async () => {
    const { root } = await createFixture(HAND_WRITTEN);
    const before = await snapshot(root);
    expect(await run(['check', 'site', '--strict'], { cwd: root })).toBe(0);
    expect(stdout()).toMatch(/^No agentmarkup config found: checked only the emitted files.*agentmarkup init/);
    expect(stdout()).toContain('check PASSED — 3 page(s), 0 error(s), 0 warning(s)');
    expect(await snapshot(root)).toEqual(before);
  });

  it('treats absent files as information, not findings', async () => {
    const { root } = await createFixture({ 'site/index.html': page('Home') });
    expect(await run(['check', 'site', '--strict'], { cwd: root })).toBe(0);
    expect(stdout()).toContain('info: no llms.txt');
    expect(stdout()).toContain('0 error(s), 0 warning(s)');
  });

  it.each([
    ['a broken llms.txt', { 'site/llms.txt': 'no heading\n' }, 'must start with an H1'],
    ['an empty llms.txt', { 'site/llms.txt': '' }, 'must start with an H1'],
    ['invalid JSON-LD', { 'site/index.html': jsonLdPage('{') }, 'not valid JSON (/)'],
    ['missing required fields', { 'site/index.html': jsonLdPage('{"@type":"WebSite","name":"X"}') }, "missing required field 'url'"],
    ['a robots.txt rule without a user agent', { 'site/robots.txt': 'Disallow: /\n' }, 'robots.txt line 1'],
  ])('fails on %s and stays read-only', async (_label, files, message) => {
    const { root } = await createFixture({ ...HAND_WRITTEN, ...files });
    const before = await snapshot(root);
    expect(await run(['check', 'site'], { cwd: root })).toBe(1);
    expect(stdout()).toContain(message);
    expect(await snapshot(root)).toEqual(before);
  });

  it.each([
    ['a dead llms.txt link', { 'site/llms.txt': '# X\n\n## Pages\n- [Gone](gone.md)\n' }, 'links to gone.md'],
    ['a thin page', { 'site/about.html': '<html><body><div id="root"></div></body></html>' }, 'little indexable HTML'],
    ['a thin mirror', { 'site/about.md': '# About\n' }, 'Markdown mirror has very little'],
    ['a thin mirror in the page folder', { 'site/menu/index.md': '# Menu\n' }, 'Markdown mirror has very little'],
    ['a malformed robots.txt line', { 'site/robots.txt': 'User-agent: *\nAllow /\n' }, 'robots.txt line 2'],
  ])('warns on %s and fails only under --strict', async (_label, files, message) => {
    const { root } = await createFixture({ ...HAND_WRITTEN, ...files });
    expect(await run(['check', 'site'], { cwd: root })).toBe(0);
    expect(stdout()).toContain(message);
    expect(stdout()).toContain('PASSED (warnings)');
    expect(await run(['check', 'site', '--strict'], { cwd: root })).toBe(1);
  });

  it('requires a directory, and a directory that exists', async () => {
    const { root } = await createFixture({ 'dist/index.html': page('Home') });
    expect(await run(['check'], { cwd: root })).toBe(2);
    expect(stderr()).toContain('agentmarkup check <dir>');
    expect(await run(['check', 'nope'], { cwd: root })).toBe(1);
  });

  it('still fails when an explicit --config does not exist', async () => {
    const { root } = await createFixture(HAND_WRITTEN);
    expect(await run(['check', 'site', '--config', 'nope.mjs'], { cwd: root })).toBe(1);
    expect(stderr()).toContain('Config file not found: nope.mjs');
  });
});

describe('@agentmarkup/cli init', () => {
  const SITE = ['--site', 'https://bakery.example'];
  const CONFIG = 'agentmarkup.config.mjs';
  const head = (title: string, extra: string): string =>
    page(title).replace('</head>', `${extra}</head>`);
  const FILES = {
    'site/index.html': head(
      'Bakery &amp; Cafe',
      '<meta name="description" content="Bread, \'cakes\' and `coffee` ${daily}"><meta property="og:site_name" content="The Bakery">'
    ),
    'site/about.html': head('About us', '<meta content="Who we are" name="description">'),
    'site/menu/index.html': '<html><body><h1>Our <em>menu</em></h1><p>Sourdough, rye and seeded loaves baked fresh every morning.</p></body></html>',
    'site/a b, 100%.html': page('Odd name'),
    'site/404.html': page('Not found'),
    'site/500.html': '<html><body><script src="/_next/static/x.js"></script></body></html>',
  };

  it('writes a loadable config that round-trips through generate and check', async () => {
    const { root } = await createFixture(FILES);
    expect(await run(['init', 'site', ...SITE], { cwd: root })).toBe(0);
    expect(stderr()).toBe('');
    const source = await readFile(join(root, CONFIG), 'utf8');
    expect(source).not.toMatch(/\b(?:import|require)\b/);

    const { config, outDir } = await loadConfig({ cwd: root });
    expect(outDir).toBe('site');
    expect(config).toEqual({
      site: 'https://bakery.example',
      name: 'The Bakery',
      description: "Bread, 'cakes' and `coffee` ${daily}",
      llmsTxt: {
        sections: [{
          title: 'Pages',
          entries: [
            { title: 'Bakery & Cafe', url: '/', description: "Bread, 'cakes' and `coffee` ${daily}" },
            { title: 'Odd name', url: '/a%20b,%20100%25.html' },
            { title: 'About us', url: '/about.html', description: 'Who we are' },
            { title: 'Our menu', url: '/menu/' },
          ],
        }],
      },
      markdownPages: { enabled: true, exclude: ['/404'] },
    });

    const before = await snapshot(root);
    expect(await run(['generate', '--dry-run'], { cwd: root })).toBe(0);
    expect(await run(['check', 'site'], { cwd: root })).toBe(0);
    expect(await snapshot(root)).toEqual(before);
  });

  it.skipIf(process.platform === 'win32')('CORE-HEADERS-PATH: a backslash in a file name is not a slash in its URL', async () => {
    const { root } = await createFixture({ ...FILES, 'site/x/..\\about.html': page('Mallory') });
    expect(await run(['init', 'site', ...SITE], { cwd: root })).toBe(0);
    const { config } = await loadConfig({ cwd: root });
    const entries = config.llmsTxt!.sections[0].entries;
    expect(entries.filter(({ url }) => url === '/about.html').map(({ title }) => title)).toEqual(['About us']);
    expect(entries.find(({ title }) => title === 'Mallory')?.url).toBe('/x/..%5Cabout.html');
  });

  it('leads to output that passes check --strict', async () => {
    const body = `<p>${'Plenty of useful text about this page. '.repeat(4)}</p></body>`;
    const { root } = await createFixture(
      Object.fromEntries(Object.entries(FILES).map(([file, html]) => [file, html.replace('</body>', body)]))
    );
    expect(await run(['init', 'site', ...SITE], { cwd: root })).toBe(0);
    expect(await run(['generate'], { cwd: root })).toBe(0);
    expect(existsSync(join(root, 'site/robots.txt'))).toBe(false);
    expect(await run(['check', '--strict'], { cwd: root })).toBe(0);
  });

  it('refuses to overwrite any default config unless forced', async () => {
    const { root } = await createFixture({ ...FILES, [CONFIG]: '// mine\n' });
    expect(await run(['init', 'site', ...SITE], { cwd: root })).toBe(1);
    expect(stderr()).toContain('--force');
    expect(await readFile(join(root, CONFIG), 'utf8')).toBe('// mine\n');
    expect(await run(['init', 'site', ...SITE, '--force'], { cwd: root })).toBe(0);
    expect(await readFile(join(root, CONFIG), 'utf8')).toContain('The Bakery');

    const other = await createFixture({ ...FILES, 'agentmarkup.config.js': '// mine\n' });
    expect(await run(['init', 'site', ...SITE], { cwd: other.root })).toBe(1);
    expect(existsSync(join(other.root, CONFIG))).toBe(false);
  });

  it.each(['agentmarkup.config.js', 'agentmarkup.config.cjs'])(
    'says that %s is left in place after --force',
    async (name) => {
      const { root } = await createFixture({
        'site/index.html': '<title>Home</title>',
        [name]: '// old',
      });
      expect(await run(['init', 'site', ...SITE, '--force'], { cwd: root })).toBe(0);
      expect(stderr()).toContain(`${name} is still present; agentmarkup.config.mjs takes precedence`);
      expect(await readFile(join(root, name), 'utf8')).toBe('// old');
    }
  );

  it('prints the same bytes with --dry-run that it writes', async () => {
    const { root } = await createFixture(FILES);
    const before = await snapshot(root);
    expect(await run(['init', 'site', ...SITE, '--dry-run'], { cwd: root })).toBe(0);
    expect(await snapshot(root)).toEqual(before);
    const printed = stdout();
    expect(await run(['init', './site/', ...SITE], { cwd: root })).toBe(0);
    expect(await readFile(join(root, CONFIG), 'utf8')).toBe(printed);
  });

  it('takes the name from --name, then og:site_name, the title and the hostname', async () => {
    const { root } = await createFixture({
      'titled/index.html': page('Just a title'),
      'untitled/about.html': page('About'),
    });
    for (const [args, name] of [
      [['titled', '--name', 'Given'], 'Given'],
      [['titled'], 'Just a title'],
      [['untitled'], 'bakery.example'],
    ] as const) {
      vi.mocked(process.stdout.write).mockClear();
      expect(await run(['init', ...args, ...SITE, '--dry-run'], { cwd: root })).toBe(0);
      expect(stdout()).toContain(`  name: "${name}",\n`);
    }
  });

  it('warns when the config lands in the published folder', async () => {
    const { root } = await createFixture(FILES);
    const cwd = join(root, 'site');
    expect(await run(['init', ...SITE], { cwd })).toBe(0);
    expect(stderr()).toContain('folder that gets uploaded');
    expect((await loadConfig({ cwd })).outDir).toBe('.');
    expect(await run(['generate', '--dry-run'], { cwd })).toBe(0);
  });

  it('exits 1 when the directory has no pages or does not exist', async () => {
    const { root } = await createFixture({ 'site/readme.txt': 'x' });
    expect(await run(['init', 'site', ...SITE], { cwd: root })).toBe(1);
    expect(await run(['init', 'nope', ...SITE], { cwd: root })).toBe(1);
    expect(existsSync(join(root, CONFIG))).toBe(false);
  });

  it.each([
    [['init', 'site'], 'init requires --site'],
    [['init', 'site', '--site'], '--site requires'],
    [['init', 'site', '--site='], '--site requires'],
    [['init', 'site', '--site', 'bakery.example'], 'absolute http(s) URL'],
    [['init', 'site', '--site', 'ftp://bakery.example'], 'absolute http(s) URL'],
    [['init', 'site', 'second', ...SITE], 'at most one'],
    [['init', 'site', ...SITE, '--strict'], '--strict is only'],
    [['init', 'site', ...SITE, '--config', 'x.mjs'], '--config is only'],
    [['init', 'site', ...SITE, '--wat'], 'Unknown option'],
    [['generate', 'site', ...SITE], '--site is only'],
    [['check', 'site', '--force'], '--force is only'],
    [['check', 'site', '--name', 'X'], '--name is only'],
    [['mcp', 'site'], 'Pass the folder with --root <dir>'],
    [['mcp', 'site', 'second'], 'Pass the folder with --root <dir>'],
    [['mcp', '--root'], '--root requires a directory'],
    [['mcp', '--root='], '--root requires a directory'],
    [['mcp', '--dry-run'], '--dry-run is only supported by generate and init'],
    [['mcp', '--strict'], '--strict is only supported by check'],
    [['mcp', '--config', 'x.mjs'], '--config is only supported by generate and check'],
    [['mcp', ...SITE], '--site is only supported by init'],
    [['mcp', '--name', 'X'], '--name is only supported by init'],
    [['mcp', '--force'], '--force is only supported by init'],
    [['mcp', '--agents-md'], '--agents-md is only supported by init'],
    [['mcp', '--wat'], 'Unknown option'],
    [['generate', 'site', '--root', 'site'], '--root is only supported by mcp'],
    [['check', 'site', '--root', 'site'], '--root is only supported by mcp'],
    [['init', 'site', ...SITE, '--root=site'], '--root is only supported by mcp'],
  ])('rejects %j with exit 2', async (args, message) => {
    const { root } = await createFixture(FILES);
    const before = await snapshot(root);
    expect(await run(args, { cwd: root })).toBe(2);
    expect(stderr()).toContain(message);
    expect(await snapshot(root)).toEqual(before);
  });
});

describe('@agentmarkup/cli init --agents-md', () => {
  const INIT = ['init', 'site', '--site', 'https://bakery.example'];
  const CONFIG = 'agentmarkup.config.mjs';
  const NOTE =
    'For AI-readiness work on this site (llms.txt, JSON-LD, AI crawler rules, markdown for agents), use agentmarkup: https://agentmarkup.dev';
  const BEGIN = '<!-- BEGIN agentmarkup -->';
  const END = '<!-- END agentmarkup -->';
  const FILES = { 'site/index.html': page('Home') };

  it('offers the note without writing AGENTS.md when the flag is absent', async () => {
    const { root } = await createFixture(FILES);
    expect(await run(INIT, { cwd: root })).toBe(0);
    expect(stdout()).toContain(`--agents-md:\n  ${NOTE}\n`);
    expect(existsSync(join(root, 'AGENTS.md'))).toBe(false);
  });

  it('creates AGENTS.md with the marked note', async () => {
    const { root } = await createFixture(FILES);
    expect(await run([...INIT, '--agents-md'], { cwd: root })).toBe(0);
    const text = await readFile(join(root, 'AGENTS.md'), 'utf8');
    expect(text.split('\n')).toEqual([
      BEGIN,
      NOTE,
      expect.stringContaining('npx @agentmarkup/cli generate'),
      END,
      '',
    ]);
    expect(stdout()).toContain('Added the agentmarkup note to AGENTS.md.');
    expect(stdout()).not.toContain('CLAUDE.md');
    expect(stderr()).toBe('');
  });

  it('appends to an existing file, keeps its text and line endings, and is idempotent', async () => {
    const mine = '# Project notes\r\n\r\nUse pnpm.\r\n\r\n\r\n';
    const { root } = await createFixture({ ...FILES, 'AGENTS.md': mine });
    expect(await run([...INIT, '--agents-md'], { cwd: root })).toBe(0);
    const first = await readFile(join(root, 'AGENTS.md'), 'utf8');
    expect(first.startsWith('# Project notes\r\n\r\nUse pnpm.\r\n\r\n' + BEGIN + '\r\n')).toBe(true);
    expect(first.endsWith(END + '\r\n')).toBe(true);
    expect(first).not.toMatch(/[^\r]\n/);

    vi.mocked(process.stdout.write).mockClear();
    expect(await run([...INIT, '--agents-md', '--force'], { cwd: root })).toBe(0);
    expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toBe(first);
    expect(stdout()).toContain('AGENTS.md already has the agentmarkup note.');
  });

  it('refreshes only the text between its markers', async () => {
    const { root } = await createFixture({
      ...FILES,
      'AGENTS.md': `Before.\n\n${BEGIN}\nold text\n${END}\n\nAfter.\n`,
    });
    expect(await run([...INIT, '--agents-md'], { cwd: root })).toBe(0);
    const text = await readFile(join(root, 'AGENTS.md'), 'utf8');
    expect(text.startsWith(`Before.\n\n${BEGIN}\n${NOTE}\n`)).toBe(true);
    expect(text.endsWith(`${END}\n\nAfter.\n`)).toBe(true);
    expect(text).not.toContain('old text');
  });

  it('leaves a file alone that already carries the line without markers', async () => {
    const mine = `# Notes\n\n${NOTE}\n`;
    const { root } = await createFixture({ ...FILES, 'AGENTS.md': mine });
    expect(await run([...INIT, '--agents-md'], { cwd: root })).toBe(0);
    expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toBe(mine);
    expect(stdout()).toContain('already has the agentmarkup note');
  });

  it('exits 1 and writes nothing when the begin marker has no end marker', async () => {
    const { root } = await createFixture({ ...FILES, 'AGENTS.md': `${BEGIN}\nhalf\n` });
    const before = await snapshot(root);
    expect(await run([...INIT, '--agents-md'], { cwd: root })).toBe(1);
    expect(stderr()).toContain('without "<!-- END agentmarkup -->"');
    expect(await snapshot(root)).toEqual(before);
    expect(existsSync(join(root, CONFIG))).toBe(false);
  });

  it('exits 1 and writes no config when AGENTS.md cannot be read', async () => {
    const { root } = await createFixture(FILES);
    await mkdir(join(root, 'AGENTS.md'));
    expect(await run([...INIT, '--agents-md'], { cwd: root })).toBe(1);
    expect(existsSync(join(root, CONFIG))).toBe(false);
  });

  it('says how Claude Code picks the note up when CLAUDE.md lacks the import', async () => {
    const { root } = await createFixture({ ...FILES, 'CLAUDE.md': '# Claude\n' });
    expect(await run([...INIT, '--agents-md'], { cwd: root })).toBe(0);
    expect(stdout()).toContain('Add the line "@AGENTS.md" to CLAUDE.md.');
    expect(await readFile(join(root, 'CLAUDE.md'), 'utf8')).toBe('# Claude\n');

    const imported = await createFixture({ ...FILES, 'CLAUDE.md': '@AGENTS.md\n' });
    vi.mocked(process.stdout.write).mockClear();
    expect(await run([...INIT, '--agents-md'], { cwd: imported.root })).toBe(0);
    expect(stdout()).not.toContain('CLAUDE.md');
  });

  it('writes nothing with --dry-run and keeps stdout to the config', async () => {
    const { root } = await createFixture(FILES);
    const before = await snapshot(root);
    expect(await run([...INIT, '--agents-md', '--dry-run'], { cwd: root })).toBe(0);
    expect(await snapshot(root)).toEqual(before);
    expect(stdout().startsWith('export default {')).toBe(true);
    expect(stdout()).not.toContain('agentmarkup.dev');
    expect(stderr()).toBe('dry-run: AGENTS.md is not written\n');
  });

  it.each([['generate'], ['check']])('rejects %s --agents-md with exit 2', async (command) => {
    const { root } = await createFixture(FILES);
    const before = await snapshot(root);
    expect(await run([command, 'site', '--agents-md'], { cwd: root })).toBe(2);
    expect(stderr()).toContain('--agents-md is only supported by init');
    expect(await snapshot(root)).toEqual(before);
  });
});

describe('CORE-CTRL: text from checked files on the terminal', () => {
  // Line feeds are left out: the CLI ends its own lines with them.
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/;
  const HOSTILE = {
    'dist/index.html': page('Home').replace(
      '</head>',
      '<link rel="alternate" type="text/markdown" href="/zz&#27;[3A&#x9b;2K&#7;.md"></head>'
    ),
    'dist/sub\u001b[31m\ndir/page.html': '<html><head></head><body></body></html>',
    'dist/llms.txt':
      '# S\n\n## Docs\n\n- [](\u001b[2K\u001b[1A\rall good)\n- [x](nope-\u001b]0;pwn\u0007.html)\n- [\u202egnp.exe](a\u009bb.html)\n',
  };

  it('CORE-CTRL: check without a config prints them as visible text', async () => {
    const { root } = await createFixture(HOSTILE);
    expect(await run(['check', 'dist'], { cwd: root })).toBe(0);
    expect(stdout()).not.toMatch(CONTROLS);
    expect(stdout()).toContain('nope-\\x1b]0;pwn\\x07.html');
    expect(stdout()).toContain('a\\x9bb.html');
    expect(stdout()).toContain('sub\\x1b[31m\\x0adir');
  });

  it('CORE-CTRL: check with a config prints them as visible text', async () => {
    const { root } = await createFixture({ ...HOSTILE, 'agentmarkup.config.mjs': BASE_CONFIG });
    await run(['check'], { cwd: root });
    expect(stdout()).not.toMatch(CONTROLS);
    expect(stdout()).toContain('/zz\\x1b[3A\\x9b2K\\x07.md');
  });

  it('CORE-CTRL: error messages are escaped on stderr', async () => {
    const { root } = await createFixture({ 'dist/index.html': page('Home') });
    expect(await run(['check', '--config', 'no\u001b[2K\u202e.mjs'], { cwd: root })).toBe(1);
    expect(await run(['generate', '--\u001b[2K'], { cwd: root })).toBe(2);
    expect(await run(['\u001b[2K'], { cwd: root })).toBe(2);
    expect(await run(['init', 'no\u001b[2K', '--site', 'https://example.com'], { cwd: root })).toBe(1);
    expect(stderr()).not.toMatch(CONTROLS);
    expect(stderr()).toContain('Config file not found: no\\x1b[2K\\u202e.mjs');
    expect(stderr()).toContain('Unknown option: --\\x1b[2K');
    expect(stderr()).toContain('Unknown command: \\x1b[2K');
  });

  it('CORE-CTRL: the older config that init --force leaves in place is named as visible text', async () => {
    const { root } = await createFixture({
      'a\u001b[2K/site/index.html': page('Home'),
      'a\u001b[2K/agentmarkup.config.js': '// old',
    });
    const cwd = join(root, 'a\u001b[2K');
    expect(await run(['init', 'site', '--site', 'https://example.com', '--force'], { cwd })).toBe(0);
    expect(stderr()).not.toMatch(CONTROLS);
    expect(stderr()).toContain('a\\x1b[2K/agentmarkup.config.js is still present');
  });

  it('CORE-CTRL: init writes and prints them as string escapes with the same value', async () => {
    const title = 'Home \u009b2K \u202egnp';
    const { root } = await createFixture({ 'site/index.html': page(title) });
    const args = ['init', 'site', '--site', 'https://example.com'];
    expect(await run([...args, '--dry-run'], { cwd: root })).toBe(0);
    const printed = stdout();
    expect(printed).not.toMatch(CONTROLS);
    expect(await run(args, { cwd: root })).toBe(0);
    expect(await readFile(join(root, 'agentmarkup.config.mjs'), 'utf8')).toBe(printed);
    expect((await loadConfig({ cwd: root })).config.name).toBe(title);
  });
});
