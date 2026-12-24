// String scans that replace regexes whose cost was superlinear on hostile input.

/** `value.replace(/[chars]+$/, '')`, without retrying the run from each of its characters. */
export function trimEndChars(value: string, chars: string): string {
  let end = value.length;
  while (end > 0 && chars.includes(value[end - 1])) {
    end -= 1;
  }
  return value.slice(0, end);
}

/**
 * The value of a trimmed `field: value` record whose field and colon match `prefix`, or
 * null when it does not match: what `/^field\s*:\s*(.*)$/i` captures. A value that holds a
 * line terminator `.` does not match (CR, LF, U+2028, U+2029) is no value, as there; the
 * regex found that out once per character of the blanks before it.
 */
export function fieldValue(record: string, prefix: RegExp): string | null {
  const match = prefix.exec(record);
  if (!match) {
    return null;
  }
  const value = record.slice(match[0].length).trimStart();
  return /[\n\r\u2028\u2029]/.test(value) ? null : value;
}

export interface MarkdownLink {
  index: number;
  /** The whole `[title](url)`. */
  raw: string;
  title: string;
  url: string;
}

/**
 * The matches of `/\[((?:\\.|[^\]\\])*)\]\(([^)]*)\)/g` in document order. The regex read
 * the rest of the line again from every `[` whose link never closes. All the `[` inside one
 * label end at the same `]`, so when one of them is no link, none is, and the scan goes on
 * behind the label.
 *
 * `linkEnd` finds the `)` that ends the link whose destination starts at an offset. It may
 * return -1 only when no `)` follows.
 */
export function scanMarkdownLinks(
  text: string,
  linkEnd: (text: string, from: number) => number = firstParenthesis
): MarkdownLink[] {
  const links: MarkdownLink[] = [];
  let open = text.indexOf('[');
  while (open !== -1) {
    const labelEnd = skipLinkLabel(text, open + 1);
    let next = labelEnd + 1;
    if (text.startsWith('](', labelEnd)) {
      const close = linkEnd(text, labelEnd + 2);
      if (close === -1) {
        // No later link can close either.
        break;
      }
      next = close + 1;
      links.push({
        index: open,
        raw: text.slice(open, next),
        title: text.slice(open + 1, labelEnd),
        url: text.slice(labelEnd + 2, close),
      });
    }
    open = text.indexOf('[', next);
  }
  return links;
}

function firstParenthesis(text: string, from: number): number {
  return text.indexOf(')', from);
}

/**
 * The `)` of a link whose destination is `<...>` or a run without spaces that may hold one
 * balanced level of parentheses, then an optional title. The title is read on its own, so a
 * parenthesis inside it does not end the link. Anything else, such as a destination with an
 * unbalanced `(`, ends at the first `)`. In regex form, the group being the destination:
 * `(\s*(?:<[^<>]*>|(?:[^\s()]|\([^\s()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*|[^)]*)\)`
 *
 * Linear over a whole line: a run that ends without its `)` holds only links that close
 * inside it, and the search for the end of a title or a `<...>` stops at the next one's start.
 */
export function inlineLinkEnd(text: string, from: number): number {
  const start = nextMatch(text, /\S/g, from);
  let end = -1;
  if (text[start] === '<') {
    const close = nextMatch(text, /[<>]/g, start + 1);
    end = text[close] === '>' ? endAfterDestination(text, close + 1) : -1;
  }
  if (end === -1) {
    end = endAfterDestination(text, destinationRunEnd(text, start));
  }
  if (end === -1) {
    // An empty destination before a title: `( "a title")`.
    end = endAfterDestination(text, from);
  }
  return end === -1 ? firstParenthesis(text, from) : end;
}

/** Where `(?:[^\s()]|\([^\s()]*\))*` stops. */
function destinationRunEnd(text: string, from: number): number {
  let at = nextMatch(text, /[\s()]/g, from);
  while (text[at] === '(') {
    const close = nextMatch(text, /[\s()]/g, at + 1);
    if (text[close] !== ')') {
      break;
    }
    at = nextMatch(text, /[\s()]/g, close + 1);
  }
  return at;
}

/** The `)` after a destination and its optional title, or -1. */
function endAfterDestination(text: string, from: number): number {
  let at = nextMatch(text, /\S/g, from);
  if (at > from) {
    const quote = text[at];
    let titleEnd = -1;
    if (quote === '"' || quote === "'") {
      titleEnd = text.indexOf(quote, at + 1);
    } else if (quote === '(') {
      const close = nextMatch(text, /[()]/g, at + 1);
      titleEnd = text[close] === ')' ? close : -1;
    }
    if (titleEnd !== -1) {
      at = nextMatch(text, /\S/g, titleEnd + 1);
    }
  }
  return text[at] === ')' ? at : -1;
}

/** Offset of the first match of a global one-character pattern, or the end of the text. */
function nextMatch(text: string, pattern: RegExp, from: number): number {
  pattern.lastIndex = from;
  return pattern.exec(text)?.index ?? text.length;
}

/** Where `(?:\\.|[^\]\\])*` stops: at a `]`, a backslash that escapes nothing, or the end. */
function skipLinkLabel(text: string, from: number): number {
  let at = from;
  while (at < text.length && text[at] !== ']') {
    if (text[at] === '\\') {
      if (at + 1 === text.length || /[\n\r\u2028\u2029]/.test(text[at + 1])) {
        break;
      }
      at += 1;
    }
    at += 1;
  }
  return at;
}

/** ``text.replace(/```[^\n]*\n([\s\S]*?)```/g, ' $1 ')``: a fence that never closes ends the scan. */
export function unwrapFences(text: string): string {
  let out = '';
  let last = 0;
  for (;;) {
    const open = text.indexOf('```', last);
    const lineEnd = open === -1 ? -1 : text.indexOf('\n', open + 3);
    const close = lineEnd === -1 ? -1 : text.indexOf('```', lineEnd + 1);
    if (close === -1) {
      return out + text.slice(last);
    }
    out += `${text.slice(last, open)} ${text.slice(lineEnd + 1, close)} `;
    last = close + 3;
  }
}

/**
 * `text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')`. Here a backslash escapes nothing, and an
 * empty label or destination is no link. As above, the `[` before one `]` fail together.
 */
export function unwrapInlineLinks(text: string): string {
  let out = '';
  let last = 0;
  let open = text.indexOf('[');
  while (open !== -1) {
    const labelEnd = text.indexOf(']', open + 1);
    if (labelEnd === -1) {
      break;
    }
    let next = labelEnd + 1;
    if (labelEnd > open + 1 && text[next] === '(') {
      const close = text.indexOf(')', next + 1);
      if (close === -1) {
        break;
      }
      if (close > next + 1) {
        out += text.slice(last, open) + text.slice(open + 1, labelEnd);
        next = close + 1;
        last = next;
      }
    }
    open = text.indexOf('[', next);
  }
  return out + text.slice(last);
}
