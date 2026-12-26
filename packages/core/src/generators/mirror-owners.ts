import { normalizePagePath } from '../html.js';
import type { ValidationResult } from '../types.js';
import { buildAbsoluteMarkdownUrl } from './llms-txt.js';

export interface MirrorFile {
  /** Slash-separated path as found on disk. */
  file: string;
  pagePath: string;
}

/**
 * Files whose page has the URL of another file, each with the file that keeps the URL:
 * `a b.html` and `a%20b.html`, or `docs.html` and `docs/index.html`. The two spellings of a
 * literal `%` count as one URL, because an llms.txt entry can use either. So do escapes the
 * URL parser keeps but a host decodes, as in `do%63s.html` or `docs/%69ndex.html`. The caller
 * leaves out files with the `mirrorPathIssue` "unaddressable".
 *
 * A name in the case a host looks for keeps the URL: `index.html` before `INDEX.html`. Then the
 * file without percent-escapes, since that is the one a host serves there, then the shorter
 * name, then the first in code point order.
 */
export function findMirrorOwners<T extends MirrorFile>(siteUrl: string, files: readonly T[]): Map<T, T> {
  const ranked = files
    .map((entry) => ({
      entry,
      otherCase: Number(hasOtherCaseSuffix(entry.file)),
      escapes: entry.file.match(/%[0-9a-f]{2}/gi)?.length ?? 0,
    }))
    .sort(
      (a, b) =>
        a.otherCase - b.otherCase ||
        a.escapes - b.escapes ||
        a.entry.file.length - b.entry.file.length ||
        (a.entry.file < b.entry.file ? -1 : Number(a.entry.file > b.entry.file))
    );
  const ownerByUrl = new Map<string, T>();
  const owners = new Map<T, T>();

  for (const { entry } of ranked) {
    const urls = [decodedPagePath(entry), entry.pagePath.replaceAll('%', '%25')].map((path) =>
      decodeAsciiEscapes(buildAbsoluteMarkdownUrl(siteUrl, path))
    );
    const owner = ownerByUrl.get(urls[0]) ?? ownerByUrl.get(urls[1]);
    if (owner) {
      owners.set(entry, owner);
    } else {
      for (const url of urls) ownerByUrl.set(url, entry);
    }
  }

  return owners;
}

/** `docs/INDEX.html` and `docs.HTML`: page paths ignore the case of these suffixes, hosts do not. */
function hasOtherCaseSuffix(file: string): boolean {
  const suffix = /(?:(?:^|\/)index)?\.html$/i.exec(file)?.[0] ?? '';
  return suffix !== suffix.toLowerCase();
}

/**
 * The page path of the decoded file name: `docs%2Findex.html` is `/docs`. An encoded `?`, `#` or
 * backslash stays, because decoded it would end the path or split it.
 */
function decodedPagePath({ file, pagePath }: MirrorFile): string {
  const decoded = file.replace(/%[2-7][0-9a-f]/gi, (escape) => {
    const char = decodeAsciiEscapes(escape);
    return /[?#\\\u007f]/.test(char) ? escape : char;
  });
  return decoded === file || !/\.html$/i.test(file) ? pagePath : normalizePagePath(`/${decoded.replace(/^\//, '')}`);
}

/** One spelling per URL, only to compare: `%63` is `c` and `%c3` is `%C3`. `%25` stays, or `%2563` would become `%63`. */
function decodeAsciiEscapes(url: string): string {
  return url.replace(/%[0-9a-f]{2}/gi, (escape) => {
    const code = Number.parseInt(escape.slice(1), 16);
    return code < 0x80 && code !== 0x25 ? String.fromCharCode(code) : escape.toUpperCase();
  });
}

/** The finding for a file in {@link findMirrorOwners}. It reports left-out output, so it is not a lint to disable. */
export function mirrorOwnerWarning(file: string, owner: string): ValidationResult {
  return {
    severity: 'warning',
    message: `Page file has the same URL as /${owner.replace(/^\//, '')}, which keeps it: no Markdown mirror, llms-full.txt content or _headers rule was generated for it`,
    path: `/${file.replace(/^\//, '')}`,
  };
}
