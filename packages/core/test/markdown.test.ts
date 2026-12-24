import { describe, expect, it } from 'vitest';
import {
  generateMarkdownAlternateLink,
  generatePageMarkdown,
  resolveMarkdownCanonicalUrl,
} from '../src/generators/markdown.js';
import { isMarkdownPageExcluded } from '../src/html.js';
import { validateMarkdownContent } from '../src/validation/markdown.js';

describe('generatePageMarkdown', () => {
  it('keeps literal token names and fences nested Markdown examples safely', () => {
    const example = '```js\n  log(1);\n```\n\n\n- https://example.com/';
    const markdown = generatePageMarkdown({
      html: [
        '<main><p>@@AGENTMARKUP_CODE_0@@ <code>real</code></p>',
        '<p>@@AGENTMARKUP_PRE_0@@ @@AGENTMARKUP_BLOCK_0@@</p>',
        `<pre><code class="language-markdown">${example}</code></pre></main>`,
      ].join(''),
    });

    expect(markdown).toContain('@@AGENTMARKUP_CODE_0@@ `real`');
    expect(markdown).toContain('@@AGENTMARKUP_PRE_0@@ @@AGENTMARKUP_BLOCK_0@@');
    expect(markdown).toContain(['````markdown', example, '````'].join('\n'));
  });

  it('keeps literal replacement strings, whitespace and highlighted numbers in code examples', () => {
    const markdown = generatePageMarkdown({
      html: [
        '<main><p>Use <code>$&amp;</code> or <code>$$</code> as a replacement.</p>',
        '<pre><code class="language-python">if ok:\n    print("Hello   there")\n    return <span>42</span></code></pre>',
        '<pre><code>cost = "$$"\nmatch = "$&amp;"</code></pre>',
        '<p>Still   ordinary prose.</p></main>',
      ].join(''),
    });

    expect(markdown).toBe([
      'Use `$&` or `$$` as a replacement.',
      '',
      '```python',
      'if ok:',
      '    print("Hello   there")',
      '    return 42',
      '```',
      '',
      '```',
      'cost = "$$"',
      'match = "$&"',
      '```',
      '',
      'Still ordinary prose.',
      '',
    ].join('\n'));
  });

  it('converts page content into markdown and strips navigation chrome', () => {
    const markdown = generatePageMarkdown({
      html: [
        '<html>',
        '<head>',
        '<title>Guide</title>',
        '<meta name="description" content="Learn the feature." />',
        '</head>',
        '<body>',
        '<nav><a href="/docs">Docs</a></nav>',
        '<main>',
        '<h1>Guide</h1>',
        '<p>Use <code>agentmarkup</code> to add structured data.</p>',
        '<ul><li><a href="/docs/json-ld/">JSON-LD docs</a></li></ul>',
        '</main>',
        '</body>',
        '</html>',
      ].join(''),
      pagePath: '/guide/',
      siteUrl: 'https://example.com',
    });

    expect(markdown).toContain('# Guide');
    expect(markdown).toContain('> Learn the feature.');
    expect(markdown).toContain('Source: https://example.com/guide/');
    expect(markdown).toContain('Use `agentmarkup` to add structured data.');
    expect(markdown).toContain('- [JSON-LD docs](/docs/json-ld/)');
    expect(markdown).not.toContain('Docs');
  });

  it('keeps the body heading when the title is only a prefix of it', () => {
    const markdown = generatePageMarkdown({
      html: [
        '<html>',
        '<head><title>Intro</title></head>',
        '<body><main>',
        '<h1>Introduction</h1>',
        '<p>Welcome to the guide.</p>',
        '</main></body>',
        '</html>',
      ].join(''),
      pagePath: '/intro/',
      siteUrl: 'https://example.com',
    });

    // "Intro" is a prefix of "Introduction" but not equal, so the real heading
    // must survive rather than being stripped as a duplicate title.
    expect(markdown).toContain('# Introduction');
  });

  it('falls back to head metadata when the body is a thin client shell', () => {
    const markdown = generatePageMarkdown({
      html: [
        '<html>',
        '<head>',
        '<title>Checker</title>',
        '<meta name="description" content="Inspect machine-readable site metadata." />',
        '</head>',
        '<body><div id="root"></div></body>',
        '</html>',
      ].join(''),
      pagePath: '/checker/',
      siteUrl: 'https://example.com',
    });

    expect(markdown).toContain('# Checker');
    expect(markdown).toContain('Inspect machine-readable site metadata.');
  });

  it('preserves block separation and strips UI-only code chrome', () => {
    const markdown = generatePageMarkdown({
      html: [
        '<html>',
        '<head><title>Docs</title></head>',
        '<body>',
        '<main>',
        '<section>',
        '<h2>Configuration</h2>',
        '<p>First paragraph.</p>',
        '<p>Second paragraph.</p>',
        '<div class="code-block">',
        '<button class="copy-btn" aria-label="Copy code">Copy</button>',
        '<pre><code><span class="line-numbers" aria-hidden="true"><span>1</span><span>2</span></span><span class="code-content">const answer = 42;\nconsole.log(answer);</span></code></pre>',
        '</div>',
        '<p>Use <code>&lt;link rel="alternate"&gt;</code> in the head.</p>',
        '</section>',
        '</main>',
        '</body>',
        '</html>',
      ].join(''),
      pagePath: '/docs/',
      siteUrl: 'https://example.com',
    });

    expect(markdown).toContain('## Configuration');
    expect(markdown).toContain('First paragraph.');
    expect(markdown).toContain('Second paragraph.');
    expect(markdown).not.toContain('Copy');
    expect(markdown).not.toContain('2const');
    expect(markdown).not.toContain('123456');
    expect(markdown).not.toContain('234567');
    expect(markdown).toContain('const answer = 42;');
    expect(markdown).toContain('Use `<link rel="alternate">` in the head.');
  });

  it('removes tab chrome, preserves badge spacing, and decodes numeric entities', () => {
    const markdown = generatePageMarkdown({
      html: [
        '<html>',
        '<head><title>Patterns</title></head>',
        '<body>',
        '<main>',
        '<div class="fw-tabs"><button>Vite</button><button>Astro</button></div>',
        '<p><span class="preset">webSite</span><span class="preset">organization</span><span class="preset">article</span></p>',
        '<pre><code class="language-ts">const label = &#x27;agentmarkup&#x27;;\nconsole.log(label);</code></pre>',
        '</main>',
        '</body>',
        '</html>',
      ].join(''),
      pagePath: '/patterns/',
      siteUrl: 'https://example.com',
    });

    expect(markdown).not.toContain('ViteAstro');
    expect(markdown).not.toContain('\nVite\n');
    expect(markdown).toContain('webSite organization article');
    expect(markdown).toContain("const label = 'agentmarkup';");
    expect(markdown).toContain('```ts');
  });

  it('leaves malformed numeric entities unchanged instead of throwing', () => {
    const markdown = generatePageMarkdown({
      html: [
        '<html>',
        '<head><title>Broken Entities</title></head>',
        '<body>',
        '<main>',
        '<pre><code>&#abc; &#99999999; &#55296;</code></pre>',
        '</main>',
        '</body>',
        '</html>',
      ].join(''),
      pagePath: '/broken-entities/',
      siteUrl: 'https://example.com',
    });

    expect(markdown).toContain('&#abc;');
    expect(markdown).toContain('&#99999999;');
    expect(markdown).toContain('&#55296;');
  });

  it('keeps semantic headers, navigation, and asides inside main content', () => {
    const markdown = generatePageMarkdown({
      html: [
        '<html><head><title>Learning center</title></head><body>',
        '<header><nav><a href="/">Site navigation</a></nav></header>',
        '<main>',
        '<header><h1>Learn how AI sees your website</h1><p>Choose a useful path.</p></header>',
        '<nav aria-label="Learning paths"><a href="/docs/">Read the docs</a></nav>',
        '<aside><p>Recommended next reading</p><a href="/next/">Continue reading</a></aside>',
        '</main>',
        '<footer>Site footer</footer>',
        '</body></html>',
      ].join(''),
      pagePath: '/learn/',
      siteUrl: 'https://example.com',
    });

    expect(markdown).toContain('# Learn how AI sees your website');
    expect(markdown).toContain('Choose a useful path.');
    expect(markdown).toContain('[Read the docs](/docs/)');
    expect(markdown).toContain('Recommended next reading');
    expect(markdown).toContain('[Continue reading](/next/)');
    expect(markdown).not.toContain('Site navigation');
    expect(markdown).not.toContain('Site footer');
  });

  it('preserves standalone card links with their text and destination', () => {
    const markdown = generatePageMarkdown({
      html: [
        '<html><head><title>Paths</title></head><body><main>',
        '<a class="card" href="/checker/">',
        '<span><strong>Check my website</strong>',
        '<small>Run a free check and get clear next steps.</small></span>',
        '</a>',
        '</main></body></html>',
      ].join(''),
      pagePath: '/paths/',
      siteUrl: 'https://example.com',
    });

    expect(markdown).toContain(
      '[Check my website Run a free check and get clear next steps.](/checker/)'
    );
  });
});

describe('generateMarkdownAlternateLink', () => {
  it('builds a discoverable markdown alternate link for a page', () => {
    const link = generateMarkdownAlternateLink('/docs/llms-txt/');
    expect(link).toContain('type="text/markdown"');
    expect(link).toContain('href="/docs/llms-txt.md"');
  });

  it('escapes dangerous attribute characters in the generated href', () => {
    const link = generateMarkdownAlternateLink('/docs/"<&>');
    expect(link).toContain('&quot;');
    expect(link).toContain('&lt;');
    expect(link).toContain('&gt;');
    expect(link).toContain('&amp;');
  });
});

describe('resolveMarkdownCanonicalUrl', () => {
  it('uses the authored HTML canonical, including its trailing slash', () => {
    expect(
      resolveMarkdownCanonicalUrl({
        html: '<html><head><link rel="canonical" href="https://example.com/docs/" /></head></html>',
        pagePath: '/docs',
        siteUrl: 'https://example.com',
      })
    ).toBe('https://example.com/docs/');
  });

  it('uses the authored canonical regardless of link attribute order', () => {
    expect(
      resolveMarkdownCanonicalUrl({
        html: '<html><head><link href="https://example.com/docs/" rel="canonical" /></head></html>',
        pagePath: '/docs',
        siteUrl: 'https://example.com',
      })
    ).toBe('https://example.com/docs/');
  });

  it('skips a canonical link with no href when a later canonical is valid', () => {
    expect(
      resolveMarkdownCanonicalUrl({
        html: '<html><head><link rel="canonical"><link rel="canonical" href="https://example.com/docs/" /></head></html>',
        pagePath: '/docs',
        siteUrl: 'https://example.com',
      })
    ).toBe('https://example.com/docs/');
  });

  it('skips a canonical link with an empty href when a later canonical is valid', () => {
    expect(
      resolveMarkdownCanonicalUrl({
        html: '<html><head><link rel="canonical" href=""><link href="https://example.com/docs/" rel="canonical" /></head></html>',
        pagePath: '/docs',
        siteUrl: 'https://example.com',
      })
    ).toBe('https://example.com/docs/');
  });

  it('falls back to the configured site and page path when no canonical is authored', () => {
    expect(
      resolveMarkdownCanonicalUrl({
        html: '<html><head><title>Docs</title></head></html>',
        pagePath: '/docs',
        siteUrl: 'https://example.com/',
      })
    ).toBe('https://example.com/docs');
  });
});

describe('isMarkdownPageExcluded', () => {
  it('matches excluded pages regardless of trailing slash or .html suffix', () => {
    for (const configured of ['/404', '/404/', '/404.html']) {
      expect(isMarkdownPageExcluded('/404', [configured])).toBe(true);
      expect(isMarkdownPageExcluded('/404.html', [configured])).toBe(true);
    }
  });

  it('does not match a different page or a prefix of one', () => {
    expect(isMarkdownPageExcluded('/404-guide', ['/404'])).toBe(false);
    expect(isMarkdownPageExcluded('/docs/404', ['/404'])).toBe(false);
    expect(isMarkdownPageExcluded('/', ['/404'])).toBe(false);
  });

  it('excludes nothing when the list is absent or empty', () => {
    expect(isMarkdownPageExcluded('/404', undefined)).toBe(false);
    expect(isMarkdownPageExcluded('/404', [])).toBe(false);
  });
})

describe('generatePageMarkdown tables', () => {
  const convert = (html: string) => generatePageMarkdown({ html: `<main>${html}</main>` });
  const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

  const example =
    '<table><tr><th>Tour or rental</th><th>Price per person</th></tr>' +
    '<tr><td>Sunrise Bay Loop</td><td>45 EUR</td></tr>' +
    '<tr><td>Seal Rock Half Day</td><td>85 EUR</td></tr></table>';
  const exampleMarkdown = [
    '| Tour or rental | Price per person |',
    '| --- | --- |',
    '| Sunrise Bay Loop | 45 EUR |',
    '| Seal Rock Half Day | 85 EUR |',
  ];

  it('renders a pipe table with blank lines around it', () => {
    expect(convert(`<p>Before</p>${example}<p>After</p>`)).toBe(
      lines('Before', '', ...exampleMarkdown, '', 'After')
    );
  });

  it('passes markdown validation', () => {
    expect(validateMarkdownContent(convert(example))).toEqual([]);
  });

  it('takes the header from thead, orders tfoot last and emits the caption first', () => {
    expect(
      convert(
        '<table class="x">\n <caption> Prices </caption>\n <tfoot><tr><td>Total</td></tr></tfoot>\n' +
          ' <thead>\n <tr data-a="1"><td>Item</td></tr>\n </thead>\n <tbody >\n <tr><td >One</td ></tr>\n </tbody>\n</table >'
      )
    ).toBe(lines('Prices', '', '| Item |', '| --- |', '| One |', '| Total |'));
  });

  it('uses the first row as the header when there are no header cells', () => {
    expect(convert('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>')).toBe(
      lines('| a | b |', '| --- | --- |', '| c | d |')
    );
  });

  it('pads short rows and colspan cells', () => {
    expect(
      convert(
        '<table><tr><th>a</th><th>b</th><th>c</th></tr><tr><td>1</td></tr>' +
          '<tr><td colspan="2">wide</td><td>3</td></tr></table>'
      )
    ).toBe(lines('| a | b | c |', '| --- | --- | --- |', '| 1 |  |  |', '| wide |  | 3 |'));
  });

  it('keeps inline markup on one line and escapes pipes', () => {
    expect(
      convert(
        '<table><tr><th>Name</th><th>Notes</th></tr>\n<tr><td><a href="/a">Link</a> <strong>bold</strong> <em>it</em></td>' +
          '<td><p>x | y<br>next\nline</p><code>a|b</code> &lt;T&gt;</td></tr></table>'
      )
    ).toBe(
      lines(
        '| Name | Notes |',
        '| --- | --- |',
        '| [Link](/a) **bold** *it* | x \\| y next line `a\\|b` \\<T> |'
      )
    );
  });

  it('accepts omitted closing tags', () => {
    expect(convert('<table><tr><th>a<th>b<tr><td>1<td>2</table>')).toBe(
      lines('| a | b |', '| --- | --- |', '| 1 | 2 |')
    );
  });

  it('flattens nested tables into the cell', () => {
    expect(
      convert(
        '<table><tr><th>a</th><th>b</th></tr><tr><td>out <table><tr><td>in</td><td>ner</td></tr></table></td><td>2</td></tr></table>'
      )
    ).toBe(lines('| a | b |', '| --- | --- |', '| out in ner | 2 |'));
  });

  it('unwraps single-cell layout tables, including around a data table', () => {
    expect(convert('<table><tr><td><h2>Title</h2><p>Body text</p></td></tr></table>')).toBe(
      lines('## Title', '', 'Body text')
    );
    expect(convert(`<table><tr><td>${example}</td></tr></table>`)).toBe(lines(...exampleMarkdown));
  });

  it('leaves tables inside pre blocks untouched', () => {
    const code = '<table><tr><td>a</td><td>b</td></tr></table>';
    expect(convert(`<pre>${code.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>`)).toBe(
      lines('```', code, '```')
    );
    expect(convert('<pre><table><tr><td>a</td><td>b</td></tr></table></pre>')).not.toContain('|');
  });

  it('keeps the table intact inside blockquotes and list items', () => {
    expect(convert(`<blockquote>${example}</blockquote>`)).toBe(
      lines(...exampleMarkdown.map((line) => `> ${line}`))
    );
    expect(convert(`<ul><li>${example}</li></ul>`)).toBe(lines(...exampleMarkdown));
  });

  const columnCounts = (markdown: string) =>
    markdown
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .map((line) => line.split(/(?<!\\)\|/).length - 2);

  it('merges cells past the column cap into the last column', () => {
    const cells = Array.from({ length: 103 }, (_, i) => `<td>c${i}</td>`).join('');
    const markdown = convert(`<table><tr><th>a</th></tr><tr>${cells}</tr></table>`);
    expect(columnCounts(markdown)).toEqual([100, 100, 100]);
    expect(markdown).toContain('| c99 c100 c101 c102 |');
  });

  it('keeps a header cell that follows a full-width colspan', () => {
    const markdown = convert(
      '<table><tr><th colspan="100">wide</th><th>extra</th></tr><tr><td>1</td><td>2</td></tr></table>'
    );
    expect(columnCounts(markdown)).toEqual([100, 100, 100]);
    expect(markdown).toContain('| extra |');
  });

  it.each(['"x > y"', "'x > y'"])('does not end a cell tag at > inside %s', (value) => {
    const markdown = convert(
      `<table><tr><th title=${value}>Head</th><th>b</th></tr>` +
        `<tr><td title = ${value} colspan="2">Value</td></tr></table>`
    );
    expect(markdown).toBe(lines('| Head | b |', '| --- | --- |', '| Value |  |'));
  });

  it.each(['title="x', "data-a=1'"])('still reads a tag with the stray quote in %s', (attribute) => {
    const markdown = convert(
      `<table><tr><th>a</th><th>b</th></tr><tr><td ${attribute}>1</td><td>2</td></tr></table>`
    );
    expect(markdown).toBe(lines('| a | b |', '| --- | --- |', '| 1 | 2 |'));
  });

  it('escapes pipes in cells but not in the caption', () => {
    const markdown = convert(
      '<table><caption>A | B</caption><tr><th>c | d</th><th>e</th></tr></table>'
    );
    expect(markdown).toBe(lines('A | B', '', '| c \\| d | e |', '| --- | --- |'));
  });
});

