/**
 * Linear-time scanners for bodies fetched from sites we do not control.
 *
 * Each helper replaces a regex that could restart a scan to the end of the
 * input from many positions when a closing token is missing. The rule here is
 * that a failed search for a closer is never repeated. Unless a comment says
 * otherwise a helper returns exactly what the old regex returned
 * (test/linear-scan.test.ts compares the two).
 */

/**
 * Replaces every `<name … </name>` block with one space. With `openerNeedsGt`
 * the opening tag must be closed by a `>` before the block's content starts.
 */
export function removeBlocks(
  html: string,
  names: readonly string[],
  openerNeedsGt: boolean
): string {
  const opener = new RegExp(`<(${names.join('|')})\\b`, 'gi');
  // A name leaves this map once its closer was not found: no later one exists.
  const closers = new Map(names.map((name) => [name, new RegExp(`</${name}>`, 'gi')]));
  const parts: string[] = [];
  let copied = 0;

  for (let open = opener.exec(html); open && closers.size > 0; open = opener.exec(html)) {
    const name = open[1].toLowerCase();
    const closer = closers.get(name);
    if (!closer) continue;

    const gt = openerNeedsGt ? html.indexOf('>', opener.lastIndex) : opener.lastIndex - 1;
    let close: RegExpExecArray | null = null;
    if (gt !== -1) {
      closer.lastIndex = gt + 1;
      close = closer.exec(html);
    }
    if (!close) {
      if (gt === -1) break;
      closers.delete(name);
      continue;
    }
    parts.push(html.slice(copied, open.index), ' ');
    copied = closer.lastIndex;
    opener.lastIndex = copied;
  }
  parts.push(html.slice(copied));
  return parts.join('');
}

/** Replaces every `<…>` with one space; `allowEmpty` makes `<>` a tag too. */
export function removeTags(html: string, allowEmpty: boolean): string {
  const parts: string[] = [];
  let from = 0;
  for (;;) {
    const lt = html.indexOf('<', from);
    const gt = lt === -1 ? -1 : html.indexOf('>', lt + 1);
    if (gt === -1) break;
    if (!allowEmpty && gt === lt + 1) {
      parts.push(html.slice(from, gt));
      from = gt;
      continue;
    }
    parts.push(html.slice(from, lt), ' ');
    from = gt + 1;
  }
  parts.push(html.slice(from));
  return parts.join('');
}

/** Whether an SPA root element (`<div id="root"></div>` and kin) is empty. */
export function hasEmptyRootContainer(html: string): boolean {
  const opener = /<(?:div|main)\b/gi;
  const closer = /\s*<\/(?:div|main)>/iy;
  while (opener.exec(html)) {
    const gt = html.indexOf('>', opener.lastIndex);
    if (gt === -1) return false;
    const attributes = html.slice(opener.lastIndex, gt);
    if (/\bid=(['"])(?:root|app|__next|__nuxt|svelte)\1/i.test(attributes)) {
      closer.lastIndex = gt + 1;
      if (closer.test(html)) return true;
    }
    // Another opener before this `>` would share it, so slicing again is waste.
    opener.lastIndex = gt + 1;
  }
  return false;
}

/** Same result as replacing `/\/+$/` with nothing, which was quadratic in a run of slashes. */
export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

/** Text of the first `<title>`; if that one is not closed, no later one is. */
export function findTitleText(html: string): string | null {
  const opener = /<title\b/gi;
  if (!opener.exec(html)) return null;
  const gt = html.indexOf('>', opener.lastIndex);
  if (gt === -1) return null;
  const closer = /<\/title>/gi;
  closer.lastIndex = gt + 1;
  const close = closer.exec(html);
  return close ? html.slice(gt + 1, close.index) : null;
}

/** Every `<name …>` tag, each up to its first `>`. */
export function collectTags(html: string, name: 'meta' | 'link'): string[] {
  const opener = new RegExp(`<${name}\\b`, 'gi');
  const tags: string[] = [];
  for (let open = opener.exec(html); open; open = opener.exec(html)) {
    const gt = html.indexOf('>', opener.lastIndex);
    if (gt === -1) break;
    tags.push(html.slice(open.index, gt + 1));
    opener.lastIndex = gt + 1;
  }
  return tags;
}

/**
 * Same answer as `/\bcontent=["'][^"']*\S[^"']*["']/i`. The first `content=`
 * decides. The old `\S` could itself be a quote, so an empty value followed by
 * another quote in the tag counts; kept so that findings do not change.
 */
export function hasNonEmptyContentAttr(tag: string): boolean {
  const start = /\bcontent=["']/gi;
  if (!start.exec(tag)) return false;
  const quote = /["']/g;
  quote.lastIndex = start.lastIndex;
  const end = quote.exec(tag);
  if (!end) return false;
  return /\S/.test(tag.slice(start.lastIndex, end.index)) || quote.exec(tag) !== null;
}

/** Same answer as `/\brel=["']?[^"'>]*\balternate\b/i`. */
export function relHasAlternate(tag: string): boolean {
  const start = /\brel=["']?/gi;
  const stopper = /["'>]/g;
  while (start.exec(tag)) {
    const from = start.lastIndex;
    stopper.lastIndex = from;
    const stop = stopper.exec(tag)?.index ?? tag.length;
    if (/\balternate\b/i.test(tag.slice(from, stop))) return true;
    if (stop === tag.length) return false;
    // Another `rel=` inside this run ends at the same stop and fails too. Only
    // one that touches the stop quote (`rel="a rel="alternate`) opens a new run.
    start.lastIndex = Math.max(from, stop - 'rel='.length);
  }
  return false;
}

/**
 * Whether a body starts as an HTML document, after an optional BOM, whitespace
 * and comments. A comment ends at its first `-->`. The old regex let it end at
 * any later one, which took exponential time and also called
 * `<!-- a -->x<!-- b --><!doctype html>` HTML; that input is not HTML now.
 */
export function looksLikeHtmlDocument(body: string): boolean {
  const whitespace = /\s*/y;
  let at = body.startsWith('\uFEFF') ? 1 : 0;
  for (;;) {
    whitespace.lastIndex = at;
    whitespace.exec(body);
    at = whitespace.lastIndex;
    if (!body.startsWith('<!--', at)) break;
    const end = body.indexOf('-->', at + 4);
    if (end === -1) break;
    at = end + 3;
  }
  const documentStart = /(?:<!doctype\s+html|<html[\s>])/iy;
  documentStart.lastIndex = at;
  return documentStart.test(body);
}

/**
 * Whether robots.txt has a `Sitemap:` line. The leading run stays on its own
 * line: `^\s*` crossed line ends, so a run of newlines was quadratic.
 */
export function declaresSitemap(robotsBody: string): boolean {
  return /^[^\S\r\n\u2028\u2029]*sitemap\s*:/im.test(robotsBody);
}

/**
 * Value of a `name: value` robots.txt record, or null. Same answer as
 * `/^name\s*:\s*(.+)$/i` on a trimmed line, which was quadratic in the spaces
 * after the colon when the value held a U+2028 or U+2029 (`.` stops there).
 */
export function robotsFieldValue(
  record: string,
  name: 'user-agent' | 'content-signal'
): string | null {
  const field = new RegExp(`^${name}\\s*:`, 'i').exec(record);
  if (!field) return null;
  const value = record.slice(field[0].length).trimStart();
  return value === '' || /[\r\n\u2028\u2029]/.test(value) ? null : value;
}

/**
 * Collapses runs of blanks in robots.txt before core's `findBlockedCrawlers`
 * reads it. Core had the quadratic pattern described above when this was
 * written; it now reads each field in linear time (`fieldValue` in core's
 * `linear-text.ts`), so this pass is no longer what keeps the scan linear.
 * U+2028 and U+2029 stay, so core accepts and ignores the same records with
 * or without it.
 */
export function collapseRobotsBlanks(robotsBody: string): string {
  return robotsBody.replace(/[^\S\r\n\u2028\u2029]{2,}/g, ' ');
}

/**
 * Prepares llms.txt for core's `validateLlmsTxt`. Its link pattern
 * (`[label](url)`) used to rescan the rest of the line from every `[` that
 * starts no link; core now finds links with a linear scanner
 * (`scanMarkdownLinks` in core's `linear-text.ts`), so this pass is no longer
 * what keeps the validation linear. Those brackets become `_`; links, and so
 * the validation result, stay the same.
 */
export function defuseLlmsTxtBrackets(content: string): string {
  return content.split('\n').map(defuseLine).join('\n');
}

function defuseLine(rawLine: string): string {
  // Core reads each code span as the word `code`, so brackets inside do not count.
  const line = rawLine.replace(/`[^`]+`/g, '`code`');
  const lastParen = line.lastIndexOf(')');
  // Ends a label: an unescaped `]`, or a backslash that cannot escape the next character.
  const labelEnd = /\\.|[\]\\]/g;
  const parts: string[] = [];
  let copied = 0;

  for (let open = line.indexOf('['); open !== -1; ) {
    labelEnd.lastIndex = open + 1;
    let end = labelEnd.exec(line);
    while (end && end[0].length > 1) end = labelEnd.exec(line);
    const at = end ? end.index : line.length;

    let next = at;
    if (line.startsWith('](', at) && lastParen >= at + 2) {
      next = line.indexOf(')', at + 2) + 1;
    } else {
      // Every bracket up to here has the same label end, so none starts a link.
      parts.push(line.slice(copied, open), line.slice(open, at).replaceAll('[', '_'));
      copied = at;
    }
    open = line.indexOf('[', next);
  }
  if (copied === 0) return rawLine;
  parts.push(line.slice(copied));
  return parts.join('');
}
