import { describe, expect, it } from 'vitest';

import { MAX_PAGE_LENGTH, generatePageMarkdown, resolveMarkdownCanonicalUrl } from '../src/generators/markdown.js';
import { tokenizeTags } from '../src/score/html-lite.js';

const page = (html: string) => generatePageMarkdown({ html });
const convert = (inner: string) => page(`<main>${inner}</main>`);
const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

const IMG = '&lt;img src=x onerror=alert(1)&gt;';
const IMG_TEXT = '\\<img src=x onerror=alert(1)>';
const LITERAL_IMG = '<img src=x onerror=alert(1)>';

describe('N1: escaped page text never becomes markup', () => {
  it('N1: an escaped <img> in a div is text', () => {
    expect(convert(`<div class="comment">${IMG} nice post</div>`)).toBe(`${IMG_TEXT} nice post\n`);
  });

  it('N1: a double-escaped <script> keeps its references as text', () => {
    expect(convert('<p>&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;</p>')).toBe(
      '\\&lt;script\\&gt;alert(1)\\&lt;/script\\&gt;\n'
    );
  });

  it.each([
    ['heading', `<h2>${IMG}</h2>`, `## ${IMG_TEXT}`],
    ['paragraph', `<p>${IMG}</p>`, IMG_TEXT],
    ['text directly in main', IMG, IMG_TEXT],
    ['list item', `<ul><li>${IMG}</li></ul>`, `- ${IMG_TEXT}`],
    ['blockquote', `<blockquote>${IMG}</blockquote>`, `> ${IMG_TEXT}`],
    ['strong', `<p><strong>${IMG}</strong></p>`, `**${IMG_TEXT}**`],
    ['em', `<p><em>${IMG}</em></p>`, `*${IMG_TEXT}*`],
    ['inline link label', `<p><a href="/x">${IMG}</a></p>`, `[${IMG_TEXT}](/x)`],
    ['block link label', `<a href="/x">${IMG}</a>`, `[${IMG_TEXT}](/x)`],
    ['figcaption', `<figure><figcaption>${IMG}</figcaption></figure>`, IMG_TEXT],
    ['textarea', `<textarea>${IMG}</textarea>`, IMG_TEXT],
    ['text after a pre', `<pre>x</pre>${IMG}`, `\`\`\`\nx\n\`\`\`\n\n${IMG_TEXT}`],
  ])('N1: %s', (_name, html, expected) => {
    expect(convert(html)).toBe(`${expected}\n`);
  });

  it('N1: table caption, header and body cells', () => {
    expect(
      convert(
        `<table><caption>${IMG}</caption><tr><th>${IMG}</th><th>b</th></tr><tr><td>${IMG}</td><td>c</td></tr></table>`
      )
    ).toBe(lines(IMG_TEXT, '', `| ${IMG_TEXT} | b |`, '| --- | --- |', `| ${IMG_TEXT} | c |`));
  });

  it('N1: title and meta description, on one line each', () => {
    expect(
      page(
        `<title>a&#10;&#10;${IMG}</title><meta name="description" content="b&#10;&#10;${IMG}"><main><p>x</p></main>`
      )
    ).toBe(lines(`# a ${IMG_TEXT}`, '', `> b ${IMG_TEXT}`, '', 'x'));
  });

  it('N1: numeric references, comments, CDATA and processing instructions', () => {
    expect(convert('<p>&#60;script&#62; &#x3c;b&#x3E;</p>')).toBe('\\<script> \\<b>\n');
    expect(convert('<p>&lt;!-- x --&gt; &lt;![CDATA[x]]&gt; &lt;?php x?&gt;</p>')).toBe(
      '\\<!-- x --> \\<!\\[CDATA\\[x\\]\\]> \\<?php x?>\n'
    );
  });

  it('N1: a backslash on the page cannot cancel an escape', () => {
    expect(convert('<p>\\&lt;img&gt; \\\\&lt;img&gt; &bsol;&lt;img&gt;</p>')).toBe(
      '\\\\\\<img> \\\\\\\\\\<img> \\\\\\<img>\n'
    );
    expect(convert('<p>c:\\dir</p>')).toBe('c:\\dir\n');
  });

  it('N1: a reference split across inline tags is escaped as the whole it became', () => {
    expect(convert('<p><strong>&amp;<i></i>lt;img&amp;<i></i>gt;</strong></p>')).toBe('**\\&lt;img\\&gt;**\n');
    expect(convert('<p>&amp;<code></code>lt;img&amp;<code> </code>gt;</p>')).toBe('\\&lt;img\\&gt;\n');
  });

  it.each(['href=""', 'href=" "', 'href="javascript:void(0)"', 'href="data:x"'])(
    'N1: a reference split by a link that keeps only its label (%s)',
    (href) => {
      const expected = '\\&lt;img src=x onerror=alert(1)>\n';
      expect(convert(`<p>&amp;<a ${href}>lt;img src=x onerror=alert(1)&gt;</a></p>`)).toBe(expected);
      expect(convert(`<p><a ${href}>&amp;</a>lt;img src=x onerror=alert(1)&gt;</p>`)).toBe(expected);
      expect(convert(`<p>&amp;<a ${href}>#60;b&gt;</a> ~~<a ${href}>~</a></p>`)).toBe('\\&#60;b> \\~~~\n');
      expect(convert(`<table><tr><td>&amp;<a ${href}>lt;b&gt;</a></td><td>c</td></tr></table>`)).toBe(
        lines('| \\&lt;b> | c |', '| --- | --- |')
      );
    }
  );

  it('N1: a reference without its semicolon is not passed on', () => {
    expect(convert('<p>&ltimg; &ltimg src=x&gt; &amplt;</p>')).toBe('\\&ltimg; \\&ltimg src=x> \\&amplt;\n');
  });

  it('N1: page text cannot open a link, an image or a reference definition', () => {
    expect(convert('<p>[click](javascript:alert(1))</p>')).toBe('\\[click\\](javascript:alert(1))\n');
    expect(convert('<p>![x](http://e/p.png)</p>')).toBe('!\\[x\\](http://e/p.png)\n');
    expect(convert('<p>[x]: javascript:alert(1)</p>')).toBe('\\[x\\]: javascript:alert(1)\n');
    expect(convert('<p>Hurry!<a href="/x">Buy</a></p>')).toBe('Hurry\\![Buy](/x)\n');
  });

  it('N1: other named references still pass through, and once', () => {
    expect(convert('<p>&copy; &euro; AT&amp;T a &amp; b</p>')).toBe('&copy; &euro; AT&T a & b\n');
    expect(convert('<p>&amp;copy;</p>')).toBe('\\&copy;\n');
    expect(convert('<p>&constructor;</p>')).toBe('&constructor;\n');
  });

  it('N1: a canonical with control characters is ignored and the Source line is encoded', () => {
    const html = `<link rel="canonical" href="https://e.com/&#10;&#10;${IMG}"><main><p>x</p></main>`;
    expect(resolveMarkdownCanonicalUrl({ html })).toBeNull();
    expect(page(html)).toBe('x\n');
    expect(page('<link rel="canonical" href="https://e.com/a b<i>"><main><p>x</p></main>')).toBe(
      lines('Source: https://e.com/a%20b%3Ci%3E', '', 'x')
    );
  });
});

describe('N1: literal code stays inside its delimiters', () => {
  it('N1: a code span is delimited by more backticks than it contains', () => {
    expect(convert('<p><code>a`b</code> <code>``</code></p>')).toBe('``a`b`` ``` `` ```\n');
  });

  it('N1: a backtick in prose cannot pair with a code span', () => {
    expect(convert(`<p>a \` b <code>${IMG}</code></p>`)).toBe(`a \\\` b \`${LITERAL_IMG}\`\n`);
  });

  it('N1: adjacent code spans do not share a delimiter', () => {
    expect(convert(`<p><code>a</code><code>\`${IMG}</code></p>`)).toBe(`\`a\` \`\` \`${LITERAL_IMG} \`\`\n`);
  });

  it('N1: a code span with line breaks stays one span', () => {
    expect(convert(`<p><code>a\n\n${IMG}<br>b</code></p>`)).toBe(`\`a ${LITERAL_IMG} b\`\n`);
  });

  it('N1: a fence is longer than any backtick run in the code', () => {
    expect(convert(`<pre>\`\`\`\`\n${IMG}</pre>`)).toBe(lines('`````', '````', LITERAL_IMG, '`````'));
  });

  it('N1: a fence typed on the page cannot be closed by literal code', () => {
    expect(convert(`<p>~~~</p><pre>~~~\n${IMG}</pre>`)).toBe(
      lines('\\~~~', '', '```', '~~~', LITERAL_IMG, '```')
    );
  });

  it('N1: every line of a pre in a blockquote stays in the quote', () => {
    expect(convert(`<blockquote>q<pre>a\n\n${IMG}</pre></blockquote>`)).toBe(
      lines('> q', '>', '> ```', '> a', '>', `> ${LITERAL_IMG}`, '> ```')
    );
  });

  it('N1: a pre that starts a list item has no bullet', () => {
    expect(convert(`<ul><li><pre>a\n${IMG}</pre></li></ul>`)).toBe(lines('```', 'a', LITERAL_IMG, '```'));
  });

  it('N1: a pre inside a heading, a link or a cell is inline code', () => {
    expect(convert(`<h2>a<pre>b\n${IMG}</pre></h2>`)).toBe(`## a\`b ${LITERAL_IMG}\`\n`);
    expect(convert(`<a href="/x"><pre>b\n${IMG}</pre></a>`)).toBe(`[\`b ${LITERAL_IMG}\`](/x)\n`);
    expect(convert(`<table><tr><td><pre>b\n${IMG}</pre></td><td>c</td></tr></table>`)).toBe(
      lines(`| \`b ${LITERAL_IMG}\` | c |`, '| --- | --- |')
    );
  });

  it('N1: an unclosed code or pre still ends as code', () => {
    expect(convert(`<p><code>${IMG}</p><p>x</p>`)).toBe(lines(`\`${LITERAL_IMG}\``, '', 'x'));
    expect(convert(`<div><pre>${IMG}</div><p>x</p>`)).toBe(lines('```', LITERAL_IMG, '```', '', 'x'));
  });

  it('N1: a backslash before a pipe cannot split a cell inside its code span', () => {
    expect(convert(`<table><tr><td><code>\\|${IMG}</code></td><td>c</td></tr></table>`)).toBe(
      lines(`| \`\\\\\\|${LITERAL_IMG}\` | c |`, '| --- | --- |')
    );
  });

  it('N1: page text cannot turn the lines around it into a table that splits a code span', () => {
    expect(convert(`<p>x | y<br>--- | ---<br><code>a|${IMG}</code></p>`)).toBe(
      lines('x | y', '--- \\| ---', `\`a|${LITERAL_IMG}\``)
    );
    expect(convert('<p>&gt; x | y<br>&gt; :-: | -</p>')).toBe(lines('> x | y', '>\\:-\\: \\| -'));
    expect(convert('<p>a | b - c: d</p>')).toBe('a | b - c: d\n');
  });
});

describe('N1: a table ends where its last row ends', () => {
  const TABLE = '<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>';
  const ROWS = ['| a | b |', '| --- | --- |', '| 1 | 2 |', ''];

  it('N1: code after a table that ends a nested item is not another row', () => {
    expect(convert(`<ul><li>x<ul><li>${TABLE}</li><code>| ${IMG}</code></ul></li></ul>`)).toBe(
      lines('- x', '', ...ROWS, `\`| ${LITERAL_IMG}\``)
    );
    expect(convert(`<ul><li>x<ul><li>T${TABLE}</li>tail <code>p | ${IMG}</code></ul></li></ul>`)).toBe(
      lines('- x', '- T', '', ...ROWS, `tail \`p | ${LITERAL_IMG}\``)
    );
  });

  it('N1: text, items and quotes after a table are set off by a blank line', () => {
    expect(convert(`<ul><li>T${TABLE}</li>stray <code>p | ${IMG}</code></ul>`)).toBe(
      lines('- T', '', ...ROWS, `stray p | ${IMG_TEXT}`)
    );
    expect(convert(`<ul><li>${TABLE}</li><li>b</li></ul>`)).toBe(lines(...ROWS, '- b'));
    expect(convert(`<ul><li>${TABLE}</li><li><blockquote>q</blockquote></li></ul>`)).toBe(lines(...ROWS, '> - q'));
  });
});

describe('N1: code stays code for a reader that decodes references once more', () => {
  it('N1: delimiters are longer than the backtick runs a second decode makes', () => {
    expect(convert(`<p>x <code>&amp;#96; ${IMG}</code></p>`)).toBe(`x \`\` &#96; ${LITERAL_IMG} \`\`\n`);
    expect(convert('<p><code>`&amp;grave;&amp;#x0000000060</code></p>')).toBe('```` `&grave;&#x0000000060 ````\n');
    expect(convert(`<pre>&amp;#96;&amp;#96;&amp;#96;\n${IMG}</pre>`)).toBe(
      lines('````', '&#96;&#96;&#96;', LITERAL_IMG, '````')
    );
  });

  it.each(['&#10;&#10;', '&NewLine;', '&#xD;', '&#0000000010;'])(
    'N1: a code span with %s, which would become a line break, is escaped text',
    (reference) => {
      const escaped = reference.replaceAll('&', '&amp;');
      expect(convert(`<p>x <code>a${escaped}${IMG}</code></p>`)).toBe(
        `x a${reference.replaceAll('&', '\\&')}${IMG_TEXT}\n`
      );
    }
  );

  it('N1: the same line break in a quoted pre cannot leave the quote', () => {
    expect(convert(`<blockquote>q<pre>a&amp;#10;${IMG}\nb</pre>c</blockquote>`)).toBe(
      lines('> q', `> a\\&#10;${IMG_TEXT}`, '> b', '> c')
    );
    expect(convert(`<pre>a&amp;#10;${IMG}</pre>`)).toBe(lines('```', `a&#10;${LITERAL_IMG}`, '```'));
  });

  it('N1: a pipe or backslash reference cannot split a cell inside its code span', () => {
    expect(
      convert(`<table><tr><td><code>a&amp;#124;${IMG}</code></td><td><code>&amp;bsol;|${IMG}</code></td></tr></table>`)
    ).toBe(lines(`| a\\&#124;${IMG_TEXT} | \\&bsol;\\|${IMG_TEXT} |`, '| --- | --- |'));
    expect(convert('<p><code>a&amp;#124;b</code></p>')).toBe('`a&#124;b`\n');
  });

  it('N1: a line break reference in text cannot start a table delimiter row', () => {
    expect(convert(`<p>a | b&amp;#10;--- | ---<br><code>x|${IMG}</code></p>`)).toBe(
      lines('a | b\\&#10;--- \\| ---', `\`x|${LITERAL_IMG}\``)
    );
  });
});

describe('N1: a page cannot use what surrounds its code', () => {
  it('N1: text between the cells of a table and a caption cannot be a table delimiter row', () => {
    const cells = '<tr><th>h</th><th>i</th></tr><tr><td>y</td><td>z</td></tr></table>';
    const table = ['', '| h | i |', '| --- | --- |', '| y | z |'];
    expect(convert(`<table><pre>x | ${IMG}</pre>&amp;#10;--- | ---${cells}`)).toBe(
      lines(`\`x | ${LITERAL_IMG}\`\\&#10;--- \\| ---`, ...table)
    );
    expect(convert(`<ul><li><table><code>x | ${IMG}</code>&amp;#10;--- | ---${cells}</li></ul>`)).toBe(
      lines(`\`x | ${LITERAL_IMG}\`\\&#10;--- \\| ---`, ...table)
    );
    expect(convert(`<table><caption>:-:</caption>${cells}`)).toBe(lines('\\:-\\:', ...table));
    expect(convert('<table><caption>:-:</caption><tr><td>a</td></tr></table>')).toBe(lines('\\:-\\:', '', 'a'));
    expect(convert(`<table><caption>--- | ---</caption>${cells}`)).toBe(lines('\\--- \\| ---', ...table));
  });

  it('N1: a caption keeps its pipes and its code, and escapes the rest', () => {
    const cells = '<tr><th>h | i</th><th>j</th></tr></table>';
    const table = ['', '| h \\| i | j |', '| --- | --- |'];
    expect(convert(`<table><caption>a | ${IMG} | b</caption>${cells}`)).toBe(lines(`a | ${IMG_TEXT} | b`, ...table));
    expect(convert(`<table><caption><code>a|${IMG}&amp;#124;</code></caption>${cells}`)).toBe(
      lines(`\`a|${LITERAL_IMG}&#124;\``, ...table)
    );
  });

  it('N1: cells merged past the column cap stay one escaped cell', () => {
    const cells = [`${IMG}|`, '\\', '|', '`', `<code>a|${IMG}</code>`, '`', '[x](javascript:alert(1))'];
    const markdown = convert(
      `<table><tr><th>a</th></tr><tr>${'<td></td>'.repeat(99)}${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr></table>`
    );
    const row = markdown.trimEnd().split('\n')[2];
    expect(row).toBe(
      `${'|  '.repeat(99)}| ${IMG_TEXT}\\| \\\\ \\| \\\` \`a\\|${LITERAL_IMG}\` \\\` \\[x\\](javascript:alert(1)) |`
    );
  });

  it('N1: a tag with a quote that never closes ends at its first >, hidden parts stay hidden', () => {
    expect(convert(`<p title="x>${IMG}</p><p>after</p>`)).toBe(lines(IMG_TEXT, '', 'after'));
    expect(convert(`<p title='x aria-hidden=true>secret</p><p>after</p>`)).toBe(lines('after'));
    expect(convert(`<p aria-hidden=true title="x>secret</p><p>after</p>`)).toBe(lines('after'));
    expect(convert(`<p title="x>secret</p><p class="y">after</p>`)).toBe(lines('after'));
  });

  it.each([
    ['a thematic break', '<hr>', '***', '---'],
    ['typed dashes', '<p>---</p>', '***', '---'],
    ['typed dashes with a language', '<p>---js</p>', '\\---js', '---'],
    ['typed plus signs', '<p>+++</p>', '\\+++', '+++'],
    ['typed semicolons', '<p>;;;</p>', '\\;;;', ';;;'],
    ['a typed brace', '<p>{</p>', '\\{', '}'],
  ])('N1: a mirror never starts with front matter: %s', (_name, html, first, closer) => {
    const code = `<pre>a\n${closer}\n${IMG}</pre>`;
    const fence = ['```', 'a', closer, LITERAL_IMG, '```'];
    expect(convert(`${html}${code}`)).toBe(lines(first, '', ...fence));
    // Below a heading the same line is ordinary Markdown.
    expect(page(`<title>T</title><main>${html}</main>`)).toBe(lines('# T', '', first.replace(/^\\/, '').replace('***', '---')));
  });

  it('N1: a named reference without its semicolon is escaped like the lenient decoder of code spans reads it', () => {
    expect(convert(`<p>&amp;bsol${IMG}</p>`)).toBe(`\\&bsol${IMG_TEXT}\n`);
    expect(convert(`<p>&amp;grave <code>a</code> <code>${IMG}</code></p>`)).toBe(`\\&grave \`a\` \`${LITERAL_IMG}\`\n`);
    expect(convert(`<p><code>a | ${IMG}</code>&amp;NewLine--- | ---</p>`)).toBe(
      `\`a | ${LITERAL_IMG}\`\\&NewLine--- \\| ---\n`
    );
    expect(convert('<p>&amp;VERBAR &amp;bsol1 AT&amp;T R&amp;D a&amp;b &amp;bsolute</p>')).toBe(
      '\\&VERBAR \\&bsol1 AT&T R&D a&b &bsolute\n'
    );
  });
});

/** What is live outside code spans and fences; pairing of equal backtick runs as in CommonMark. */
function outsideCode(markdown: string): { text: string; unclosedFence: boolean } {
  const out: string[] = [];
  let fence = 0;
  for (const full of markdown.split('\n')) {
    const line = full.replace(/^> ?/, '');
    if (fence) {
      if (/^`+$/.test(line) && line.length >= fence) {
        fence = 0;
      }
      continue;
    }
    const opener = /^(`{3,})[^`]*$/.exec(line);
    if (opener) {
      fence = opener[1].length;
      continue;
    }
    let text = '';
    for (let i = 0; i < line.length; ) {
      if (line[i] === '\\') {
        // An escaped character is not live: only its backslash is kept.
        text += '\\';
        i += 2;
        continue;
      }
      const run = /^`+/.exec(line.slice(i))?.[0];
      const after = run ? line.slice(i + run.length) : '';
      const close = run ? new RegExp(`(?<!\`)\`{${run.length}}(?!\`)`).exec(after) : null;
      if (run && close) {
        i += run.length + close.index + run.length;
      } else {
        text += run ?? line[i];
        i += run?.length ?? 1;
      }
    }
    out.push(text);
  }
  return { text: out.join('\n'), unclosedFence: fence > 0 };
}

describe('N1 property', () => {
  it('N1: no live markup outside code on 4,000 composed pages', () => {
    const pieces = [
      '&lt;', '&gt;', '&amp;', '&#60;', 'lt;', 'gt;', '`', '``', '~~~', '\\', '|', '--- | ---', '[', '](', '!', '\n', '&#10;',
      'x', ' ', 'script', '&bsol;', '&grave;', '<br>', '<p>', '</p>', '<div>', '</div>', '<code>', '</code>', '<pre>',
      '</pre>', '<strong>', '</strong>', '<i></i>', '<ul>', '<li>', '</li>', '<blockquote>', '</blockquote>', '<h2>',
      '</h2>', '<a href="x)">', '<a href="/ &lt;b&gt;">', '</a>', '<table><tr><td>', '<td>', '</td>', '<tr>', '</table>',
    ];
    let state = 20261224;
    const random = () => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 8) / 16777216;
    };
    for (let run = 0; run < 4000; run += 1) {
      const count = 1 + Math.floor(random() * 20);
      const html = Array.from({ length: count }, () => pieces[Math.floor(random() * pieces.length)]).join('');
      const markdown = convert(html);
      const message = JSON.stringify({ html, markdown });
      const { text, unclosedFence } = outsideCode(markdown);
      expect(unclosedFence, message).toBe(false);
      expect(/[<`]/.test(text), message).toBe(false);
      expect(/&(?:#|lt|gt|amp)/i.test(text), message).toBe(false);
    }
  });
});

describe('aria-hidden nested content and other removed elements', () => {
  it('aria-hidden nested: skipped to the matching closing tag (applenet.ro)', () => {
    expect(
      convert(
        '<p>Before text.</p><div class="window" aria-hidden="true"><div class="bar"><span>robots.txt</span></div>' +
          '<pre><code>User-agent: *</code></pre></div><p>After text.</p>'
      )
    ).toBe(lines('Before text.', '', 'After text.'));
  });

  it.each([
    'aria-hidden=true',
    "aria-hidden='true'",
    'ARIA-HIDDEN = "TRUE"',
    'class="a>b" data-x aria-hidden=" true "',
    'aria-hidden="true" class="z"',
    'aria-hidden="&#116;rue"',
  ])('aria-hidden nested: %s', (attribute) => {
    expect(convert(`<p>a</p><div ${attribute}><div><b>x</b></div> secret</div><p>b</p>`)).toBe(lines('a', '', 'b'));
  });

  it('aria-hidden nested: false and valueless attributes hide nothing', () => {
    expect(convert('<p aria-hidden="false">a</p><p aria-hidden>b</p>')).toBe(lines('a', '', 'b'));
  });

  it.each([1, 50, 5000])('aria-hidden nested: depth %i', (depth) => {
    const nested = `${'<div>'.repeat(depth)}secret${'</div>'.repeat(depth)}`;
    expect(convert(`<p>a</p><div aria-hidden="true">${nested}secret</div><p>b</p>`)).toBe(lines('a', '', 'b'));
  });

  it('aria-hidden nested: a block inside a hidden span does not end the skipping', () => {
    expect(convert('<p>a <span aria-hidden="true"><div>secret</div><p>secret</span> b</p>')).toBe('a b\n');
  });

  it('aria-hidden nested: void elements hide nothing and an unclosed one ends with its parent', () => {
    expect(convert('<p><img aria-hidden="true">a</p>')).toBe('a\n');
    expect(convert('<section><i aria-hidden="true">secret</section><p>b</p>')).toBe('b\n');
  });

  it.each([
    ['a stray closing tag later', '<ul><li><i aria-hidden="true">secret<li>b</ul><p>c</i></p>', ['- b', '', 'c']],
    ['a closing tag in another element', '<ul><li><i aria-hidden="true">secret<li>b</ul><p>c <i>d</i></i></p>', ['- b', '', 'c *d*']],
    ['two unclosed ones and one stray tag', '<ul><li><i aria-hidden="true">secret<li>b<li><i aria-hidden="true">secret<li>c</ul></i>', ['- b', '- c']],
    ['a closing tag in scope', '<ul><li>a<i aria-hidden="true">secret<li>secret</i></ul><p>c</p>', ['- a', '', 'c']],
    ['a closing tag behind nested blocks', '<p>a <span aria-hidden="true"><div>secret</div><p>secret</span> b</p>', ['a b']],
  ])('aria-hidden nested: only a closing tag in scope closes a hidden element: %s', (_name, html, expected) => {
    expect(convert(html)).toBe(lines(...expected));
  });

  it('aria-hidden nested: a stray closing tag outside the content root changes nothing', () => {
    const main = '<main><ul><li><span aria-hidden="true">secret<li>b</ul></main>';
    expect(page(`<body>${main}<footer><p>x</span></p></footer></body>`)).toBe('- b\n');
  });

  it.each([255, 256, 1000])('aria-hidden nested: attributes that are read count behind %i others', (count) => {
    const others = Array.from({ length: count }, (_, i) => `data-a${i}="${i}"`).join(' ');
    expect(convert(`<p>a</p><div ${others} aria-hidden="true"><b>secret</b></div><p>b</p>`)).toBe(lines('a', '', 'b'));
    expect(convert(`<p><a ${others} href="/own" href="/second">l</a></p>`)).toBe('[l](/own)\n');
    expect(convert(`<pre><code ${others} class="language-js">x</code></pre>`)).toBe(lines('```js', 'x', '```'));
    // The cell in the annotation is an HTML one, which ends the hidden cell around it.
    const annotation = `<math><annotation-xml ${others} encoding="text/html"><td>shown</td></annotation-xml></math>`;
    expect(convert(`<table><tr><td aria-hidden="true">secret${annotation}</td><td>b</td></tr></table>`)).toBe(
      lines('| shown | b |', '| --- | --- |')
    );
    const read = [
      'alt', 'aria-hidden', 'aria-label', 'aria-labelledby', 'class', 'colspan', 'content', 'encoding', 'for', 'hidden',
      'href', 'http-equiv', 'id', 'lang', 'name', 'onclick', 'property', 'rel', 'role', 'target', 'title', 'type', 'value',
    ];
    const [token] = tokenizeTags(`<input ${others} ${read.map((name) => `${name}="1" ${name}="2"`).join(' ')}>`);
    expect(read.filter((name) => token.attrs[name] !== '1')).toEqual([]);
    expect(Object.keys(token.attrs).length).toBe(read.length + Math.min(count, 256));
  });

  it.each(['script', 'style', 'template', 'svg', 'canvas', 'iframe', 'form', 'button'])(
    'removed element nested in itself leaves nothing: %s',
    (name) => {
      const raw = ['script', 'style', 'iframe'].includes(name);
      const inner = raw ? 'secret' : `x<${name}>y</${name}>secret`;
      expect(convert(`<p>a</p><${name}>${inner}</${name}><p>b</p>`)).toBe(lines('a', '', 'b'));
    }
  );

  it('aria-hidden nested: an implied end tag ends a hidden element that is never closed', () => {
    expect(convert('<p>a <span aria-hidden="true">secret<p>b</p>')).toBe(lines('a', '', 'b'));
    expect(convert('<ul><li><i aria-hidden="true">secret<li>b<li><i aria-hidden="true">secret<li>c</ul>')).toBe(
      lines('- b', '- c')
    );
    // A heading ends only when it is the innermost open element, so this one is still inside the span.
    expect(convert('<h2><span aria-hidden="true">secret<h3>secret</h3>')).toBe('');
    expect(convert('<h2 aria-hidden="true">secret<h3>b</h3>')).toBe('### b\n');
  });

  const SCOPES = [
    ['button', '<button>', '</button>'],
    ['object', '<object>', '</object>'],
    ['marquee', '<marquee>', '</marquee>'],
    ['applet', '<applet>', '</applet>'],
    ['foreignObject', '<svg><foreignObject>', '</foreignObject></svg>'],
    ['desc', '<svg><desc>', '</desc></svg>'],
    ['mi', '<math><mi>', '</mi></math>'],
    ['annotation-xml', '<math><annotation-xml encoding="text/html">', '</annotation-xml></math>'],
  ];
  it.each(
    SCOPES.flatMap(([name, open, close]) =>
      ['<p>secret</p>', '<div>secret</div>', '<ul><li>secret</ul>'].map((inner) => [name, open + inner + close])
    )
  )('CORE-HIDDEN-SCOPE: a block in <%s> does not end the hidden paragraph around it: %s', (_name, inner) => {
    expect(convert(`<p aria-hidden="true">secret${inner}secret</p>b`)).toBe('b\n');
  });

  const WRAPPERS = [
    ['<div>', '</div>'], ['<span>', '</span>'], ['<section>', '</section>'], ['<ul><li>', '</li></ul>'],
    ['<blockquote>', '</blockquote>'], ['<a href=/x>', '</a>'], ['<button>', '</button>'], ['<b>', '</b>'],
  ];
  it.each(
    WRAPPERS.flatMap(([open, close]) => [
      `<h2 aria-hidden="true">secret${open}<h3>secret</h3>${close}secret</h2>b`,
      `<h1 aria-hidden="true">secret${open}<h1>secret</h1>${close}secret</h1>b`,
    ])
  )('CORE-HIDDEN-SCOPE: a heading ends only the heading directly around it: %s', (html) => {
    expect(convert(html)).toBe('b\n');
  });

  it.each([
    '<p aria-hidden="true">secret<button></p>secret</button></p>b',
    '<div aria-hidden="true">secret<object></div>secret</object></div>b',
    '<ul><li aria-hidden="true">secret<ul></li>secret</ul>secret</li></ul>b',
    '<a aria-hidden="true" href="/x">secret<object><a href="/y">secret</a></object>secret</a>b',
    '<a aria-hidden="true" href="/x">secret<svg><a href="/y">secret</a></svg>secret</a>b',
    '<p aria-hidden="true">secret<svg><section>secret</section></svg>secret</p>b',
    '<table><tr><td aria-hidden="true">secret<template><tr><td>secret</td></tr></template>secret</td></tr></table>b',
  ])('CORE-HIDDEN-SCOPE: no tag reaches a hidden element outside its scope: %s', (html) => {
    expect(convert(html)).toBe('b\n');
  });

  it.each([
    // A misnested inner pair, and a closing tag that is inside a button or form.
    '<span aria-hidden="true">secret<div><p>x<span>x<div>x</div></span></div>secret</span>b',
    '<span aria-hidden="true">secret<ul><li>x<span>x<li>x</li></span></ul>secret</span>b',
    '<span aria-hidden="true">secret<button><p>x<span>x<p>x</p></span></button>secret</span>b',
    '<span aria-hidden="true">secret<button>secret</span>secret</button>secret</span>b',
    '<span aria-hidden="true">secret<form>secret</span>secret</form>secret</span>b',
    '<i><button aria-hidden="true">secret</i>secret</button></i>b',
    // `</form>` ends only the form.
    '<form><div aria-hidden="true">secret</form>secret</div>b',
    '<form aria-hidden="true">secret<div>secret</form>secret</div>b',
    '<form><form><div aria-hidden="true">secret</form></form>secret</div>b',
    // Table names that are svg or math elements.
    '<table><tr><td aria-hidden="true">secret<svg><td>secret</td></svg>secret</td></tr></table>b',
    '<table><tr><td aria-hidden="true">secret<svg><td/><g><tr>secret</g></svg>secret</td></tr></table>b',
    '<table><caption aria-hidden="true">secret<math><tr>secret</tr></math>secret</caption></table>b',
    '<table><tr><td aria-hidden="true">secret<math><annotation-xml><td>secret</td></annotation-xml></math>secret</td></tr></table>b',
    '<math><td aria-hidden="true">secret</td></math>b',
    // A select is a scope of its own.
    '<p aria-hidden="true">secret<select><div>secret</div></select>secret</p>b',
    '<a aria-hidden="true" href="/x">secret<select><a>secret</a></select>secret</a>b',
    '<option aria-hidden="true">secret<select><option><option>secret</option></option></select>secret</option>b',
    '<table><tr><td aria-hidden="true">secret<select><colgroup>secret</colgroup></select>secret</td></tr></table>b',
    '<optgroup aria-hidden="true">secret<optgroup>secret</optgroup>secret</optgroup>b',
  ])('CORE-HIDDEN-SCOPE: a tag that a browser ignores or takes for another element ends nothing: %s', (html) => {
    expect(convert(html).trim()).toBe('b');
  });

  it.each([
    ['', 'b\n'],
    ['<!-- a --> <!--> <?xml version="1.0"?>\n', 'b\n'],
    ['<!-- unclosed', ''],
    ['<!doctype html>', lines('secret', '', 'secretb')],
    ['\uFEFF<?xml version="1.0"?><!-- a -->\n<!DOCTYPE html>', lines('secret', '', 'secretb')],
  ])('CORE-HIDDEN-SCOPE: a table ends a hidden paragraph only on a page with a doctype: %j', (start, expected) => {
    const html = '<p aria-hidden="true">x<table><tr><td>secret</td></tr></table>secret</p>b';
    expect(page(`${start}<main>${html}</main>`)).toBe(expected);
  });

  it.each([
    ['<p>a<button>x</p><p>b</p>', lines('a', '', 'b')],
    ['<p>a<button>x<p>b</p>', lines('a', '', 'b')],
    ['<p>a<svg>x<section>b</section>', lines('a', '', 'b')],
    ['<svg><desc>x</svg>b', 'b\n'],
    ['<svg><foreignObject><div>x</svg>b', 'b\n'],
    ['<template><table><tr><td>x</template>b', 'b\n'],
    ['<object><p>a</object><p>b', lines('a', '', 'b')],
    ['<span aria-hidden="true">x<button>x</span>b', 'b\n'],
    ['<form aria-hidden="true">x<div>x</form>b', 'b\n'],
    ['<form><div aria-hidden="true">x</form>b', 'b\n'],
    ['<table><tr><td>a<svg>x<td>b</table>', lines('| a | b |', '| --- | --- |')],
  ])('CORE-HIDDEN-SCOPE: an unclosed element does not take the page with it: %s', (html, expected) => {
    expect(convert(html)).toBe(expected);
  });

  it.each([
    ['dt before dd', '<dl><dt aria-hidden="true">secret<dd>b</dl><p>c</p>', ['b', '', 'c']],
    ['dd before dt', '<dl><dd aria-hidden="true">secret<dt>b</dl><p>c</p>', ['b', '', 'c']],
    ['dt before dt', '<dl><dt aria-hidden="true">secret<dt>b</dl><p>c</p>', ['b', '', 'c']],
    ['an unclosed child', '<dl><dt><i aria-hidden="true">secret<dd>b</dl><p>c</p>', ['b', '', 'c']],
    ['a closed child', '<dl><dt><i aria-hidden="true">secret<dd>secret</i></dl><p>c</p>', ['c']],
    ['a nested list', '<dl><dd aria-hidden="true">secret<dl><dt>secret<dd>secret</dl>secret<dt>b</dl><p>c</p>', ['b', '', 'c']],
  ])('aria-hidden nested: dt and dd end an open dt or dd: %s', (_name, html, expected) => {
    expect(convert(html)).toBe(lines(...expected));
  });

  it.each([
    ['dd in a section in a dt', '<dl><dt aria-hidden="true">secret<section><dd>secret</dd></section>secret</dt><dd>b</dl><p>c</p>', ['b', '', 'c']],
    ['dd in a blockquote in a dt', '<dl><dt aria-hidden="true">secret<blockquote><dd>secret</dd></blockquote>secret</dt><dd>b</dl><p>c</p>', ['b', '', 'c']],
    ['li in a section in an li', '<ul><li aria-hidden="true">secret<section><li>secret</li></section>secret</li><li>b</ul><p>c</p>', ['- b', '', 'c']],
  ])('aria-hidden nested: an item inside another block does not end the item around it: %s', (_name, html, expected) => {
    expect(convert(html)).toBe(lines(...expected));
  });

  it.each([
    ['rt before rt', '<p><ruby>a<rt aria-hidden="true">secret<rt>b</ruby></p><p>c</p>', ['a b', '', 'c']],
    ['rp before rt, rt before rp', '<p><ruby>a<rp aria-hidden="true">secret<rt>b<rp aria-hidden="true">secret</ruby> d</p><p>c</p>', ['a b d', '', 'c']],
    ['caption before a row', '<table><caption aria-hidden="true">secret<tr><td>b<td>d</table><p>c</p>', ['| b | d |', '| --- | --- |', '', 'c']],
    ['colgroup before a row', '<table><colgroup aria-hidden="true"><col><tr><td>b<td>d</table><p>c</p>', ['| b | d |', '| --- | --- |', '', 'c']],
    ['option before option', '<select><option aria-hidden="true">secret<option>b</select><p>c</p>', ['b', '', 'c']],
    ['optgroup before optgroup', '<select><optgroup aria-hidden="true"><option>secret<optgroup><option>b</select><p>c</p>', ['b', '', 'c']],
    // The content of a form is left out, the text after it is not.
    ['p before form', '<p aria-hidden="true">secret<form>x</form>b<p>c</p>', ['b', '', 'c']],
    ['p before center', '<p aria-hidden="true">secret<center>b</center><p>c</p>', ['b', '', 'c']],
    ['nobr before nobr', '<p><nobr aria-hidden="true">secret<nobr>b</nobr></p><p>c</p>', ['b', '', 'c']],
    ['button before button', '<button aria-hidden="true">secret<button>x</button>b<p>c</p>', ['b', '', 'c']],
  ])('aria-hidden nested: an omitted end tag does not hide the text after it: %s', (_name, html, expected) => {
    expect(convert(html)).toBe(lines(...expected));
  });

  it.each([
    ['rt in a span in an rt', '<p><ruby>a<rt aria-hidden="true">secret<span>secret<rt>secret</rt></span>secret</rt></ruby>b</p>', 'a b\n'],
    ['rt outside a ruby', '<p>a<rt aria-hidden="true">secret<rt>secret</rt>secret</rt>b</p>', 'ab\n'],
    ['option in a span in an option', '<select><option aria-hidden="true">secret<span>secret<option>secret</option></span>secret</option><option>b</select>', 'b\n'],
    ['caption in a nested table', '<table><caption aria-hidden="true">secret<table><caption>secret<tr><td>secret</table>secret</caption><tr><td>b<td>d</table>', '| b | d |\n| --- | --- |\n'],
  ])('aria-hidden nested: an opener in the way of the parser ends nothing: %s', (_name, html, expected) => {
    expect(convert(html)).toBe(expected);
  });

  it.each([
    ['template', '<template>', '</template>'],
    ['svg', '<svg><foreignObject>', '</foreignObject></svg>'],
    ['button', '<button>', '</button>'],
    ['aria-hidden ancestor', '<div aria-hidden="true"><div>', '</div></div>'],
    ['aria-hidden form', '<form aria-hidden="true">', '</form>'],
  ])('content root: not taken from inside a removed element: %s', (_name, open, close) => {
    const text = 'Enough visible body text to pass the thin-shell check.';
    for (const root of ['main', 'article']) {
      const hidden = `${open}<${root}><p>secret</p></${root}>${close}`;
      expect(page(`<body>${hidden}<p>${text}</p></body>`)).toBe(`${text}\n`);
      expect(page(`<body>${hidden}<${root}>a${hidden}b</${root}>c</body>`)).toBe(
        page(`<body><${root}>a${hidden}b</${root}></body>`)
      );
    }
    expect(page(`<body><p>a</p>${open}<noscript>secret ${text}</noscript>${close}</body>`)).toBe('a\n');
  });

  it('content root: a hidden main, article or body is no root', () => {
    const text = 'Enough visible body text to pass the thin-shell check.';
    expect(page(`<body><p>${text}</p><main aria-hidden="true">secret</main></body>`)).toBe(`${text}\n`);
    expect(page('<main aria-hidden="true">secret</main><main>a<main aria-hidden="true">secret</main>b</main>c')).toBe(
      'ab\n'
    );
    expect(page(`<body aria-hidden="true"><main>secret</main><noscript>${text}</noscript></body>`)).toBe('');
  });

  it('content root: title and metadata inside a template are not those of the page', () => {
    expect(
      page(
        '<template><title>x</title><meta name="description" content="x"><link rel="canonical" href="https://x.example/">' +
          '</template><title>Page</title><meta name="description" content="d"><main>z</main>'
      )
    ).toBe(lines('# Page', '', '> d', '', 'z'));
  });

  it('content root: a form around the whole page is a wrapper, an unclosed hidden element ends before main', () => {
    expect(page('<body><form id="form1"><header>x</header><main>a<form>secret</form></main></form></body>')).toBe('a\n');
    expect(page('<body><p>x <span aria-hidden="true">secret<main>a</main></body>')).toBe('a\n');
  });

  it('a closing tag in a script string or an attribute value closes nothing', () => {
    expect(convert('<div aria-hidden="true"><script>"</div>"</script><i title="</div>">x</i>secret</div><p>b</p>')).toBe('b\n');
  });

  it('body mode: nested nav, header, footer and aside are removed at any depth', () => {
    const text = 'Enough visible body text to pass the thin-shell check.';
    expect(
      page(
        `<body><nav>a<nav>b</nav>secret</nav><header><header>c</header>secret</header><p>${text}</p>` +
          '<div><aside><footer>d</footer>secret</aside></div><footer>e</footer></body>'
      )
    ).toBe(`${text}\n`);
  });

  it('removes a line-number gutter with nested elements and keeps a pre of that class', () => {
    expect(
      convert(
        '<pre class="line-numbers"><code><span class="line-numbers"><span><b>1</b></span><span>2</span></span>const a = 1;</code></pre>'
      )
    ).toBe(lines('```', 'const a = 1;', '```'));
  });
});

describe('xmp content is page text as written', () => {
  it('XMP: plain text reaches the mirror', () => {
    expect(convert('<xmp>Example text</xmp>')).toBe('Example text\n');
    expect(convert('<p>a</p><XMP>Example\ntext</XMP ><p>b</p>')).toBe(lines('a', '', ' Example', 'text', '', 'b'));
  });

  it('XMP: tags and references inside are shown as written and never become markup', () => {
    expect(convert(`<p>a</p><xmp>${LITERAL_IMG} <b>x</b> ${IMG} &amp;lt; [l](javascript:alert(1)) \`c\`</xmp><p>b</p>`)).toBe(
      lines(
        'a',
        '',
        ` ${IMG_TEXT} \\<b>x\\</b> \\&lt;img src=x onerror=alert(1)\\&gt; \\&amp;lt; \\[l\\](javascript:alert(1)) \\\`c\\\``,
        '',
        'b'
      )
    );
    // No tag inside opens or hides anything.
    expect(convert('<xmp><div aria-hidden="true"><script></xmp><p>b</p>')).toBe(
      lines('\\<div aria-hidden="true">\\<script>', '', 'b')
    );
    // Only its own closing tag ends it.
    expect(convert('<xmp>a</xmpx>b</xmp>c')).toBe('a\\</xmpx>b c\n');
  });

  it('XMP: the stand-in for a passed ampersand cannot be typed on the page', () => {
    expect(convert('<xmp>\ufffflt;img src=x&gt;</xmp>')).toBe('\ufffdlt;img src=x\\&gt;\n');
  });

  it('XMP: an unclosed one shows the rest of the page as text', () => {
    expect(page('<body><main><p>a</p><xmp>b <i aria-hidden="true">c</i></main><footer>d</footer></body>')).toBe(
      lines('a', '', ' b \\<i aria-hidden="true">c\\</i>\\</main>\\<footer>d\\</footer>\\</body>')
    );
  });

  it('XMP: a hidden one stays out, and so does one inside a hidden element', () => {
    expect(convert('<p>a</p><xmp aria-hidden="true">secret</xmp><div aria-hidden="true"><xmp>secret</xmp></div><p>b</p>')).toBe(
      lines('a', '', 'b')
    );
    expect(convert('<p>a</p><div aria-hidden="true"><xmp>secret</div><p>secret</p>')).toBe('a\n');
  });

  it('XMP: inside math it is a MathML element, so its content stays out as before', () => {
    // A browser parses the content as markup there, and the hidden element in it is really hidden.
    expect(convert('<p>a</p><math><xmp><span aria-hidden="true">secret</span></xmp></math><p>b</p>')).toBe(lines('a', '', 'b'));
    expect(convert('<p>a</p><math><mi>x</mi><xmp><div aria-hidden="true">secret</div></xmp></math><p>b</p>')).toBe(
      lines('a', '', ' x', '', 'b')
    );
    expect(convert('<p>a</p><svg><xmp><span aria-hidden="true">secret</span></xmp></svg><p>b</p>')).toBe(lines('a', '', 'b'));
    // After the foreign element it is an HTML one again.
    expect(convert('<math><mi>x</mi></math><xmp><b>y</b></xmp>')).toBe('x \\<b>y\\</b>\n');
  });

  it('XMP: inside code its references stay as written', () => {
    expect(convert(`<pre><xmp>${IMG}</xmp></pre>`)).toBe(lines('```', IMG, '```'));
  });

  it('XMP: no live markup outside code on 4,000 composed pages', () => {
    const pieces = [
      '<xmp>', '<xmp>', '</xmp>', '<img src=x onerror=alert(1)>', '<script>', '</script>', '<!--', '&lt;', '&gt;', '&amp;',
      '&#60;', '&lt', 'lt;', '&', '\uffff', '`', '``', '~~~', '\\', '|', '--- | ---', '[', '](', '!', '\n', '&#10;', 'x', ' ',
      '&bsol;', '&grave;', '<br>', '<p>', '</p>', '<code>', '</code>', '<pre>', '</pre>', '<strong>', '<li>', '<blockquote>',
      '</blockquote>', '<h2>', '</h2>', '<a href="x)">', '</a>', '<table><tr><td>', '<td>', '</table>', '<div aria-hidden="true">',
    ];
    let state = 20261226;
    const random = () => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 8) / 16777216;
    };
    let shown = 0;
    for (let run = 0; run < 4000; run += 1) {
      const count = 1 + Math.floor(random() * 20);
      const html = Array.from({ length: count }, () => pieces[Math.floor(random() * pieces.length)]).join('');
      const markdown = convert(html);
      const message = JSON.stringify({ html, markdown });
      const { text, unclosedFence } = outsideCode(markdown);
      expect(unclosedFence, message).toBe(false);
      expect(/[<`\uffff]/.test(text), message).toBe(false);
      expect(/&(?:#|lt|gt|amp)/i.test(text), message).toBe(false);
      shown += Number(markdown.includes('\\<img src=x onerror=alert(1)>'));
    }
    // The pages do reach the text of an xmp: no other piece gives this text.
    expect(shown).toBeGreaterThan(100);
  });
});

describe('link destination', () => {
  it.each([
    ['a closing parenthesis', '"/a)b"', '/a%29b'],
    ['a second link', '"/a) [evil](javascript:alert(1)"', '/a%29%20%5Bevil%5D%28javascript:alert%281%29'],
    ['angle brackets', '"/a<b>&lt;i&gt;"', '/a%3Cb%3E%3Ci%3E'],
    ['spaces and a quoted title', '\'/a b "t"\'', '/a%20b%20%22t%22'],
    ['an encoded newline', '"/a&#10;&#10;&lt;script&gt;"', '/a%3Cscript%3E'],
    ['a raw newline', '"/a\n\n<script>"', '/a%3Cscript%3E'],
    ['a backslash and a backtick', '"/a\\)`b"', '/a%5C%29%60b'],
    ['a query', '"/q?a=1&amp;b=2&c=%20"', '/q?a=1&b=2&c=%20'],
    ['a bare name that would end the destination', '"/q?a=1&amp;rpar&amp;NewLine=2"', '/q?a=1&amp;rpar&amp;NewLine=2'],
    ['bare names that would not', '"/q?a=1&amp;num=2&amp;tab=3&amp;quota=4"', '/q?a=1&num=2&tab=3&quota=4'],
    ['an ampersand that would start a reference', '"/q?a=1&amp;lt;=2"', '/q?a=1&amp;lt;=2'],
    ['single quotes', "'/x'", '/x'],
    ['no quotes', '/x', '/x'],
  ])('link destination: %s', (_name, href, expected) => {
    expect(convert(`<p><a href=${href}>l</a></p>`)).toBe(`[l](${expected})\n`);
    expect(convert(`<a href=${href}>l</a>`)).toBe(`[l](${expected})\n`);
  });

  it('link destination: a label cannot end early', () => {
    expect(convert('<p><a href="/x">a](javascript:alert(1)) [b</a></p>')).toBe(
      '[a\\](javascript:alert(1)) \\[b](/x)\n'
    );
  });

  it.each(['javascript:alert(1)', ' JavaScript:alert(1)', 'java&#9;script:alert(1)', 'vbscript:x', 'data:text/html,x', 'javascript&colon;x',
    // Script URLs only for a reader that decodes references once more.
    'javascript&amp;colon;alert(1)', 'javascript&amp;#58;alert(1)', 'java&amp;Tab;script:alert(1)', '&amp;#0000000106;avascript:x', 'data&amp;#x3a;x',
    // And for one that decodes them a second and a third time.
    'javascript&amp;amp;colon;alert(1)', 'javascript&amp;amp;amp;colon;alert(1)', 'data&amp;amp;amp;#58;x'])(
    'link destination: %s keeps only the label',
    (href) => {
      expect(convert(`<p><a href="${href}">l</a></p>`)).toBe('l\n');
    }
  );
});

describe('markup the browser repairs', () => {
  it('ends paragraphs and items without closing tags and ignores stray ones', () => {
    expect(convert('<p>a<p>b</div></span><ul><li>c<li>d</ul>')).toBe(lines('a', '', 'b', '', '- c', '- d'));
  });

  it('keeps nested lists as whole, flat items', () => {
    expect(convert('<ul><li>one<ul><li>a</li><li>b</li></ul></li><li>two</li></ul>')).toBe(
      lines('- one', '', '- a', '- b', '', '- two').replace(/\n{2,}/g, '\n')
    );
  });

  it('takes the content root and title from markup only', () => {
    expect(page('<!-- <main>x</main> --><script>"<main>y</main>"</script><main>z</main>')).toBe('z\n');
    expect(page('<svg><title>icon</title></svg><title>Page</title><main>z')).toBe(lines('# Page', '', 'z'));
  });

  it('a self-closing title inside svg does not swallow the page', () => {
    expect(convert('<svg><title/><path d="x"/></svg><p>a</p>')).toBe('a\n');
  });

  it('finds the meta description with any attribute order and quoting', () => {
    for (const meta of ['content="d" name="description"', "name='description' content='d'", 'name=Description content=d']) {
      expect(page(`<meta ${meta}><main>z</main>`)).toBe(lines('> d', '', 'z'));
    }
  });

  it('a closing tag inside a cell closes nothing outside the table', () => {
    expect(convert('<div aria-hidden="false"><table><tr><td>a</div></td><td>b</td></tr></table>c</div>')).toBe(
      lines('| a | b |', '| --- | --- |', '', 'c')
    );
  });

  it('does not multiply a long table by one wide row', () => {
    const markdown = convert(
      `<table><tr><td colspan="100">a</td></tr>${'<tr><td>b</td></tr>'.repeat(1000)}</table>`
    );
    expect(markdown.length).toBeLessThan(10_000);
    expect(markdown.split('\n')[2]).toBe('| b |');
  });
});

describe('N1: input size', () => {
  it('N1: a page longer than the limit has no mirror instead of ending the process', () => {
    // 44 MB of this used to be a fatal V8 error ("invalid size"), which nothing can catch.
    // Only lengths are compared, so that a failure does not print the page.
    expect(convert('-|'.repeat(22 * 1024 * 1024)).length).toBe(0);
    const html = `<link rel="canonical" href="https://e.com/a"><main>${'x'.repeat(MAX_PAGE_LENGTH)}</main>`;
    expect(page(html).length).toBe(0);
    expect(resolveMarkdownCanonicalUrl({ html })).toBe('https://e.com/a');
  });

  it('N1: a page at the limit is written', { timeout: 60_000 }, () => {
    const inner = 'ab '.repeat((MAX_PAGE_LENGTH - 16) / 3);
    const html = `<main>${inner}</main>`;
    expect(html.length).toBeLessThanOrEqual(MAX_PAGE_LENGTH);
    expect(page(html).length).toBe(inner.length);
  });

  it.each(['option', 'optgroup'])('N1: an <%s> with nothing open around it does not end the process', (name) => {
    for (const html of [`<${name}>a`, `<main><${name}>a</main>`, `<main><${name}>a</${name}></main>`]) {
      expect(page(html), html).toBe(html.includes('<main>') ? 'a\n' : '');
    }
    expect(page(`<body><main><p>text</p><${name}>a</${name}></main></body>`)).toContain('text');
    expect(page(`<body><p>Some page text here.</p><${name} label=x></${name}></body>`)).toBe('Some page text here.\n');
  });

  it('N1: no order of tags ends the process', () => {
    const names = [
      'li', 'ul', 'dt', 'dd', 'dl', 'p', 'div', 'span', 'a', 'nobr', 'button', 'select', 'option', 'optgroup', 'datalist',
      'ruby', 'rb', 'rt', 'rtc', 'rp', 'table', 'caption', 'colgroup', 'col', 'tr', 'td', 'tbody', 'template', 'h2',
      'main', 'form', 'pre', 'code', 'svg', 'textarea', 'body', 'br',
    ];
    let state = 20261225;
    const random = (below: number) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return Math.floor(((state >>> 8) / 16777216) * below);
    };
    for (let run = 0; run < 8000; run += 1) {
      const soup = Array.from({ length: 1 + random(12) }, () => {
        const name = names[random(names.length)];
        return [`<${name}>`, `<${name} aria-hidden="true">`, `</${name}>`, 'x'][random(4)];
      }).join('');
      const html = run % 2 ? `<main>${soup}</main>` : soup;
      expect(() => page(html), html).not.toThrow();
    }
  });

  it('N1: colspan cannot multiply a page without end', { timeout: 60_000 }, () => {
    const html = `<main>${'<table><tr><td colspan="100">x</table>'.repeat(27_000)}</main>`;
    // About 900 characters for each table, had every one its 100 columns.
    expect(page(html).length).toBeLessThan(4_000_000);
    expect(convert('<table><tr><td colspan="3">a<tr><td>b<td>c<td>d</table>')).toBe(
      lines('| a |  |  |', '| --- | --- | --- |', '| b | c | d |')
    );
  });
});
