import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkStaticOutputWithoutConfig, listStaticPages, processStaticOutput } from '../src/node.js';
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
});
