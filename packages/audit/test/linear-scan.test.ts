import { findBlockedCrawlers, validateLlmsTxt } from '@agentmarkup/core';
import { describe, expect, it } from 'vitest';
import { normalizeBodyForComparison, visibleText } from '../src/analyzers/site-checks.js';
import {
  collapseRobotsBlanks,
  collectTags,
  declaresSitemap,
  defuseLlmsTxtBrackets,
  findTitleText,
  hasEmptyRootContainer,
  hasNonEmptyContentAttr,
  relHasAlternate,
  robotsFieldValue,
  trimTrailingSlashes,
} from '../src/linear-scan.js';

/**
 * The regexes the linear helpers replaced, kept as an oracle. They are
 * superlinear, so they only ever see the short strings generated below.
 */
const before = {
  stripTags: (s: string) =>
    s
      .replace(/<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  normalizeBodyForComparison: (s: string) =>
    s
      .replace(/<head\b[\s\S]*?<\/head>/gi, ' ')
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase(),
  emptyRoot: (s: string) =>
    /<(?:div|main)\b[^>]*\bid=(['"])(?:root|app|__next|__nuxt|svelte)\1[^>]*>\s*<\/(?:div|main)>/i.test(s),
  title: (s: string) => /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1] ?? null,
  meta: (s: string) => s.match(/<meta\b[^>]*>/gi) ?? [],
  link: (s: string) => s.match(/<link\b[^>]*>/gi) ?? [],
  content: (s: string) => /\bcontent=["'][^"']*\S[^"']*["']/i.test(s),
  rel: (s: string) => /\brel=["']?[^"'>]*\balternate\b/i.test(s),
  sitemap: (s: string) => /^\s*sitemap\s*:/im.test(s),
  robotsField: (s: string) => s.trim().match(/^user-agent\s*:\s*(.+)$/i)?.[1] ?? null,
  trailingSlashes: (s: string) => s.replace(/\/+$/, ''),
};

const HTML_TOKENS = [
  '<', '>', '</', '<>', 'script', 'style', 'head', 'div', 'main', 'title', 'meta', 'link',
  ' ', '\n', '\t', '\r', ' id="root"', " id='app'", ' data-id="svelte"', 'x', 'Y', '\u0130',
  '<!--', '-->', '<!-- a -->', '<script>', '<SCRIPT src=a>', '</script>', '</SCRIPT>',
  '<script-x>', '<style>', '</style>', '<noscript>', '</noscript>', '<template>', '</template>',
  '<head>', '</head>', '<div id="root">', '<main id="__next" class=a>', '</div>', '</main>',
  ' rel=', ' rel="', 'alternate', 'canonical', '"', "'", ' content="', " content='",
  ' name=description', ' type=text/markdown', '<title>', '<title lang=en>', '</title>',
  '</TITLE>', '<meta', '<link', 'sitemap', 'Sitemap', ':', '\uFEFF',
];
const ATTRIBUTE_TOKENS = [
  '<link', '<meta', ' ', '\n', '"', "'", '>', 'x', '=', ' rel=', 'rel="', "rel='", 'alternate',
  'alternates', ' content="', "content='", 'content=',
];
const ROBOTS_TOKENS = [
  'user-agent', 'User-Agent', 'sitemap', 'Sitemap', ':', ' ', '\t', '\n', '\r', '\u2028',
  '\u2029', '\u00a0', '\uFEFF', 'x', '#',
];

const RULE_TOKENS = [
  'User-agent:', 'Disallow:', 'Allow:', 'GPTBot', '*', '/', '\n', ' ', '  ', '\t', '\u2028', '\r', '#',
  'User-agent:  GPTBot\n', '\nDisallow: \t/', '\nAllow:   /',
];
// A line that starts with one of these is a list item in a link section.
const LLMS_TOKENS = [
  '[', '[', ']', '](', '(', ')', '\\', '`', '```', '~~~', '\n', '\n## ', '\n- ', '\n```\n', 'x', ' ', '\r', '\u2028',
  '[a](b)', '[]()', '[a]()', '[](b)', 'https://a', '`[`',
];
const blocked = (s: string) => findBlockedCrawlers(s, { GPTBot: 'allow' }, { includeManaged: true });

/** Deterministic strings of 0-15 tokens (LCG with a fixed seed). */
function* samples(tokens: readonly string[], count: number): Generator<string> {
  let seed = 12345;
  const next = (below: number) => {
    seed = (seed * 1103515245 + 12345) % 0x80000000;
    return Math.floor((seed / 0x80000000) * below);
  };
  for (let i = 0; i < count; i += 1) {
    yield Array.from({ length: next(16) }, () => tokens[next(tokens.length)]).join('');
  }
}

describe('N2 helpers return what the pre-fix regexes returned', () => {
  it.each<[string, readonly string[], (s: string) => unknown, (s: string) => unknown]>([
    ['stripTags', HTML_TOKENS, before.stripTags, (s) => visibleText(s)],
    ['normalizeBodyForComparison', HTML_TOKENS, before.normalizeBodyForComparison, normalizeBodyForComparison],
    ['hasEmptyRootContainer', HTML_TOKENS, before.emptyRoot, hasEmptyRootContainer],
    ['findTitleText', HTML_TOKENS, before.title, findTitleText],
    ['collectTags meta', HTML_TOKENS, before.meta, (s) => collectTags(s, 'meta')],
    ['collectTags link', HTML_TOKENS, before.link, (s) => collectTags(s, 'link')],
    ['hasNonEmptyContentAttr', ATTRIBUTE_TOKENS, before.content, hasNonEmptyContentAttr],
    ['relHasAlternate', ATTRIBUTE_TOKENS, before.rel, relHasAlternate],
    ['declaresSitemap', ROBOTS_TOKENS, before.sitemap, declaresSitemap],
    ['robotsFieldValue', ROBOTS_TOKENS, before.robotsField, (s) => robotsFieldValue(s.trim(), 'user-agent')],
    ['defuseLlmsTxtBrackets', LLMS_TOKENS, validateLlmsTxt, (s) => validateLlmsTxt(defuseLlmsTxtBrackets(s))],
    ['collapseRobotsBlanks', RULE_TOKENS, blocked, (s) => blocked(collapseRobotsBlanks(s))],
  ])('N2 parity: %s', (_name, tokens, oldScan, newScan) => {
    const results = new Set<string>();
    for (const input of samples(tokens, 40_000)) {
      const expected = JSON.stringify(oldScan(input));
      const actual = JSON.stringify(newScan(input));
      if (actual !== expected) {
        throw new Error(`${JSON.stringify(input)}: was ${expected}, now ${actual}`);
      }
      results.add(expected);
    }
    // The generator must reach both outcomes, or the comparison proves nothing.
    expect(results.size).toBeGreaterThan(1);
  });
});

describe('AUD-PATHKEY helper returns what the pre-fix regex returned', () => {
  it('AUD-PATHKEY trimTrailingSlashes', () => {
    let trimmed = 0;
    for (const input of samples(['/', '//', '///', 'a', '.', '\n', '\\', '\u2028'], 20_000)) {
      const expected = before.trailingSlashes(input);
      if (trimTrailingSlashes(input) !== expected) throw new Error(JSON.stringify(input));
      if (expected !== input) trimmed += 1;
    }
    expect(trimmed).toBeGreaterThan(0);
    expect(trimTrailingSlashes('///')).toBe('');
  });
});
