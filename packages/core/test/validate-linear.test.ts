import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { patchRobotsTxt } from '../src/generators/robots-txt.js';
import { injectHeadContent } from '../src/html.js';
import { inlineLinkEnd, scanMarkdownLinks } from '../src/linear-text.js';
import { checkStaticOutputWithoutConfig, processStaticOutput } from '../src/node.js';
import type { ValidationResult } from '../src/types.js';
import { validateLlmsTxt, validateLlmsTxtLocalLinks } from '../src/validation/llms-txt.js';
import { markdownBodyText, validateMarkdownContent } from '../src/validation/markdown.js';
import { expectLinear } from './helpers/linear.js';

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function compose(random: () => number, pieces: readonly string[], max: number): string {
  let out = '';
  const count = Math.floor(random() * max);
  for (let i = 0; i < count; i += 1) {
    out += pieces[Math.floor(random() * pieces.length)];
  }
  return out;
}

const run = (unit: string, tail = '') => (size: number) => unit.repeat(Math.floor(size / unit.length)) + tail;

// The implementations before the scanners, kept as oracles.

const oldLinkPattern = () => /\[((?:\\.|[^\]\\])*)\]\(([^)]*)\)/g;
const oldLocalLinkPattern = () =>
  /\[((?:\\.|[^\]\\])*)\]\((\s*(?:<[^<>]*>|(?:[^\s()]|\([^\s()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*|[^)]*)\)/g;

function* oldLinesOutsideCode(lines: string[]): Generator<string> {
  let fence = '';
  for (const rawLine of lines) {
    const marker = rawLine.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && rawLine.trim() === marker) fence = '';
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    yield rawLine.replace(/`[^`]+`/g, 'code');
  }
}

function oldValidateLlmsTxt(content: string): ValidationResult[] {
  const results: ValidationResult[] = [];
  const lines = (content.charCodeAt(0) === 0xfeff ? content.slice(1) : content).split('\n');
  if (!lines.find((line) => line.trim() !== '')?.startsWith('# ')) {
    results.push({ severity: 'error', message: 'llms.txt must start with an H1 heading (# Site Name)' });
  }
  let links = 0;
  let bare = 0;
  let inLinkSection = false;
  for (const line of oldLinesOutsideCode(lines)) {
    if (line.startsWith('## ')) inLinkSection = true;
    for (const [raw, title, url] of line.matchAll(oldLinkPattern())) {
      links += 1;
      if (!title.trim()) results.push({ severity: 'warning', message: `llms.txt has link with empty title: ${raw}` });
      if (!url.trim()) results.push({ severity: 'error', message: `llms.txt has link with empty URL: ${raw}` });
    }
    const isListItem = inLinkSection && /^\s*(?:[-*+]|\d+[.)])\s+/.test(line);
    if (isListItem && /https?:\/\/\S/.test(line.replace(oldLinkPattern(), ''))) bare += 1;
  }
  if (!inLinkSection) results.push({ severity: 'warning', message: 'llms.txt has no sections (## headings)' });
  if (bare > 0) {
    const word = bare === 1 ? 'line' : 'lines';
    results.push({
      severity: 'warning',
      message:
        links === 0
          ? `llms.txt links use plain-text URLs instead of Markdown links (found ${bare} bare-URL list ${word}, 0 Markdown links). The llms.txt spec and tools like Google Lighthouse expect "- [Label](https://example.com)" link syntax.`
          : `llms.txt mixes Markdown links with ${bare} plain-text URL list ${word}. Convert bare "- Label: https://example.com" lines to "- [Label](https://example.com)" so every link parses as Markdown.`,
    });
  }
  return results;
}

/** The hrefs the local-link check asked about or skipped, as the old regexes read them. */
function oldLocalLinkResults(content: string): ValidationResult[] {
  const missing = new Set<string>();
  for (const line of oldLinesOutsideCode(content.split('\n'))) {
    for (const match of line.matchAll(oldLocalLinkPattern())) {
      const [, bracketed, plain] = match[2].trim().match(/^(?:<([^>]*)>|(\S+))/) ?? [];
      const href = bracketed ?? plain;
      if (href && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|[?#])/i.test(href)) missing.add(href);
    }
  }
  return [...missing].map((href) => ({
    severity: 'warning',
    message: `llms.txt links to ${href} but no matching file exists in the directory`,
  }));
}

const oldBodyText = (body: string) =>
  body
    .replace(/```[^\n]*\n([\s\S]*?)```/g, ' $1 ')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*_~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const LINK_PIECES = [
  '[', ']', '(', ')', '\\', '\\[', '\\]', '\\\\', 'a', ' ', '`x`', 'https://e.com/a', '\r', '\u2028', '\u2029',
  '- ', '[t](u)', '[]()', '[t]()', '](', '[[', ']]', '\\\r', '\u{1F600}', '`',
];

describe('llms.txt links', () => {
  const SHAPES: Array<[string, (size: number) => string]> = [
    ['[x](', run('[x](')],
    ['[', run('[')],
    ['\\[', run('\\[')],
    ['- [a](', run('- [a](')],
    ['[a] then (', run('[a]', '(')],
    ['[ then ]x', run('[', ']x')],
    ['[ then backslash', run('[', '\\')],
    ['[a\\ before a carriage return', run('[a\\\r')],
    ['closed links', run('[x](y) ')],
    ['[x]( then a run of (', (size) => `[x](${'('.repeat(size)})`],
    ['[x](( ', run('[x](( ')],
    ['[x]((a) and one ) at the end', run('[x]((a', ')')],
    ['balanced groups before an unbalanced one', (size) => `[x](${'(a)'.repeat(size / 3)}(`],
    ['links inside a destination that never closes', (size) => `[x](${'[x](b)'.repeat(size / 6)}(`],
    ['one long title', (size) => `[x](a "${'('.repeat(size)}")`],
    ['a long title that never closes', (size) => `[x](a "${'b '.repeat(size / 2)})`],
    ['titles that never close', run('[x](a "b) ')],
    ['titles in both quotes', run(`[x](a "b) [x](a 'b) `)],
    ['titles in parentheses', run('[x](a (b ')],
    ['titles that end in the next link', run('[x](a "', ')')],
    ['blanks after a title', (size) => `[x](a "b"${' '.repeat(size)}c)`],
    ['blanks before a destination', (size) => `[x](${' '.repeat(size)}(b c)d)`],
    ['< destinations that never close', run('[x](<a) ')],
  ];

  it.each(SHAPES)('CORE-LINEAR-VALIDATE: validateLlmsTxt reads a line in linear time: %s', (_, make) => {
    expectLinear((size) => `# T\n\n## S\n\n- ${make(size)}\n`, validateLlmsTxt);
  });

  it.each(SHAPES)('CORE-LINEAR-VALIDATE: validateLlmsTxtLocalLinks reads a line in linear time: %s', (_, make) => {
    expectLinear((size) => `# T\n\n## S\n\n- ${make(size)}\n`, (text) => validateLlmsTxtLocalLinks(text, () => true));
  });

  it('CORE-LINEAR-VALIDATE: scanMarkdownLinks returns the matches of the old regex', () => {
    const random = seeded(101);
    let mismatch: string | null = null;
    let hits = 0;
    for (let round = 0; round < 300_000 && mismatch === null; round += 1) {
      const line = compose(random, LINK_PIECES, 15);
      const expected = [...line.matchAll(oldLinkPattern())].map((match) => ({
        index: match.index,
        raw: match[0],
        title: match[1],
        url: match[2],
      }));
      hits += expected.length;
      if (JSON.stringify(scanMarkdownLinks(line)) !== JSON.stringify(expected)) mismatch = line;
    }
    expect(mismatch).toBeNull();
    expect(hits).toBeGreaterThan(10_000);
  });

  it('CORE-LINEAR-VALIDATE: inlineLinkEnd ends links where the regex of the local-link check did', () => {
    const random = seeded(127);
    const pieces = [
      '[a](', '[a](', '](', '[', ']', '(', '(', ')', ')', '<', '>', '"', "'", ' ', ' ', '\u00a0', 'b', 'c.md', '\\',
      '(1)', ' "t"', " 't'", ' (t)', '<b c>',
    ];
    let mismatch: string | null = null;
    let differs = 0;
    for (let round = 0; round < 400_000 && mismatch === null; round += 1) {
      const line = (random() < 0.7 ? '[a](' : '') + compose(random, pieces, 14);
      const expected = [...line.matchAll(oldLocalLinkPattern())].map((match) => ({
        index: match.index,
        raw: match[0],
        title: match[1],
        url: match[2],
      }));
      const actual = JSON.stringify(scanMarkdownLinks(line, inlineLinkEnd));
      if (actual !== JSON.stringify(expected)) mismatch = line;
      if (actual !== JSON.stringify(scanMarkdownLinks(line))) differs += 1;
    }
    expect(mismatch).toBeNull();
    expect(differs).toBeGreaterThan(10_000);
  });

  it('CORE-LINEAR-VALIDATE: the validators give the results of the old regexes', () => {
    const random = seeded(103);
    const pieces = [
      ...LINK_PIECES, '\n', '\n', '\n- ', '\n1. ', '\n## S\n', '# T\n', '\n```\n', '\n~~~\n', '\uFEFF',
      '[a](/b.md)', '[a](<b c.md> "t")', '[a](b(1).md "(")', '- [a](x) https://e.com/b\n', ': http://e.com ',
    ];
    let mismatch: string | null = null;
    let findings = 0;
    for (let round = 0; round < 30_000 && mismatch === null; round += 1) {
      const text = (random() < 0.7 ? '# T\n\n## S\n\n- ' : '') + compose(random, pieces, 30);
      const expected = [oldValidateLlmsTxt(text), oldLocalLinkResults(text)];
      findings += expected[0].length + expected[1].length;
      const actual = [validateLlmsTxt(text), validateLlmsTxtLocalLinks(text, () => false)];
      if (JSON.stringify(actual) !== JSON.stringify(expected)) mismatch = text;
    }
    expect(mismatch).toBeNull();
    expect(findings).toBeGreaterThan(10_000);
  });

  it('CORE-LINEAR-VALIDATE: a link after a hostile run is still read', () => {
    const asked: string[] = [];
    const text = `# T\n\n## S\n\n- ${'['.repeat(100_000)}]x [ok](/ok.md) []() ${'[a]'.repeat(100_000)}\n`;
    validateLlmsTxtLocalLinks(text, (path) => asked.push(path) > 0);
    expect(asked).toEqual(['ok.md']);
    expect(validateLlmsTxt(text).map((result) => result.message)).toEqual([
      'llms.txt has link with empty title: []()',
      'llms.txt has link with empty URL: []()',
    ]);
  });
});

describe('mirror text', () => {
  it.each<[string, (size: number) => string]>([
    ['[ then ]x', run('[', ']x')],
    ['[a](', run('[a](')],
    ['[', run('[')],
    ['backticks', run('`')],
    ['fences without a line break', run('```x ')],
    ['unclosed fences', run('```x\n')],
    ['backtick and line break', run('`a\n')],
    ['[]', run('[]')],
    ['[a]()', run('[a]()')],
    ['closed links', run('[a](b)')],
  ])('CORE-LINEAR-VALIDATE: validateMarkdownContent reads a mirror in linear time: %s', (_, make) => {
    expectLinear(
      (size) => `# T\n\n> d\n\nSource: https://e.com/\n\n${make(size)}\n`,
      (text) => validateMarkdownContent(text)
    );
  });

  it('CORE-LINEAR-VALIDATE: the counted text is what the old regexes produced', () => {
    const random = seeded(107);
    const pieces = [
      '[', ']', '(', ')', '`', '```', '````', '\n', 'a', ' ', '\\', '[x](y)', '[x]', '](', '()', '[]', '```js\n', 'b\n',
      '$1', '$&', '# ', '> ', '-', '\r', '\u2028',
    ];
    let mismatch: string | null = null;
    for (let round = 0; round < 300_000 && mismatch === null; round += 1) {
      const body = compose(random, pieces, 17);
      if (markdownBodyText(body) !== oldBodyText(body)) mismatch = body;
    }
    expect(mismatch).toBeNull();
  });
});

describe('generator helpers', () => {
  it.each<[string, (size: number) => string]>([
    ['<body openers', run('<body ')],
    ['<body openers after </head openers', (size) => run('</head ')(size / 2) + run('<body ')(size / 2)],
    ['</head and blanks', run(' ', 'x')],
  ])('CORE-LINEAR-VALIDATE: injectHeadContent finds its place in linear time: %s', (_, make) => {
    expectLinear((size) => `<html></head${make(size)}`, (html) => injectHeadContent(html, '<x>'));
  });

  it('CORE-LINEAR-VALIDATE: injectHeadContent writes where the old regexes did', () => {
    const random = seeded(109);
    const pieces = [
      '<body', '<BODY', ' ', '>', 'x', '<bodyx', '<body-', '<body_', '<', 'class="a>b"', '\n', '</body>', '</head', '</HEAD >',
    ];
    let mismatch: string | null = null;
    for (let round = 0; round < 200_000 && mismatch === null; round += 1) {
      const html = compose(random, pieces, 11);
      const at = (/<\/head\s*>/i.exec(html) ?? /<body\b[^>]*>/i.exec(html))?.index;
      const expected = at === undefined ? `${html}\n$&` : `${html.slice(0, at)}$&\n${html.slice(at)}`;
      if (injectHeadContent(html, '$&') !== expected) mismatch = html;
    }
    expect(mismatch).toBeNull();
  });

  const END = '# END agentmarkup Content-Signal';
  const BLOCK = `# BEGIN agentmarkup Content-Signal\nold\n${END}\n`;

  it.each([
    ['a new block', 'User-agent: *\nAllow: /\n'],
    ['a replaced block', BLOCK],
  ])('CORE-LINEAR-VALIDATE: patchRobotsTxt trims line breaks in linear time: %s', (_, head) => {
    expectLinear(
      (size) => `${head}Sitemap: /s.xml${'\n'.repeat(size)}# end`,
      (robots) => patchRobotsTxt(robots, {}, { enabled: true })
    );
  });

  it('CORE-LINEAR-VALIDATE: patchRobotsTxt trims what the old regex trimmed', () => {
    const random = seeded(113);
    const pieces = ['\n', '\n\n', '\r\n', ' ', 'User-agent: *\n', 'Allow: /\n', 'Allow: /', '# c', BLOCK];
    const block = patchRobotsTxt('x', {}, { enabled: true }).split(`${END}\n`)[0] + END;
    for (let round = 0; round < 2000; round += 1) {
      // A non-blank start, since an empty file becomes the default one.
      const robots = `# r\n${compose(random, pieces, 10)}`;
      const start = robots.indexOf('# BEGIN agentmarkup Content-Signal');
      const expected =
        start === -1
          ? `${block}\n\n${robots}`
          : [
              robots.slice(0, start).trimEnd(),
              block,
              robots.slice(robots.indexOf(END) + END.length).trimStart(),
            ].filter(Boolean).join('\n\n');
      expect(patchRobotsTxt(robots, {}, { enabled: true })).toBe(`${expected.replace(/\n+$/, '')}\n`);
    }
  });
});

describe('whole builds', () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  const page = (inner: string) =>
    `<!doctype html><html><head><title>Home</title></head><body><main><p>${inner}</p></main></body></html>`;

  async function expectLinearSite(
    make: (size: number) => Record<string, string>,
    process: (outDir: string) => Promise<unknown>
  ): Promise<void> {
    for (const size of [16_384, 65_536, 262_144]) {
      const root = await mkdtemp(join(tmpdir(), 'agentmarkup-linear-'));
      roots.push(root);
      const outDir = join(root, 'out');
      await mkdir(outDir);
      for (const [file, content] of Object.entries(make(size))) await writeFile(join(outDir, file), content, 'utf8');
      const started = performance.now();
      await process(outDir);
      const ms = performance.now() - started;
      if (ms > 2000) throw new Error(`superlinear: ${ms.toFixed(0)} ms at size ${size} (budget 2000 ms)`);
    }
  }

  const config = {
    site: 'https://example.com',
    name: 'S',
    llmsTxt: { sections: [{ title: 'Docs', entries: [{ title: 'Home', url: '/' }] }] },
    llmsFullTxt: { enabled: true },
    markdownPages: { enabled: true },
  };

  it.each<[string, (size: number) => string]>([
    ['[ then ]x', run('[', ']x')],
    ['[x](', run('[x](')],
    ['backticks', run('`')],
  ])(
    'CORE-LINEAR-VALIDATE: a page with a run in its text is built in linear time: %s',
    { timeout: 60_000 },
    async (_, make) => {
      await expectLinearSite(
        (size) => ({ 'index.html': page(make(size)) }),
        (outDir) => processStaticOutput(config, { outDir, mode: 'generate' })
      );
    }
  );

  it('CORE-LINEAR-VALIDATE: a check of a hostile llms.txt is linear', { timeout: 60_000 }, async () => {
    await expectLinearSite(
      (size) => ({ 'index.html': page('Home'), 'llms.txt': `# S\n\n## Docs\n\n- ${run('[x](')(size)}\n` }),
      checkStaticOutputWithoutConfig
    );
  });
});
