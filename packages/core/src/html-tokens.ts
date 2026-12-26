// The HTML tokenizer shared by the score evaluators (`score/html-lite.ts`) and the
// Markdown generator (`generators/markdown*.ts`). DOM-free, browser-safe, linear time:
// every character is visited a bounded number of times, whatever the input.
import { asciiLower } from './html-scan.js';

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);
/** Content is neither markup nor visible text: dropped up to the closing tag. */
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'iframe', 'noembed', 'noframes']);
/** Content is text with character references but without tags. */
const ESCAPABLE_RAW_TEXT_ELEMENTS = new Set(['textarea', 'title']);
/** Content is visible text exactly as written: a browser reads neither tags nor character references in it. */
const LITERAL_TEXT_ELEMENT = 'xmp';

/**
 * Every attribute this package or `@agentmarkup/audit` reads from a tag. They are kept
 * wherever they stand: a reader of a new one has to add it here.
 */
const READ_ATTRIBUTES = new Set([
  'alt', 'aria-hidden', 'aria-label', 'aria-labelledby', 'class', 'colspan', 'content', 'encoding', 'for', 'hidden',
  'href', 'http-equiv', 'id', 'lang', 'name', 'onclick', 'property', 'rel', 'role', 'target', 'title', 'type', 'value',
]);
/** How many others a tag keeps. Objects with 100,000s of keys take more than linear time to fill. */
const MAX_OTHER_ATTRIBUTES = 256;

function isLetter(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function isNameChar(code: number): boolean {
  return isLetter(code) || (code >= 48 && code <= 57) || code === 45 || code === 58 || code === 95;
}

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

export function isVoidElement(name: string): boolean {
  return VOID_ELEMENTS.has(name);
}

export interface RawTag {
  /** Lowercased. */
  name: string;
  /**
   * All of `READ_ATTRIBUTES` and the first 256 others. Names lowercased, first occurrence
   * wins, values as written (entities not decoded). No prototype.
   */
  attrs: Record<string, string>;
  closing: boolean;
  selfClosing: boolean;
  /** Index just past the closing `>`, or the end of the input when there is none. */
  end: number;
}

/**
 * Reads the tag whose `<` is at `lt`; null when no tag name follows.
 * `strayQuotes`: a quote with no partner in the rest of the input is an ordinary character
 * of the value, so `<td title="x>` ends at its `>`. Otherwise it takes the rest of the page
 * with it, as in a browser.
 */
export function readTag(html: string, lt: number, strayQuotes = false): RawTag | null {
  const length = html.length;
  let pos = lt + 1;
  const closing = html.charCodeAt(pos) === 47;
  if (closing) {
    pos += 1;
  }
  const nameStart = pos;
  while (pos < length && isNameChar(html.charCodeAt(pos))) {
    pos += 1;
  }
  if (pos === nameStart) {
    return null;
  }
  const name = html.slice(nameStart, pos).toLowerCase();
  const attrs = Object.create(null) as Record<string, string>;
  let others = 0;
  while (pos < length) {
    const code = html.charCodeAt(pos);
    if (isSpace(code)) {
      pos += 1;
      continue;
    }
    if (code === 62) {
      return { name, attrs, closing, selfClosing: false, end: pos + 1 };
    }
    if (code === 47) {
      if (html.charCodeAt(pos + 1) === 62) {
        return { name, attrs, closing, selfClosing: true, end: pos + 2 };
      }
      pos += 1;
      continue;
    }
    const attrStart = pos;
    while (pos < length) {
      const c = html.charCodeAt(pos);
      if (isSpace(c) || c === 61 || c === 62 || (c === 47 && html.charCodeAt(pos + 1) === 62)) {
        break;
      }
      pos += 1;
    }
    const attrName = html.slice(attrStart, pos).toLowerCase();
    if (!attrName) {
      pos += 1;
      continue;
    }
    let value = '';
    let probe = pos;
    while (probe < length && isSpace(html.charCodeAt(probe))) {
      probe += 1;
    }
    if (html.charCodeAt(probe) === 61) {
      probe += 1;
      while (probe < length && isSpace(html.charCodeAt(probe))) {
        probe += 1;
      }
      const quote = html.charCodeAt(probe);
      const quoted = quote === 34 || quote === 39;
      // At most one search per kind of quote fails: no partner means that none is left.
      const endQuote = quoted ? html.indexOf(String.fromCharCode(quote), probe + 1) : -1;
      if (quoted && (endQuote !== -1 || !strayQuotes)) {
        if (endQuote === -1) {
          value = html.slice(probe + 1);
          pos = length;
        } else {
          value = html.slice(probe + 1, endQuote);
          pos = endQuote + 1;
        }
      } else {
        const valueStart = probe;
        while (probe < length) {
          const c = html.charCodeAt(probe);
          if (isSpace(c) || c === 62) {
            break;
          }
          probe += 1;
        }
        value = html.slice(valueStart, probe);
        pos = probe;
      }
    }
    const isRead = READ_ATTRIBUTES.has(attrName);
    if ((isRead || others < MAX_OTHER_ATTRIBUTES) && !(attrName in attrs)) {
      attrs[attrName] = value;
      others += isRead ? 0 : 1;
    }
  }
  return { name, attrs, closing, selfClosing: false, end: length };
}

export interface HtmlSink {
  /** `literal`: the content of an `<xmp>`, which the sink must not decode. */
  text(start: number, end: number, literal?: boolean): void;
  /** `attrs` values are raw: the sink decodes the ones it reads. */
  open(name: string, attrs: Record<string, string>, selfClosing: boolean, start: number, end: number): void;
  close(name: string, start: number, end: number): void;
}

/**
 * One forward pass over a document, reported as text, open and close events (offsets,
 * so the sink slices only what it keeps). Comments, doctype, CDATA and processing
 * instructions are dropped; an unclosed one hides the rest, never reveals it. A `<`
 * that starts no tag is text. A quote without a partner does not swallow the page.
 */
export function scanHtml(html: string, sink: HtmlSink): void {
  const length = html.length;
  // Lowercased once (ASCII only, so indices line up), on the first raw-text element.
  let lower: string | null = null;
  // `<title/>` and `<style/>` are complete elements inside svg and math, openers in HTML.
  let foreignDepth = 0;
  let textStart = 0;
  let i = 0;
  const flush = (end: number) => {
    if (end > textStart) {
      sink.text(textStart, end);
    }
  };

  while (i < length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      break;
    }
    const next = html.charCodeAt(lt + 1);
    if (next === 33 || next === 63) {
      flush(lt);
      // `<!-->` is a complete comment, so the search starts inside the opener.
      const marker = html.startsWith('<!--', lt) ? '-->' : '>';
      const end = html.indexOf(marker, lt + 2);
      i = textStart = end === -1 ? length : end + marker.length;
      continue;
    }
    const tag = isLetter(next === 47 ? html.charCodeAt(lt + 2) : next) ? readTag(html, lt, true) : null;
    if (!tag) {
      i = lt + 1;
      continue;
    }
    flush(lt);
    i = textStart = tag.end;
    const { name } = tag;
    const foreignRoot = name === 'svg' || name === 'math';
    if (tag.closing) {
      if (foreignRoot && foreignDepth > 0) {
        foreignDepth -= 1;
      }
      sink.close(name, lt, tag.end);
      continue;
    }
    if (foreignRoot && !tag.selfClosing) {
      foreignDepth += 1;
    }
    sink.open(name, tag.attrs, tag.selfClosing, lt, tag.end);

    const isLiteral = name === LITERAL_TEXT_ELEMENT;
    const isText = isLiteral || ESCAPABLE_RAW_TEXT_ELEMENTS.has(name);
    if (!isText && !RAW_TEXT_ELEMENTS.has(name)) {
      continue;
    }
    if (tag.selfClosing && foreignDepth > 0) {
      sink.close(name, tag.end, tag.end);
      continue;
    }
    lower ??= asciiLower(html);
    const needle = `</${name}`;
    let closeAt = lower.indexOf(needle, tag.end);
    while (closeAt !== -1 && isNameChar(lower.charCodeAt(closeAt + needle.length))) {
      closeAt = lower.indexOf(needle, closeAt + needle.length);
    }
    const contentEnd = closeAt === -1 ? length : closeAt;
    // Inside svg and math an xmp is a foreign element whose content a browser reads as
    // markup, hidden elements included, so it is dropped there and not shown as text.
    if (isText && contentEnd > tag.end && !(isLiteral && foreignDepth > 0)) {
      sink.text(tag.end, contentEnd, isLiteral);
    }
    i = textStart = contentEnd;
  }
  flush(length);
}
