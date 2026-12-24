import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
