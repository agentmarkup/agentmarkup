// DOM-free HTML helpers for the score evaluators: regexes plus a small attribute
// tokenizer. No DOMParser, so browser, Node and the worker read identical input.
//
// Text extraction mirrors `validation/html.ts` (same body and ignored-block rules)
// and adds entity decoding; the two must stay in step. Both remove blocks through
// `../html-scan.ts`, which returns exactly what the documented regexes match but in
// linear time.
import { extractJsonLdScriptContents } from '../html.js';
import {
  asciiLower,
  blockPattern,
  isLoneMountNode,
  replaceBlocks,
  replaceComments,
  replaceTags,
  scanBlocks,
} from '../html-scan.js';
import { readTag } from '../html-tokens.js';
import { findBlockedCrawlers } from '../generators/robots-txt.js';
import type { AiCrawlersConfig } from '../types.js';

/** `/<body\b[^>]*>([\s\S]*?)<\/body>/i` */
const BODY_BLOCK = blockPattern(['body'], { openerEndsAtGt: true, closeAllowsSpace: false });
/**
 * Blocks removed before text extraction (identical to validation/html.ts):
 * `/<(script|style|noscript|template|svg|canvas|iframe|form)\b[^>]*>[\s\S]*?<\/\1>/gi`.
 */
const TEXT_IGNORED_BLOCKS = blockPattern(
  ['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'form'],
  { openerEndsAtGt: true, closeAllowsSpace: false }
);
/** Blocks removed before structural reads (headings, landmarks): forms stay. */
const STRUCTURE_IGNORED_BLOCKS = blockPattern(
  ['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe'],
  { openerEndsAtGt: true, closeAllowsSpace: false }
);
/** Blocks removed before control reads: svg stays so `svg > title` names count. */
const CONTROL_IGNORED_BLOCKS = blockPattern(['script', 'style', 'noscript', 'template', 'canvas', 'iframe'], {
  openerEndsAtGt: true,
  closeAllowsSpace: false,
});
/** `/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi` */
const SCRIPT_BLOCKS = blockPattern(['script'], { openerEndsAtGt: true, closeAllowsSpace: true });
/** `/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi` */
const HEADING_BLOCKS = blockPattern(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'], {
  openerEndsAtGt: true,
  closeAllowsSpace: true,
});
/** `/<head\b[\s\S]*?<\/head>/gi`, and the same for script and style. */
const COMPARISON_HEAD_BLOCKS = blockPattern(['head'], { openerEndsAtGt: false, closeAllowsSpace: false });
const COMPARISON_SCRIPT_BLOCKS = blockPattern(['script'], { openerEndsAtGt: false, closeAllowsSpace: false });
const COMPARISON_STYLE_BLOCKS = blockPattern(['style'], { openerEndsAtGt: false, closeAllowsSpace: false });

/** Contents of every `<script>` element, as `/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi` captures them. */
export function scriptBlockContents(html: string): string[] {
  return scanBlocks(html, SCRIPT_BLOCKS).map((match) => match.content);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '-',
  hellip: '...',
  copy: '(c)',
  reg: '(R)',
  trade: '(TM)',
  laquo: '<<',
  raquo: '>>',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
};

export function decodeEntities(value: string): string {
  if (!value.includes('&')) {
    return value;
  }
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    const named = NAMED_ENTITIES[lower];
    return named === undefined ? whole : named;
  });
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Text of an HTML fragment: tags stripped, entities decoded, whitespace collapsed. */
export function textOfFragment(fragment: string): string {
  return collapseWhitespace(decodeEntities(replaceTags(replaceComments(fragment, ' '), ' ')));
}

export function extractBodyHtml(html: string): string {
  const [match] = scanBlocks(html, BODY_BLOCK, 1);
  if (match) {
    return match.content;
  }
  const open = html.search(/<body\b/i);
  if (open !== -1) {
    const start = html.indexOf('>', open);
    return start === -1 ? '' : html.slice(start + 1);
  }
  const headEnd = html.search(/<\/head\s*>/i);
  return headEnd === -1 ? html : html.slice(headEnd);
}

export function extractHead(html: string): string {
  const match = html.match(/^([\s\S]*?)<\/head\s*>/i);
  if (match) {
    return match[1];
  }
  const body = html.search(/<body\b/i);
  return body === -1 ? html.slice(0, 100_000) : html.slice(0, body);
}

/** Page text per the catalog convention: body minus ignored blocks and tags. */
export function extractBodyText(html: string): string {
  const cleaned = replaceBlocks(extractBodyHtml(html), TEXT_IGNORED_BLOCKS, '');
  return textOfFragment(cleaned);
}

/** Same rule as validation/html.ts: an empty body, or a lone empty mount node. */
export function looksLikeClientShell(html: string): boolean {
  const cleaned = replaceBlocks(extractBodyHtml(html), TEXT_IGNORED_BLOCKS, '');
  const normalized = cleaned.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!normalized) {
    return true;
  }
  return isLoneMountNode(normalized);
}

export function structuralBodyHtml(html: string): string {
  return replaceComments(replaceBlocks(extractBodyHtml(html), STRUCTURE_IGNORED_BLOCKS, ' '), ' ');
}

export function controlBodyHtml(html: string): string {
  return replaceComments(replaceBlocks(extractBodyHtml(html), CONTROL_IGNORED_BLOCKS, ' '), ' ');
}

// ----------------------------------------------------------------- tokenizer

export interface TagToken {
  name: string;
  attrs: Record<string, string>;
  /** Index of the opening `<`. */
  start: number;
  /** Index just past the closing `>`. */
  end: number;
  closing: boolean;
  selfClosing: boolean;
}

const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

/**
 * Walks the markup once and returns every tag with its attributes (names lowercased,
 * values entity-decoded). Comments, doctype and processing instructions are skipped;
 * script and style contents are skipped as raw text.
 */
export function tokenizeTags(html: string): TagToken[] {
  const tokens: TagToken[] = [];
  const length = html.length;
  // Lowercased once (ASCII only, so indices line up), on the first raw-text element.
  let lower: string | null = null;
  let i = 0;
  while (i < length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      break;
    }
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? length : end + 3;
      continue;
    }
    const next = html.charCodeAt(lt + 1);
    if (next === 33 || next === 63) {
      const end = html.indexOf('>', lt + 1);
      i = end === -1 ? length : end + 1;
      continue;
    }
    const tag = readTag(html, lt);
    if (!tag) {
      i = lt + 1;
      continue;
    }
    const { name, closing, selfClosing, end } = tag;
    const attrs: Record<string, string> = {};
    for (const key of Object.keys(tag.attrs)) {
      if (!(key in attrs)) {
        attrs[key] = decodeEntities(tag.attrs[key]);
      }
    }
    tokens.push({ name, attrs, start: lt, end, closing, selfClosing });
    i = end;
    if (!closing && RAW_TEXT_ELEMENTS.has(name)) {
      lower ??= asciiLower(html);
      const closeAt = lower.indexOf(`</${name}`, end);
      i = closeAt === -1 ? length : closeAt;
    }
  }
  return tokens;
}

/**
 * For every token, the index of the closing token that ends it (-1 when none), with
 * same-name nesting honoured: one stack pass per token list, so asking for every
 * element's inner markup stays linear even when thousands of openers never close.
 */
const closingIndexes = new WeakMap<TagToken[], Int32Array>();

function closingIndexesOf(tokens: TagToken[]): Int32Array {
  let closes = closingIndexes.get(tokens);
  if (closes) {
    return closes;
  }
  closes = new Int32Array(tokens.length).fill(-1);
  const open = new Map<string, number[]>();
  tokens.forEach((token, index) => {
    if (token.closing) {
      const opener = open.get(token.name)?.pop();
      if (opener !== undefined) {
        closes[opener] = index;
      }
    } else if (!token.selfClosing) {
      const stack = open.get(token.name);
      if (stack) {
        stack.push(index);
      } else {
        open.set(token.name, [index]);
      }
    }
  });
  closingIndexes.set(tokens, closes);
  return closes;
}

/** Where the inner markup of the element opened at `tokens[index]` ends (its start when it has none). */
function innerEnd(tokens: TagToken[], index: number): number {
  const close = closingIndexesOf(tokens)[index];
  return close === -1 ? tokens[index].end : tokens[close].start;
}

/** Inner markup of the element opened at `tokens[index]` (same-name nesting honoured). */
export function elementInnerHtml(html: string, tokens: TagToken[], index: number): string {
  return html.slice(tokens[index].end, innerEnd(tokens, index));
}

/**
 * Hands out inner markup for a collector that scans it element by element, in document
 * order. Elements nested in each other would have the same markup scanned once per level,
 * quadratic in the page. So an element that starts after everything read so far is always
 * read, and one that overlaps it draws on a budget of `INNER_BUDGET_PAGES` times the page
 * (plus a floor for small pages); once that is spent, overlapping elements go unread.
 * Real pages stay far below it: the nested share of the score fixtures is under half a page.
 */
const INNER_BUDGET_PAGES = 8;
const INNER_BUDGET_FLOOR = 65_536;

class InnerMarkupReader {
  private budget: number;
  private readEnd = 0;

  constructor(
    private readonly source: string,
    private readonly tokens: TagToken[]
  ) {
    this.budget = INNER_BUDGET_PAGES * source.length + INNER_BUDGET_FLOOR;
  }

  /** The inner markup of the element, or null when it overlaps and no longer fits. */
  read(index: number): string | null {
    const start = this.tokens[index].end;
    const end = innerEnd(this.tokens, index);
    if (start < this.readEnd) {
      if (end - start > this.budget) {
        return null;
      }
      this.budget -= end - start;
    }
    this.readEnd = Math.max(this.readEnd, end);
    return this.source.slice(start, end);
  }

  /**
   * For an element `read` refused: the rest of the page from its start, or null when an
   * element already read contains it. Happens once, since that rest contains all that follow.
   */
  restUnlessContained(index: number): string | null {
    if (innerEnd(this.tokens, index) <= this.readEnd) {
      return null;
    }
    this.readEnd = this.source.length;
    return this.source.slice(this.tokens[index].end);
  }
}

function roleTokens(attrs: Record<string, string>): string[] {
  const role = attrs.role;
  return role ? role.toLowerCase().split(/\s+/).filter(Boolean) : [];
}

// ----------------------------------------------------------------- structure

export interface HeadingEntry {
  level: number;
  text: string;
}

export function headingSequence(html: string): HeadingEntry[] {
  return scanBlocks(structuralBodyHtml(html), HEADING_BLOCKS).map((match) => ({
    level: Number(match.name.slice(1)),
    text: textOfFragment(match.content),
  }));
}

/**
 * Why the heading order is not sane, or null when it is: the first heading must be
 * an h1 and no level may be skipped when descending (h2 then h4 is a skip).
 */
export function headingOrderIssue(headings: HeadingEntry[]): string | null {
  if (headings.length === 0) {
    return 'no headings';
  }
  if (headings[0].level !== 1) {
    return `first heading is h${headings[0].level}, not h1`;
  }
  let previous = 0;
  for (let index = 0; index < headings.length; index += 1) {
    const level = headings[index].level;
    if (previous && level > previous + 1) {
      return `h${previous} then h${level} at heading ${index + 1}`;
    }
    previous = level;
  }
  return null;
}

/** First heading is an h1 and no level is skipped when descending. */
export function headingOrderSane(headings: HeadingEntry[]): boolean {
  return headingOrderIssue(headings) === null;
}

export function findLandmarks(html: string): { main: boolean; nav: boolean } {
  const tokens = tokenizeTags(structuralBodyHtml(html));
  let main = false;
  let nav = false;
  for (const token of tokens) {
    if (token.closing) {
      continue;
    }
    const roles = roleTokens(token.attrs);
    if (token.name === 'main' || roles.includes('main')) {
      main = true;
    }
    if (token.name === 'nav' || roles.includes('navigation')) {
      nav = true;
    }
  }
  return { main, nav };
}

// ------------------------------------------------------------------- anchors

export interface AnchorEntry {
  href: string;
  resolved: URL | null;
  text: string;
  attrs: Record<string, string>;
}

export function collectAnchors(html: string, baseUrl: string): AnchorEntry[] {
  const source = controlBodyHtml(html);
  const tokens = tokenizeTags(source);
  const inner = new InnerMarkupReader(source, tokens);
  const out: AnchorEntry[] = [];
  let base: URL | null = null;
  try {
    base = new URL(baseUrl);
  } catch {
    base = null;
  }
  tokens.forEach((token, index) => {
    if (token.closing || token.name !== 'a' || token.attrs.href === undefined) {
      return;
    }
    const href = token.attrs.href.trim();
    let resolved: URL | null = null;
    if (base) {
      try {
        resolved = new URL(href, base);
      } catch {
        resolved = null;
      }
    }
    out.push({
      href,
      resolved,
      text: textOfFragment(inner.read(index) ?? ''),
      attrs: token.attrs,
    });
  });
  return out;
}

// ------------------------------------------------------------------ controls

export interface ControlEntry {
  tag: string;
  id: string | null;
  href: string | null;
  named: boolean;
}

export interface ControlSummary {
  total: number;
  named: number;
  unnamed: ControlEntry[];
  /** Unnamed controls whose contents were not read (see `InnerMarkupReader`). */
  unread: number;
}

const INPUT_CONTROL_TYPES = new Set(['submit', 'button', 'image']);

function hasText(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

const IMG_OPEN_RE = /<img\b/gi;
const IMG_ALT_RE = /<img\b[^>]*\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iy;

/**
 * The matches of `/<img\b[^>]*\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi`, in
 * linear time. Every opener before the same `>` tries a subset of the same `alt`
 * positions, so one failed opener rules out the rest up to that `>`; the global
 * regex retried each of them up to the end of a run of unclosed `<img` tags.
 */
export function innerHasImageAlt(inner: string): boolean {
  const open = new RegExp(IMG_OPEN_RE.source, IMG_OPEN_RE.flags);
  const tag = new RegExp(IMG_ALT_RE.source, IMG_ALT_RE.flags);
  let from = 0;
  for (;;) {
    open.lastIndex = from;
    const start = open.exec(inner);
    if (!start) {
      return false;
    }
    tag.lastIndex = start.index;
    const match = tag.exec(inner);
    if (!match) {
      const gt = inner.indexOf('>', start.index);
      if (gt === -1) {
        return false;
      }
      from = gt + 1;
      continue;
    }
    const alt = match[1] ?? match[2] ?? match[3] ?? '';
    if (decodeEntities(alt).trim()) {
      return true;
    }
    from = tag.lastIndex;
  }
}

const SVG_OPEN_RE = /<svg\b/i;
const TITLE_OPEN_RE = /<title\b/gi;
const TITLE_TEXT_RE = /\s*[^<\s]/y;
const TITLE_CLOSE_RE = /<\/title\s*>/gi;

/**
 * `/<svg\b[^>]*>[\s\S]*?<title\b[^>]*>\s*[^<\s][\s\S]*?<\/title\s*>/i.test(inner)`
 * in linear time: after the first svg opener's `>`, some title opener whose `>` is
 * followed by text, with a closing title tag after that text. Openers before the
 * same `>` share the same text test, and a later text start only makes the closing
 * tag harder to find, so each failure skips ahead.
 */
export function innerHasSvgTitle(inner: string): boolean {
  const svg = SVG_OPEN_RE.exec(inner);
  if (!svg) {
    return false;
  }
  const svgGt = inner.indexOf('>', svg.index + svg[0].length);
  if (svgGt === -1) {
    return false;
  }
  const close = new RegExp(TITLE_CLOSE_RE.source, TITLE_CLOSE_RE.flags);
  let lastClose = -1;
  let closeMatch: RegExpExecArray | null;
  while ((closeMatch = close.exec(inner)) !== null) {
    lastClose = closeMatch.index;
  }
  const open = new RegExp(TITLE_OPEN_RE.source, TITLE_OPEN_RE.flags);
  const text = new RegExp(TITLE_TEXT_RE.source, TITLE_TEXT_RE.flags);
  let from = svgGt + 1;
  for (;;) {
    open.lastIndex = from;
    const start = open.exec(inner);
    if (!start) {
      return false;
    }
    const gt = inner.indexOf('>', start.index + start[0].length);
    if (gt === -1) {
      return false;
    }
    text.lastIndex = gt + 1;
    if (text.test(inner)) {
      // The text character sits at lastIndex - 1; the closing tag must start after it.
      return lastClose >= text.lastIndex;
    }
    from = gt + 1;
  }
}

/** Controls per the catalog: button, a[href], input[type=submit|button|image], [role=button]. */
export function collectControls(html: string): ControlSummary {
  const source = controlBodyHtml(html);
  const tokens = tokenizeTags(source);
  const reader = new InnerMarkupReader(source, tokens);
  const summary: ControlSummary = { total: 0, named: 0, unnamed: [], unread: 0 };
  tokens.forEach((token, index) => {
    if (token.closing) {
      return;
    }
    const attrs = token.attrs;
    const roles = roleTokens(attrs);
    const isButton = token.name === 'button';
    const isLink = token.name === 'a' && attrs.href !== undefined;
    const inputType = (attrs.type ?? 'text').toLowerCase();
    const isInputControl = token.name === 'input' && INPUT_CONTROL_TYPES.has(inputType);
    const isRoleButton = roles.includes('button') && !isButton && !isLink && !isInputControl;
    if (!isButton && !isLink && !isInputControl && !isRoleButton) {
      return;
    }
    let named =
      hasText(attrs['aria-label']) || hasText(attrs['aria-labelledby']) || hasText(attrs.title);
    if (!named && token.name === 'input') {
      named = hasText(attrs.value) || (inputType === 'image' && hasText(attrs.alt));
    }
    let unread = false;
    if (!named && token.name !== 'input') {
      const inner = reader.read(index);
      unread = inner === null;
      named =
        inner !== null &&
        (textOfFragment(inner).length > 0 || innerHasImageAlt(inner) || innerHasSvgTitle(inner));
    }
    if (!named && token.name !== 'input' && hasText(attrs.value)) {
      named = true;
    }
    summary.total += 1;
    if (named) {
      summary.named += 1;
    } else {
      if (unread) {
        summary.unread += 1;
      }
      summary.unnamed.push({
        tag: token.name,
        id: attrs.id ?? null,
        href: attrs.href ?? null,
        named: false,
      });
    }
  });
  return summary;
}

// -------------------------------------------------------------------- fields

export interface FieldEntry {
  tag: string;
  id: string | null;
  type: string | null;
  name: string | null;
}

export interface FieldSummary {
  total: number;
  labelled: number;
  unlabelled: FieldEntry[];
}

const NON_FIELD_INPUT_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image']);

/** Fields and their labels: label[for], a wrapping label, aria-label, aria-labelledby. */
export function collectFields(html: string): FieldSummary {
  const source = controlBodyHtml(html);
  const tokens = tokenizeTags(source);
  const labelFor = new Set<string>();
  // In document order of the label openers, so `from` ascends.
  const wrappedRanges: Array<[number, number]> = [];
  tokens.forEach((token, index) => {
    if (token.closing || token.name !== 'label') {
      return;
    }
    if (hasText(token.attrs.for)) {
      labelFor.add(token.attrs.for.trim());
    }
    const inner = elementInnerHtml(source, tokens, index);
    if (inner) {
      wrappedRanges.push([token.end, token.end + inner.length]);
    }
  });
  const summary: FieldSummary = { total: 0, labelled: 0, unlabelled: [] };
  // One forward sweep instead of testing every range per field: fields come in
  // document order, so a range whose `from` is behind the field stays behind, and
  // the field is wrapped exactly when the furthest `to` among those passes it
  // (nested labels included).
  let nextRange = 0;
  let furthestTo = -1;
  for (const token of tokens) {
    if (token.closing) {
      continue;
    }
    while (nextRange < wrappedRanges.length && wrappedRanges[nextRange][0] <= token.start) {
      furthestTo = Math.max(furthestTo, wrappedRanges[nextRange][1]);
      nextRange += 1;
    }
    const attrs = token.attrs;
    let isField = false;
    if (token.name === 'input') {
      isField = !NON_FIELD_INPUT_TYPES.has((attrs.type ?? 'text').toLowerCase());
    } else if (token.name === 'select' || token.name === 'textarea') {
      isField = true;
    }
    if (!isField) {
      continue;
    }
    const id = hasText(attrs.id) ? attrs.id.trim() : null;
    const wrapped = token.start < furthestTo;
    // title last, as HTML-AAM 4.1.1 names a control from it when nothing else does
    // (the same attribute ax.accessible-names counts); a placeholder never counts.
    const labelled =
      (id !== null && labelFor.has(id)) ||
      wrapped ||
      hasText(attrs['aria-label']) ||
      hasText(attrs['aria-labelledby']) ||
      hasText(attrs.title);
    summary.total += 1;
    if (labelled) {
      summary.labelled += 1;
    } else {
      summary.unlabelled.push({
        tag: token.name,
        id,
        type: token.name === 'input' ? (attrs.type ?? 'text').toLowerCase() : null,
        name: hasText(attrs.name) ? attrs.name.trim() : null,
      });
    }
  }
  return summary;
}

const NON_NATIVE_TAGS = new Set(['div', 'span', 'li', 'p', 'section', 'img', 'td']);

/** div/span/li/p/section/img/td elements carrying onclick or role=button. */
export function countNonNativeClickables(html: string): number {
  const tokens = tokenizeTags(structuralBodyHtml(html));
  let count = 0;
  for (const token of tokens) {
    if (token.closing || !NON_NATIVE_TAGS.has(token.name)) {
      continue;
    }
    if (token.attrs.onclick !== undefined || roleTokens(token.attrs).includes('button')) {
      count += 1;
    }
  }
  return count;
}

// --------------------------------------------------------------------- head

const HTML_OPEN_RE = /<html\b/i;

/** The lang of the first `/<html\b[^>]*>/i` tag; without a `>` after the first opener none matches. */
export function findHtmlLang(html: string): string | null {
  const open = HTML_OPEN_RE.exec(html);
  if (!open) {
    return null;
  }
  const gt = html.indexOf('>', open.index + open[0].length);
  if (gt === -1) {
    return null;
  }
  const token = tokenizeTags(html.slice(open.index, gt + 1))[0];
  const lang = token?.attrs.lang;
  return hasText(lang) ? lang.trim() : null;
}

export interface LinkTagEntry {
  rel: string[];
  type: string | null;
  href: string | null;
}

export function collectLinkTags(head: string): LinkTagEntry[] {
  return tokenizeTags(head)
    .filter((token) => !token.closing && token.name === 'link')
    .map((token) => ({
      rel: (token.attrs.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean),
      type: hasText(token.attrs.type) ? token.attrs.type.trim().toLowerCase() : null,
      href: hasText(token.attrs.href) ? token.attrs.href.trim() : null,
    }));
}

export function findMetaContent(
  head: string,
  key: string,
  attribute: 'name' | 'property'
): string | null {
  const wanted = key.toLowerCase();
  for (const token of tokenizeTags(head)) {
    if (token.closing || token.name !== 'meta') {
      continue;
    }
    const value = token.attrs[attribute];
    if (typeof value === 'string' && value.trim().toLowerCase() === wanted) {
      return token.attrs.content ?? '';
    }
  }
  return null;
}

/** The `content` of every meta tag whose `name`/`property` equals `key`, in document order. */
export function findAllMetaContent(
  head: string,
  key: string,
  attribute: 'name' | 'property'
): string[] {
  const wanted = key.toLowerCase();
  const values: string[] = [];
  for (const token of tokenizeTags(head)) {
    if (token.closing || token.name !== 'meta') {
      continue;
    }
    const value = token.attrs[attribute];
    if (typeof value === 'string' && value.trim().toLowerCase() === wanted) {
      values.push(token.attrs.content ?? '');
    }
  }
  return values;
}

export function hasMetaRefresh(head: string): boolean {
  return tokenizeTags(head).some(
    (token) =>
      !token.closing &&
      token.name === 'meta' &&
      (token.attrs['http-equiv'] ?? '').trim().toLowerCase() === 'refresh'
  );
}

// ------------------------------------------------------------------- JSON-LD

export type JsonLdNode = Record<string, unknown>;

export interface JsonLdBlockStatus {
  index: number;
  ok: boolean;
  /** Parse error position when the block failed, or null. */
  position: number | null;
}

export interface JsonLdSummary {
  blocks: JsonLdBlockStatus[];
  /** Flattened nodes from parseable blocks, `@id` references resolved one level. */
  nodes: JsonLdNode[];
  /**
   * Every distinct `@type` value in the parseable blocks, nested objects included
   * (an Offer inside an Organization), in first-seen order. Identity-node selection
   * reads `nodes`; type breadth and surface detection read this.
   */
  types: string[];
}

function isPlainObject(value: unknown): value is JsonLdNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function flattenJsonLd(value: unknown, out: JsonLdNode[]): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      flattenJsonLd(item, out);
    }
    return;
  }
  if (!isPlainObject(value)) {
    return;
  }
  out.push(value);
  const graph = value['@graph'];
  if (Array.isArray(graph)) {
    flattenJsonLd(graph, out);
  }
}

const MAX_JSONLD_DEPTH = 64;

/** Every `@type` string in a parsed JSON-LD value, recursing through all nested objects. */
function collectJsonLdTypes(value: unknown, out: Set<string>, depth = 0): void {
  if (depth > MAX_JSONLD_DEPTH) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectJsonLdTypes(item, out, depth + 1);
    }
    return;
  }
  if (!isPlainObject(value)) {
    return;
  }
  for (const type of jsonLdTypes(value)) {
    out.add(type);
  }
  for (const [key, child] of Object.entries(value)) {
    if (key !== '@type' && typeof child === 'object' && child !== null) {
      collectJsonLdTypes(child, out, depth + 1);
    }
  }
}

function isIdReference(value: unknown): value is { '@id': string } {
  if (!isPlainObject(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === '@id' && typeof value['@id'] === 'string';
}

function resolveReferences(nodes: JsonLdNode[]): JsonLdNode[] {
  const byId = new Map<string, JsonLdNode>();
  for (const node of nodes) {
    const id = node['@id'];
    if (typeof id === 'string' && !byId.has(id)) {
      byId.set(id, node);
    }
  }
  if (byId.size === 0) {
    return nodes;
  }
  const resolveValue = (value: unknown): unknown => {
    if (isIdReference(value)) {
      return byId.get(value['@id']) ?? value;
    }
    if (Array.isArray(value)) {
      return value.map((item) => (isIdReference(item) ? byId.get(item['@id']) ?? item : item));
    }
    return value;
  };
  return nodes.map((node) => {
    const resolved: JsonLdNode = {};
    for (const [key, value] of Object.entries(node)) {
      resolved[key] = key.startsWith('@') ? value : resolveValue(value);
    }
    return resolved;
  });
}

export function parseJsonLd(html: string): JsonLdSummary {
  const blocks: JsonLdBlockStatus[] = [];
  const nodes: JsonLdNode[] = [];
  const types = new Set<string>();
  extractJsonLdScriptContents(html).forEach((content, index) => {
    try {
      const parsed: unknown = JSON.parse(content);
      blocks.push({ index, ok: true, position: null });
      flattenJsonLd(parsed, nodes);
      collectJsonLdTypes(parsed, types);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const positionMatch = message.match(/position (\d+)/i);
      blocks.push({
        index,
        ok: false,
        position: positionMatch ? Number(positionMatch[1]) : null,
      });
    }
  });
  return { blocks, nodes: resolveReferences(nodes), types: [...types] };
}

export function jsonLdTypes(node: JsonLdNode): string[] {
  const type = node['@type'];
  if (typeof type === 'string') {
    return [type];
  }
  if (Array.isArray(type)) {
    return type.filter((item): item is string => typeof item === 'string');
  }
  return [];
}

// ------------------------------------------------------- attribute text scan

/**
 * alt, aria-label and title values plus the text of aria-hidden or hidden elements. A hidden
 * element too deeply nested to read is skipped when one already read contains it; otherwise
 * the rest of the page stands in for it, so no hidden text escapes the scan.
 */
export function collectAttributeTexts(html: string): string[] {
  const source = controlBodyHtml(html);
  const tokens = tokenizeTags(source);
  const inner = new InnerMarkupReader(source, tokens);
  const out: string[] = [];
  tokens.forEach((token, index) => {
    if (token.closing) {
      return;
    }
    for (const name of ['alt', 'aria-label', 'title']) {
      const value = token.attrs[name];
      if (hasText(value)) {
        out.push(value);
      }
    }
    const ariaHidden = (token.attrs['aria-hidden'] ?? '').trim().toLowerCase();
    if (ariaHidden === 'true' || token.attrs.hidden !== undefined) {
      const text = textOfFragment(inner.read(index) ?? inner.restUnlessContained(index) ?? '');
      if (text) {
        out.push(text);
      }
    }
  });
  return out;
}

// -------------------------------------------------------- moved from website

/**
 * Normalises HTML for a body-similarity comparison: drops head, scripts, styles,
 * tags and whitespace runs, so two renders of the same shell compare equal even
 * when a nonce or a hashed asset name differs.
 */
export function normalizeBodyForComparison(html: string): string {
  const withoutBlocks = [COMPARISON_HEAD_BLOCKS, COMPARISON_SCRIPT_BLOCKS, COMPARISON_STYLE_BLOCKS].reduce(
    (current, pattern) => replaceBlocks(current, pattern, ' '),
    html
  );
  return replaceTags(withoutBlocks, ' ', true)
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export interface ContentSignalParse {
  present: boolean;
  directives: Record<string, string>;
  raw: string[];
}

/**
 * Read-only parse of Content-Signal directives in a robots.txt body. Tolerant by
 * design: unknown keys and values (such as Cloudflare's emerging `use=` content-use
 * field) are preserved so the checker can report them without treating them as
 * invalid.
 */
export function parseContentSignal(body: string): ContentSignalParse {
  const directives: Record<string, string> = {};
  const raw: string[] = [];
  let present = false;
  for (const line of body.split(/[\n\r\u2028\u2029]/)) {
    const prefix = /^[ \t]*content-signal[ \t]*:/i.exec(line);
    const value = prefix ? line.slice(prefix[0].length).trim() : '';
    if (!value) continue;
    present = true;
    raw.push(value);
    for (const pair of value.split(',')) {
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      const key = pair.slice(0, eq).trim().toLowerCase();
      const val = pair.slice(eq + 1).trim().toLowerCase();
      if (key) directives[key] = val;
    }
  }
  return { present, directives, raw };
}

// -------------------------------------------------------------------- robots

/**
 * One marker line, with leading whitespace on that line only. `^\s*` would also eat
 * the blank lines before it, which the parser reads the same way (any blank line
 * ends a group) but which cost a rescan of every following blank line per line.
 * The indentation excludes every line terminator the multiline `^` stops after
 * (CR, LF, U+2028, U+2029): a run of lone CRs was otherwise rescanned from each one.
 */
const MANAGED_MARKER_LINE_RE = /^[^\S\r\n\u2028\u2029]*# (?:BEGIN|END) agentmarkup [^\n]*$/gm;

/**
 * Agents root-blocked under RFC 9309 group logic (own group, else `*`), wrapping core
 * `findBlockedCrawlers`. The agentmarkup marker lines are removed first so rules inside
 * a managed block count like any other rule.
 */
export function robotsBlockedAgents(robotsTxt: string, agents: ReadonlyArray<string>): string[] {
  const config: AiCrawlersConfig = {};
  for (const agent of agents) {
    config[agent] = 'allow';
  }
  const unmanaged = robotsTxt.replace(MANAGED_MARKER_LINE_RE, '');
  return findBlockedCrawlers(unmanaged, config);
}
