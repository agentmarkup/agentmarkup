import { describe, expect, it } from 'vitest';

import { generatePageMarkdown } from '../src/generators/markdown.js';
import { expectLinear } from './helpers/linear.js';

const main = (inner: string) => `<html><head><title>t</title></head><body><main>${inner}</main></body></html>`;
const repeat = (unit: string, tail = '') => (size: number) =>
  main(unit.repeat(Math.ceil(size / unit.length)) + tail);
const inParagraph = (unit: string, tail = '') => (size: number) =>
  main(`<p>${unit.repeat(Math.ceil(size / unit.length))}${tail}</p>`);
const nested = (open: string, close: string) => (size: number) => {
  const count = Math.ceil(size / (open.length + close.length));
  return main(`${open.repeat(count)}x${close.repeat(count)}`);
};
const bare = (unit: string) => (size: number) => unit.repeat(Math.ceil(size / unit.length));

const SHAPES: Record<string, (size: number) => string> = {
  '< run': repeat('<'),
  'unclosed p': repeat('<p>x'),
  'unclosed li': repeat('<li>x'),
  'unclosed h1': repeat('<h1>x'),
  'unclosed a': repeat('<a href="x">'),
  'unclosed code': inParagraph('<code>x'),
  'unclosed strong': inParagraph('<strong>x'),
  'unclosed pre': repeat('<pre>x'),
  'unclosed script': repeat('<script>'),
  'unclosed comment': repeat('<!--'),
  'aria-hidden openers': repeat('<i aria-hidden="true">'),
  'nested aria-hidden': nested('<div aria-hidden="true">', '</div>'),
  'gutter openers': repeat('<span class="line-numbers">'),
  'nested layout tables': nested('<table><tr><td>', '</td></tr></table>'),
  'nested data tables': repeat('<table><tr><td>a<td>'),
  'links nested through cells': repeat('<a href="x">t<table><tr><td>'),
  'nested divs': nested('<div>', '</div>'),
  'openers, then stray closers': (size) => main('<div>'.repeat(size / 10) + '</span>'.repeat(size / 14)),
  'nested quotes and lists': repeat('<blockquote><ul><li>'),
  'entity run': inParagraph('&amp;'),
  'ampersand run': inParagraph('&'),
  'ampersand letters': inParagraph('&a'),
  'backslash run': inParagraph('\\'),
  'backslash run in a cell': (size) => main(`<table><tr><td>${'\\'.repeat(size)}<td>b</table>`),
  'backtick run': inParagraph('`'),
  'tilde run': inParagraph('~~ '),
  'backticks in code': (size) => main(`<p><code>${'` '.repeat(size / 2)}</code></p>`),
  'space run': inParagraph(' ', 'x'),
  'no-break space run': inParagraph('\u00a0', 'x'),
  'newline run': inParagraph('\n', 'x'),
  'space and punctuation': inParagraph(' ,'),
  'typed quote markers': inParagraph('&gt;', '-|'),
  'links in one paragraph': inParagraph('<a href="/x">l</a> '),
  'line breaks': inParagraph('x<br>'),
  'wide cells': repeat('<table><tr><td colspan="100">x</td></tr></table>'),
  'one row of cells': (size) => main(`<table><tr>${'<td>x'.repeat(size / 5)}</table>`),
  'one row of cells full of pipes': (size) => main(`<table><tr>${'<td>|\\| |'.repeat(size / 9)}</table>`),
  'pipes in one overflow cell': (size) => main(`<table><tr>${'<td>x'.repeat(100)}<td>${'|'.repeat(size)}</table>`),
  'pipes in a caption': (size) => main(`<table><caption>${'| - '.repeat(size / 4)}</caption><tr><td>a<td>b</table>`),
  'tags with a stray quote': repeat("<td title=\"x><p title='y>"),
  'long href': (size) => main(`<a href="${'()'.repeat(size / 2)}">l</a>`),
  'spaces inside an href': (size) => main(`<a href="a${' '.repeat(size)}b">l</a>`),
  'attribute list': (size) => main(`<div ${'a=b '.repeat(size / 4)}>x</div>`),
  'distinct attributes': (size) => main(`<p ${Array.from({ length: size / 10 }, (_, i) => `a${i}=1`).join(' ')}>x</p>`),
  'distinct attributes, then one that is read': (size) =>
    main(`<p ${Array.from({ length: size / 10 }, (_, i) => `a${i}=1`).join(' ')} aria-hidden="true">x</p>`),
  'repeated read attributes': (size) => main(`<p ${'aria-hidden="false" class=a '.repeat(size / 28)}>x</p>`),
  'code spans of references': inParagraph('<code>&amp;#96;</code>'),
  'references in one code span': (size) => main(`<p><code>${'&amp;#10;'.repeat(size / 9)}</code></p>`),
  'line break references in text': inParagraph('&amp;#10;-|'),
  'labels without a destination': inParagraph('&amp;<a href="">lt;</a>'),
  'bare reference names in text': inParagraph('&amp;bsol&amp;newline'),
  'delimiter characters': repeat('-|'),
  'unclosed hidden items, then stray closers': (size) =>
    main(`<ul>${'<li><i aria-hidden="true">x'.repeat(size / 54)}</ul>${'</i><p>'.repeat(size / 14)}`),
  'unclosed hidden items': repeat('<li><i aria-hidden="true">x'),
  'items inside sections': repeat('<li><section>'),
  'unclosed ruby parts': (size) => main(`<ruby>${'<rt><p aria-hidden="true">x'.repeat(size / 27)}</ruby>${'</p>'.repeat(size / 27)}`),
  'ruby parts that cannot end': (size) => main(`<ruby>${'<rt><b>'.repeat(size / 7)}`),
  'unclosed options': (size) => main(`<select>${'<optgroup><option>x'.repeat(size / 19)}`),
  'unclosed buttons': repeat('<button>x'),
  'unclosed captions': repeat('<table><caption>x<colgroup>'),
  'tables ending items': repeat('<ul><li><table><tr><td>a<td>b</table></li>x'),
  'title openers': bare('<title>'),
  'meta openers': bare('<meta name="description" '),
  'canonical openers': bare('<link rel="canonical" '),
  'main openers': bare('<main>'),
  'hidden main openers': bare('<template><main>'),
  'noscript openers': (size) => `<body>${'<noscript>'.repeat(size / 10)}`,
  'noscript pairs': (size) => `<body>${'<noscript>x</noscript>'.repeat(size / 22)}`,
};

function time(html: string): number {
  const start = performance.now();
  generatePageMarkdown({ html });
  return performance.now() - start;
}

describe('generatePageMarkdown in linear time', () => {
  // Four times the input: linear work takes about 4 times as long, quadratic work 16 times.
  it.each(Object.keys(SHAPES))('linear time: %s', { timeout: 60_000 }, (name) => {
    const small = SHAPES[name](250_000);
    const large = SHAPES[name](1_000_000);
    const allowed = 10 * Math.max(20, Math.min(time(small), time(small)));
    let measured = time(large);
    // A busy machine can stall one run, not three.
    for (let retry = 0; retry < 2 && measured >= allowed; retry += 1) {
      measured = Math.min(measured, time(large));
    }
    expect(measured).toBeLessThan(allowed);
    expect(measured).toBeLessThan(5000);
  });

  it.each(['< run', 'unclosed p', 'aria-hidden openers', 'nested data tables', 'nested divs', 'entity run'])(
    'linear time: 5 MB of %s',
    { timeout: 60_000 },
    (name) => {
      expect(time(SHAPES[name](5_000_000))).toBeLessThan(10_000);
    }
  );

  // Text that is shown as written: every character of it reaches the escaper.
  it.each<[string, (size: number) => string]>([
    ['openers', repeat('<xmp>')],
    ['pairs', repeat('<xmp>x</xmp>')],
    ['closing tags of longer names', (size) => main(`<xmp>${'</xmpx'.repeat(size / 6)}`)],
    ['references', (size) => main(`<xmp>${'&amp;lt;'.repeat(size / 8)}</xmp>`)],
    ['tags', (size) => main(`<xmp>${'<b aria-hidden="true">'.repeat(size / 22)}</xmp>`)],
    ['lines', (size) => main(`<xmp>${'`\n'.repeat(size / 2)}</xmp>`)],
    ['one in a cell', (size) => main(`<table><tr><td><xmp>${'|\\'.repeat(size / 2)}</xmp><td>b</table>`)],
  ])('linear time: xmp %s', (_, make) => {
    expectLinear(make, (html) => generatePageMarkdown({ html }));
  });

  it('deep nesting does not overflow the stack', { timeout: 60_000 }, () => {
    expect(generatePageMarkdown({ html: SHAPES['nested divs'](11_000_000) })).toContain('x');
    expect(generatePageMarkdown({ html: SHAPES['nested layout tables'](3_400_000) })).toContain('x');
  });
});
