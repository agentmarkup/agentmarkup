// String functions of the Markdown generator: character references, escaping, link
// destinations, code delimiters. Page text is decoded exactly once, here, and leaves
// this module either escaped (prose) or delimited (code): a CommonMark or GFM renderer
// that passes raw HTML through must never see markup the page only talked about.
//
// No pattern below may backtrack over a long run: each is a character class, an
// anchored test or has bounded repeats.

const TYPOGRAPHIC_REFERENCES = new Map([
  ['nbsp', ' '],
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['middot', '·'],
  ['ndash', '–'],
  ['mdash', '—'],
  ['hellip', '…'],
  ['lsquo', '‘'],
  ['rsquo', '’'],
  ['ldquo', '“'],
  ['rdquo', '”'],
]);

/**
 * Every other HTML reference whose value holds an ASCII character. They are decoded so
 * that the escaper sees them: a passed-through `&grave;` or `&bsol;` would hand the
 * reader a delimiter or a backslash that was never escaped.
 */
const ASCII_REFERENCES = new Map([
  ['Tab', '\t'], ['NewLine', '\n'], ['excl', '!'], ['num', '#'], ['dollar', '$'], ['percnt', '%'],
  ['lpar', '('], ['rpar', ')'], ['ast', '*'], ['midast', '*'], ['plus', '+'], ['comma', ','],
  ['period', '.'], ['sol', '/'], ['colon', ':'], ['semi', ';'], ['equals', '='], ['quest', '?'],
  ['commat', '@'], ['lsqb', '['], ['lbrack', '['], ['bsol', '\\'], ['rsqb', ']'], ['rbrack', ']'],
  ['Hat', '^'], ['lowbar', '_'], ['UnderBar', '_'], ['grave', '`'], ['DiacriticalGrave', '`'],
  ['lcub', '{'], ['lbrace', '{'], ['verbar', '|'], ['vert', '|'], ['VerticalLine', '|'],
  ['rcub', '}'], ['rbrace', '}'], ['nvlt', '<\u20d2'], ['nvgt', '>\u20d2'], ['bne', '=\u20e5'], ['fjlig', 'fj'],
]);
const ASCII_REFERENCES_LOWER = new Map([...ASCII_REFERENCES].map(([name, value]) => [name.toLowerCase(), value]));

/** Stands for the `&` of a reference that is passed through to the reader (`&copy;`). A noncharacter. */
const PASSED_AMPERSAND = '\uffff';
const REFERENCE_RE = /&(#x[0-9a-f]{1,8}|#[0-9]{1,8}|[a-z][a-z0-9]{0,31});/gi;
/** What follows an `&` that every decoder may read as a reference. */
const REFERENCE_AHEAD_RE = /#|[a-z][a-z0-9]{0,31};/iy;
/** A name that may stand without its `;`. One letter more than any known name has, so a longer run matches none. */
const BARE_NAME_AHEAD_RE = /[a-z]{1,24}/iy;
/** Every control character except tab and newline, plus the two Unicode line separators. */
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g;

function isControl(code: number): boolean {
  return code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029;
}

function isAlphanumeric(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/**
 * - `text`: prose. Unknown named references are passed through, controls become spaces.
 * - `url`: an attribute that becomes a destination. As `text`, with controls kept.
 * - `literal`: code and values compared in this module. Unknown references stay text.
 */
export type DecodeMode = 'text' | 'url' | 'literal';

export function decodeReferences(source: string, mode: DecodeMode): string {
  const value = source.includes(PASSED_AMPERSAND)
    ? source.replaceAll(PASSED_AMPERSAND, '\ufffd')
    : source;
  if (!value.includes('&')) {
    return value;
  }

  return value.replace(REFERENCE_RE, (whole: string, name: string) => {
    const lower = name.toLowerCase();
    if (lower.startsWith('#')) {
      const code = lower.startsWith('#x')
        ? Number.parseInt(lower.slice(2), 16)
        : Number.parseInt(lower.slice(1), 10);
      if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) || code === 0xffff) {
        return whole;
      }
      if (code === 0) {
        return '\ufffd';
      }
      return mode === 'text' && isControl(code) ? ' ' : String.fromCodePoint(code);
    }

    const known = TYPOGRAPHIC_REFERENCES.get(lower) ?? ASCII_REFERENCES.get(name);
    if (known !== undefined) {
      return mode === 'text' && isControl(known.charCodeAt(0)) ? ' ' : known;
    }
    // `&ltimg;` is a tag for a decoder that accepts `&lt` without the semicolon.
    if (mode === 'literal' || ASCII_REFERENCES_LOWER.has(lower) || /^(?:lt|gt|amp)/.test(lower)) {
      return whole;
    }
    return `${PASSED_AMPERSAND}${name};`;
  });
}

/**
 * Page text that a browser shows as written (`<xmp>`): nothing is decoded, so the escaper
 * sees every `&`. Only the stand-in for a passed `&` is taken out, as `decodeReferences` does.
 */
export function literalText(source: string): string {
  return source.includes(PASSED_AMPERSAND) ? source.replaceAll(PASSED_AMPERSAND, '\ufffd') : source;
}

/** As lenient as any decoder: a reference of any length, in any case, with or without its `;`. */
const LENIENT_REFERENCE_RE = /&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z]+));?/gi;

/**
 * What a reader gets that decodes the finished Markdown once more before rendering it.
 * Prose is safe there because its `&` is escaped. Code and URLs cannot be escaped, so
 * their delimiters and schemes are chosen to hold for this text too.
 */
function decodeAgain(text: string): string {
  if (!text.includes('&')) {
    return text;
  }
  return text.replace(LENIENT_REFERENCE_RE, (whole: string, hex?: string, decimal?: string, name?: string) => {
    if (name === undefined) {
      const code = hex === undefined ? Number.parseInt(decimal!, 10) : Number.parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    const known = lenientReference(name);
    return known ? known.value + (known.length < name.length ? whole.slice(1 + known.length) : '') : whole;
  });
}

/** What the most lenient decoder makes of the letters after an `&`, and how many of them it uses. */
function lenientReference(letters: string): { value: string; length: number } | null {
  const lower = letters.toLowerCase();
  const value = TYPOGRAPHIC_REFERENCES.get(lower) ?? ASCII_REFERENCES_LOWER.get(lower);
  if (value !== undefined) {
    return { value, length: lower.length };
  }
  const legacy = /^(?:lt|gt|amp|quot)/.exec(lower)?.[0];
  return legacy ? { value: TYPOGRAPHIC_REFERENCES.get(legacy)!, length: legacy.length } : null;
}

/** `&#10;` shown as code: a line break inside the delimiters for a reader that decodes once more. */
export function hasEncodedLineBreak(code: string): boolean {
  return /[\n\r]/.test(decodeAgain(code.replace(/[\n\r]/g, ' ')));
}

/** `&#124;` or a backslash reference shown as code, which would split a table cell. */
export function hasEncodedPipe(code: string): boolean {
  return /[|\\]/.test(decodeAgain(code.replace(/[|\\]/g, ' ')));
}

/** One line: controls and every run of whitespace become a single space. */
export function collapseLine(text: string): string {
  return text.replace(CONTROL_RE, ' ').replace(/\s+/g, ' ');
}

/**
 * Escapes decoded page text for prose. Backslashes, not entities: an `&lt;` would turn
 * into a tag for a reader that decodes entities before it renders. Must see whole runs
 * of adjacent text, or a reference split across two text nodes gets through.
 */
export function escapeProse(text: string): string {
  const escaped = text.replace(/[\\<`[\]&]|~{3,}/g, (match, at: number) => {
    if (match === '\\') {
      return isAlphanumeric(text.charCodeAt(at + 1)) ? match : '\\\\';
    }
    if (match === '&') {
      return startsReference(text, at) || bareReference(text, at) !== null ? '\\&' : match;
    }
    // Includes a run of tildes: it would open a fence that literal code could then close.
    return `\\${match}`;
  });
  return escaped.replaceAll(PASSED_AMPERSAND, '&');
}

function startsReference(text: string, ampersand: number): boolean {
  REFERENCE_AHEAD_RE.lastIndex = ampersand + 1;
  return REFERENCE_AHEAD_RE.test(text);
}

/** The value of a reference without `;` for the decoder that `decodeAgain` models: `&bsol<` is `\\<` there. */
function bareReference(text: string, ampersand: number): string | null {
  BARE_NAME_AHEAD_RE.lastIndex = ampersand + 1;
  const letters = BARE_NAME_AHEAD_RE.exec(text)?.[0];
  return letters ? (lenientReference(letters)?.value ?? null) : null;
}

/** One `>`, `- ` or `1. ` at the start of a line: a blockquote or list item typed on the page. */
const CONTAINER_MARKER_RE = / ?(?:>|(?:[-*+]|\d{1,9}[.)])(?= ))/y;

/** An escaped line break reference (`\&#10;`), which a reader that decodes once more turns into one. */
const ENCODED_LINE_BREAK_RE = /(\\&(?:#x0*[ad](?![0-9a-f])|#0*1[03](?![0-9])|newline);?)/i;

/**
 * Page text that is only `--- | ---` would turn the lines around it into a GFM table,
 * whose cells split at every `|`, code spans included. Expects one finished line,
 * whitespace collapsed.
 */
export function escapeTableDelimiter(line: string): string {
  if (!line.includes('-') || !(line.includes('|') || line.includes(':'))) {
    return line;
  }
  return line.includes('\\&') ? line.split(ENCODED_LINE_BREAK_RE).map(escapeDelimiterRow).join('') : escapeDelimiterRow(line);
}

function escapeDelimiterRow(line: string): string {
  let start = 0;
  CONTAINER_MARKER_RE.lastIndex = 0;
  while (CONTAINER_MARKER_RE.test(line)) {
    start = CONTAINER_MARKER_RE.lastIndex;
  }
  return /[^-|: ]/.test(line.slice(start)) ? line : line.replace(/[|:]/g, (mark) => `\\${mark}`);
}

/** Makes every `|` of a rendered cell an escaped one for parsers that pair backslashes and for those that do not. */
export function escapeCellPipes(cell: string): string {
  return cell.replace(/\\+\|?|\|/g, (run) => {
    if (!run.endsWith('|')) {
      return run;
    }
    const slashes = run.length - 1;
    return `${run.slice(0, -1)}${slashes % 2 === 0 ? '\\' : '\\\\'}|`;
  });
}

function percentEncode(character: string): string {
  return character < '\u0080'
    ? `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
    : encodeURIComponent(character);
}

/** A decoded URL with nothing left that ends a destination, a line or a table cell, or starts a tag. */
export function encodeUrl(url: string): string {
  const encoded = url
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0020\u007f-\u009f\u2028\u2029<>()[\]\\`"|]/g, percentEncode);
  return encoded
    .replace(/&/g, (match, at: number) => {
      // `?tab=1&num=2` is an ordinary query: a bare name counts when its value could end the destination.
      const breaks = startsReference(encoded, at) || /[\n<>()[\]\\`|&]/.test(bareReference(encoded, at) ?? '');
      return breaks ? '&amp;' : match;
    })
    .replaceAll(PASSED_AMPERSAND, '&');
}

const SCRIPT_URL_RE = /^(?:javascript|vbscript|data):/i;

/** The destination for a raw `href` value; empty when the link must keep only its label. */
export function linkDestination(rawHref: string): string {
  const url = trimUrl(decodeReferences(rawHref, 'url'));
  let reading = url;
  for (let round = 0; round < 3; round += 1) {
    if (SCRIPT_URL_RE.test(reading)) {
      return '';
    }
    // `javascript&amp;colon;` is a script URL for a reader that decodes again.
    reading = trimUrl(decodeAgain(reading));
  }
  // What the last decode gave is read as well.
  return SCRIPT_URL_RE.test(reading) ? '' : encodeUrl(url);
}

/** As browsers do: `java&#9;script:` is a script URL. */
function trimUrl(value: string): string {
  const url = value.replace(/[\t\n\r]/g, '');
  let start = 0;
  let end = url.length;
  while (start < end && url.charCodeAt(start) <= 32) {
    start += 1;
  }
  while (end > start && url.charCodeAt(end - 1) <= 32) {
    end -= 1;
  }
  return url.slice(start, end);
}

/** The delimiter must be longer than any backtick run in the code, also in the code decoded once more. */
function longestBacktickRun(code: string): number {
  let longest = 0;
  // Decoding again only adds backticks, so this run is never shorter than the one as written.
  for (const [run] of decodeAgain(code).matchAll(/`+/g)) {
    longest = Math.max(longest, run.length);
  }
  return longest;
}

/** Literal text as a one-line code span, delimited by more backticks than it contains. */
export function codeSpan(text: string, collapse: boolean): string {
  const line = collapse
    ? collapseLine(text)
    : text.replace(/[\r\n]+/g, ' ').replace(CONTROL_RE, ' ');
  const code = line.trim();
  if (!code) {
    return '';
  }
  const delimiter = '`'.repeat(longestBacktickRun(code) + 1);
  const padding = /^`|`$/.test(decodeAgain(code)) ? ' ' : '';
  return `${delimiter}${padding}${code}${padding}${delimiter}`;
}

/** Literal text as the lines of a fenced block; null when there is no code. */
export function fencedBlock(text: string, language: string): string[] | null {
  const code = text.replace(/\r\n?/g, '\n').replace(CONTROL_RE, ' ').trimEnd();
  if (!code) {
    return null;
  }
  // Markdown examples can themselves contain fenced blocks.
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(code) + 1));
  return [fence + language, ...code.split('\n'), fence];
}
