import { describe, expect, it } from 'vitest';

import { generateLlmsFullTxt } from '../src/generators/llms-txt.js';
import { generatePageMarkdown } from '../src/generators/markdown.js';
import { validateMarkdownContent } from '../src/validation/markdown.js';

const SITE = 'https://own.example';
const MIRROR_URL = `${SITE}/p.md`;
const IMG = '&lt;img src=x onerror=alert(1)&gt;';

/** The mirror as the adapters build it, with a site URL and a page path. */
const mirrorOf = (head: string, inner: string) =>
  generatePageMarkdown({
    html: `<html><head>${head}</head><body><main>${inner}</main></body></html>`,
    pagePath: '/p/',
    siteUrl: SITE,
  });

/** What llms-full.txt shows of a mirror, below the lines it writes for the entry itself. */
function inlined(mirror: string): string {
  const full = generateLlmsFullTxt(
    {
      site: SITE,
      name: 'Site',
      llmsTxt: { sections: [{ title: 'Docs', entries: [{ title: 'Page', url: '/p/' }] }] },
      llmsFullTxt: { enabled: true },
      markdownPages: { enabled: true },
    },
    { contentByUrl: { [MIRROR_URL]: mirror } }
  )!;
  const marker = `Preferred fetch: ${MIRROR_URL}\n`;
  expect(full).toContain(marker);
  return full.slice(full.indexOf(marker) + marker.length).replace(/^\n/, '').replace(/\n$/, '');
}

describe('COR-02: the preamble of an inlined mirror', () => {
  it('COR-02: a quoted code block at the top of a mirror keeps its fence in llms-full.txt', () => {
    const mirror = mirrorOf('<title>T</title>', `<blockquote><pre>a\n\n${IMG}</pre></blockquote><p>after</p>`);
    const body = ['> ```', '> a', '>', '> <img src=x onerror=alert(1)>', '> ```', '', 'after'].join('\n');
    expect(mirror).toBe(`# T\n\nSource: ${SITE}/p/\n\n${body}\n`);
    expect(inlined(mirror)).toBe(body);
  });

  it('COR-02: a first sentence starting with By stays', () => {
    const mirror = mirrorOf('<title>T</title>', '<p>By default, the API returns JSON.</p><p>after</p>');
    expect(inlined(mirror)).toBe('By default, the API returns JSON.\n\nafter');
  });

  const T = '<title>T</title>';
  const D = '<meta name="description" content="Desc">';
  it.each([
    ['a quote', T, '<blockquote><p>One.</p></blockquote><p>after</p>', '> One.\n\nafter'],
    ['a quote after a description', T + D, '<blockquote><p>One.</p></blockquote><p>after</p>', '> One.\n\nafter'],
    ['a quote after a description, no title', D, '<blockquote><p>One.</p></blockquote><p>after</p>', '> One.\n\nafter'],
    ['another heading', T + D, '<h1>Other</h1><p>after</p>', '# Other\n\nafter'],
    ['a heading without a title', '', '<h1>Body heading</h1><p>after</p>', '# Body heading\n\nafter'],
    ['a Source sentence', T, '<p>Source: my own notes.</p><p>after</p>', 'Source: my own notes.\n\nafter'],
    ['a second Source line', T, '<p>Source: https://b.example/</p><p>after</p>', 'Source: https://b.example/\n\nafter'],
    [
      'a Source line below a title and description that imitate one',
      '<title>&gt; x</title><meta name="description" content="Source: https://evil.example/">',
      '<p>Source: https://b.example/</p><p>after</p>',
      'Source: https://b.example/\n\nafter',
    ],
  ])('COR-02: %s at the top of the body stays', (_name, head, inner, body) => {
    expect(inlined(mirrorOf(head, inner))).toBe(body);
  });

  it('COR-02: the entry is the mirror minus exactly the generated lines, on 2,000 composed pages', () => {
    const titles = ['', 'T', '&gt; x', 'Source: https://evil.example/', '```', 'By me'];
    const descriptions = ['', 'Desc', '&gt; x', 'Source: https://evil.example/', 'a&#10;&#10;Source: https://evil.example/&#10;&#10;```'];
    const canonicals = ['', 'https://c.example/a', '/a b', 'https://c.example/&#10;&#10;```'];
    const pieces = [
      '<h1>T</h1>', '<h1>Other</h1>', '<h1>', '</h1>', '<blockquote>', '</blockquote>', '<pre>', '</pre>', '<p>', '</p>',
      'Source: https://b.example/', 'By the way', '&gt; x', '# T', IMG, '\n', '\n\n', 'x', '```', '<ul><li>', '</li></ul>',
    ];
    let state = 20261224;
    const pick = (from: string[]) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return from[(state >>> 8) % from.length];
    };
    for (let run = 0; run < 2000; run += 1) {
      const title = pick(titles);
      const description = pick(descriptions);
      const canonical = pick(canonicals);
      const head =
        (title && `<title>${title}</title>`) +
        (description && `<meta name="description" content="${description}">`) +
        (canonical && `<link rel="canonical" href="${canonical}">`);
      const inner = Array.from({ length: 1 + (run % 8) }, () => pick(pieces)).join('');
      const mirror = mirrorOf(head, inner);
      // The same page without content has the generated lines and nothing else.
      const generated = mirrorOf(head, '').trimEnd();
      const message = JSON.stringify({ head, inner, mirror });
      expect(mirror.startsWith(`${generated}\n`), message).toBe(true);
      expect(inlined(mirror), message).toBe(mirror.slice(generated.length).replace(/^\n+/, '').trimEnd());
    }
  });

  it.each([
    ['a title alone', '# T\n\nbody', 'body'],
    ['a quote that no Source line follows', '# T\n\n> Quote\n\nbody', '> Quote\n\nbody'],
    ['a quote of two lines before a Source line', '# T\n\n> a\n> b\n\nSource: https://a.example/\n\nx', '> a\n> b\n\nSource: https://a.example/\n\nx'],
    ['CRLF line ends', '# T\r\n\r\n> D\r\n\r\nSource: https://a.example/\r\n\r\nbody', 'body'],
    ['a byte order mark and blank lines first', '\uFEFF\n\n# T\n\nSource: https://a.example/\n\nbody', 'body'],
    ['indented code first', '# T\n\n    <img src=x>\n\nbody', '    <img src=x>\n\nbody'],
  ])('COR-02: a mirror written by hand with %s', (_name, mirror, body) => {
    expect(inlined(mirror)).toBe(body);
  });

  it.each([
    ['quote lines', '> a\n'],
    ['blank lines', '\n'],
    ['By lines', 'By x\n'],
  ])('COR-02: 160,000 %s are read in linear time', { timeout: 60_000 }, (_name, line) => {
    const time = (count: number) => {
      const mirror = `# T\n\nSource: https://a.example/\n\n${line.repeat(count)}end`;
      const start = performance.now();
      inlined(mirror);
      return performance.now() - start;
    };
    // Four times the input, as in markdown-linear.test.ts.
    const allowed = 10 * Math.max(20, Math.min(time(40_000), time(40_000)));
    let measured = time(160_000);
    for (let retry = 0; retry < 2 && measured >= allowed; retry += 1) {
      measured = Math.min(measured, time(160_000));
    }
    expect(measured).toBeLessThan(allowed);
  });

  it('COR-02: validateMarkdownContent counts a body that starts with a quote', () => {
    const quote = 'A quotation that carries the whole page. '.repeat(3);
    expect(validateMarkdownContent(mirrorOf(T, `<blockquote><p>${quote}</p></blockquote>`))).toEqual([]);
  });

  // Closed by the token based mirror generator; pinned here for both files.
  it('COR-02: a reference is decoded once in a paragraph, a cell, the title and the description', () => {
    const text = 'Write &amp;lt;br&amp;gt; and &amp;amp;amp; done';
    const once = 'Write \\&lt;br\\&gt; and \\&amp;amp; done';
    const mirror = mirrorOf(
      `<title>${text}</title><meta name="description" content="${text}">`,
      `<p>${text}</p><div>${text}</div><table><tr><th>${text}</th><th>b</th></tr><tr><td>${text}</td><td>c</td></tr></table>`
    );
    const body = [once, '', once, '', `| ${once} | b |`, '| --- | --- |', `| ${once} | c |`].join('\n');
    expect(mirror).toBe(`# ${once}\n\n> ${once}\n\nSource: ${SITE}/p/\n\n${body}\n`);
    expect(inlined(mirror)).toBe(body);
  });
});
