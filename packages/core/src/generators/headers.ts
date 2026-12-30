import type {
  ContentSignalDirective,
  ContentSignalHeadersConfig,
  ValidationResult,
} from '../types.js';
import { sanitizeForTerminal } from '../terminal.js';
import { httpUrl, isLinkTarget } from './canonical-url.js';
import { normalizePagePath } from '../html.js';
import { hasControlCharacters } from './sanitize.js';

const CONTENT_SIGNAL_MARKER_START = '# BEGIN agentmarkup Content-Signal';
const CONTENT_SIGNAL_MARKER_END = '# END agentmarkup Content-Signal';
const MARKDOWN_CANONICAL_MARKER_START = '# BEGIN agentmarkup Markdown canonicals';
const MARKDOWN_CANONICAL_MARKER_END = '# END agentmarkup Markdown canonicals';

export interface MarkdownCanonicalHeaderEntry {
  markdownPath: string;
  canonicalUrl: string;
}

export type MirrorPathIssue = 'unaddressable' | 'wildcard' | null;

// "?" and "#" end the path of a URL and "\\" is a slash in one. The rest are C0, DEL, C1
// and the line separators.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const UNADDRESSABLE = /[?#\\\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** The URL parser resolves these segments, also percent-encoded. `...html` is the page path `..`. */
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|(?:\.(?:html|md))?$)/i;
/** The page path of `docs/secret/.html` is that of `docs/secret.html`. */
const SUFFIX_ONLY = /(?:^|\/)\.(?:html|md)$/i;
/** `_headers` reads "*" as a splat and ":name" as a placeholder, also inside a segment. */
const HEADERS_WILDCARD = /[*:]/;

/**
 * Tells whether a built page can have a Markdown mirror and a `_headers` rule.
 * `unaddressable`: its page path would turn into the path of another page, so it gets
 * no mirror. `wildcard`: the mirror is fine, but a rule for it would match other pages.
 *
 * @param relativeHtmlFile Slash-separated file path as found on disk, before any normalization.
 * @param markdownPath Public path of the mirror, base path included.
 */
export function mirrorPathIssue(
  relativeHtmlFile: string,
  markdownPath: string
): MirrorPathIssue {
  if (
    UNADDRESSABLE.test(relativeHtmlFile) ||
    DOT_SEGMENT.test(relativeHtmlFile) ||
    SUFFIX_ONLY.test(relativeHtmlFile) ||
    losesTwoSuffixes(relativeHtmlFile)
  ) {
    return 'unaddressable';
  }
  return HEADERS_WILDCARD.test(markdownPath) ? 'wildcard' : null;
}

/** Page paths are normalized again on their way to a URL: `a.html.html` would end as the page `a.html`. */
function losesTwoSuffixes(relativeHtmlFile: string): boolean {
  if (!/\.html$/i.test(relativeHtmlFile)) return false;
  const pagePath = normalizePagePath(`/${relativeHtmlFile.replace(/^\//, '')}`);
  return normalizePagePath(pagePath) !== pagePath;
}

/** The finding for a page with a {@link mirrorPathIssue}. It reports left-out output, so it is not a lint to disable. */
export function mirrorPathWarning(
  issue: Exclude<MirrorPathIssue, null>,
  relativeHtmlFile: string,
  markdownPath: string
): ValidationResult {
  return {
    severity: 'warning',
    message:
      issue === 'unaddressable'
        ? 'Page file name contains "?", "#", a backslash, a control character, a "." or ".." segment or a double ".html", or is only ".html", and cannot be addressed as written: no Markdown mirror, llms-full.txt content or _headers rule was generated for it'
        : `Markdown mirror ${markdownPath} gets no canonical Link rule in _headers: "*" and ":" in its path would act as a wildcard or placeholder there`,
    // The page path of such a file can be the path of another page. The file name is not.
    path: `/${relativeHtmlFile.replace(/^\//, '')}`,
  };
}

export function generateContentSignalHeaderValue(
  config: ContentSignalHeadersConfig = {}
): string {
  const aiTrain = normalizeContentSignalDirective(config.aiTrain, 'aiTrain');
  const search = normalizeContentSignalDirective(config.search, 'search');
  const aiInput = normalizeContentSignalDirective(config.aiInput, 'aiInput');

  return `ai-train=${aiTrain}, search=${search}, ai-input=${aiInput}`;
}

export function generateContentSignalHeaders(
  config: ContentSignalHeadersConfig = {}
): string {
  const path = normalizeContentSignalPath(config.path ?? '/*');
  const value = generateContentSignalHeaderValue(config);

  return [
    CONTENT_SIGNAL_MARKER_START,
    path,
    `  Content-Signal: ${value}`,
    CONTENT_SIGNAL_MARKER_END,
  ].join('\n');
}

export function generateMarkdownCanonicalHeaders(
  entries: MarkdownCanonicalHeaderEntry[]
): string {
  const normalizedEntries = normalizeMarkdownCanonicalEntries(entries);

  return [
    MARKDOWN_CANONICAL_MARKER_START,
    ...normalizedEntries.flatMap((entry) => [
      entry.markdownPath,
      `  Link: ${generateMarkdownCanonicalHeaderValue(entry)}`,
      '',
    ]),
    MARKDOWN_CANONICAL_MARKER_END,
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

export function patchHeadersFile(
  existing: string | null,
  config: ContentSignalHeadersConfig = {},
  options: {
    /** Framework mount point for the Content-Signal rule. Mirror paths are already public paths. */
    contentSignalBasePath?: string;
    markdownCanonicalEntries?: MarkdownCanonicalHeaderEntry[];
  } = {}
): string {
  let nextHeaders = existing;

  if (config.enabled !== false) {
    const signalConfig = {
      ...config,
      path: mountedSignalPath(
        normalizeContentSignalPath(config.path ?? '/*'),
        options.contentSignalBasePath
      ),
    };
    nextHeaders = patchContentSignalHeaders(nextHeaders, signalConfig);
  }

  if (options.markdownCanonicalEntries?.length) {
    const normalizedEntries = normalizeMarkdownCanonicalEntries(
      options.markdownCanonicalEntries
    );
    nextHeaders = patchManagedHeadersBlock(nextHeaders, {
      markerStart: MARKDOWN_CANONICAL_MARKER_START,
      markerEnd: MARKDOWN_CANONICAL_MARKER_END,
      block: generateMarkdownCanonicalHeaders(normalizedEntries),
      matches: (headers) =>
        hasMatchingMarkdownCanonicalHeaders(headers, normalizedEntries),
    });
  }

  return nextHeaders ? ensureTrailingNewline(nextHeaders) : '';
}

export function patchMarkdownCanonicalHeaders(
  existing: string | null,
  entries: MarkdownCanonicalHeaderEntry[]
): string {
  if (entries.length === 0) {
    return existing ?? '';
  }

  const normalizedEntries = normalizeMarkdownCanonicalEntries(entries);
  return patchManagedHeadersBlock(existing, {
    markerStart: MARKDOWN_CANONICAL_MARKER_START,
    markerEnd: MARKDOWN_CANONICAL_MARKER_END,
    block: generateMarkdownCanonicalHeaders(normalizedEntries),
    matches: (headers) =>
      hasMatchingMarkdownCanonicalHeaders(headers, normalizedEntries),
  });
}

function generateMarkdownCanonicalHeaderValue(
  entry: MarkdownCanonicalHeaderEntry
): string {
  return `<${entry.canonicalUrl}>; rel="canonical"`;
}

function normalizeMarkdownCanonicalEntries(
  entries: MarkdownCanonicalHeaderEntry[]
): MarkdownCanonicalHeaderEntry[] {
  const byPath = new Map<string, MarkdownCanonicalHeaderEntry>();

  for (const entry of entries) {
    const markdownPath = sanitizeHeadersLineValue(
      entry.markdownPath,
      'markdown canonical markdownPath'
    );
    const canonicalUrl = sanitizeHeadersLineValue(
      entry.canonicalUrl,
      'markdown canonical canonicalUrl'
    );

    if (!markdownPath || !canonicalUrl) {
      continue;
    }

    // Builders leave such pages out with a warning. This stops a direct caller.
    if (!markdownPath.startsWith('/') || HEADERS_WILDCARD.test(markdownPath)) {
      throw new Error(
        `[agentmarkup/core] Invalid markdown canonical markdownPath ${sanitizeForTerminal(
          JSON.stringify(markdownPath)
        )}. Expected a path that starts with "/" and contains no "*" or ":".`
      );
    }

    // The value stands between `<` and `>`: anything else could start a second link.
    if (!isLinkTarget(canonicalUrl)) {
      throw new Error(
        `[agentmarkup/core] Invalid markdown canonical canonicalUrl ${sanitizeForTerminal(
          JSON.stringify(canonicalUrl)
        )}. Expected an absolute http(s) URL without spaces, quotes or angle brackets.`
      );
    }

    byPath.set(markdownPath, { markdownPath, canonicalUrl });
  }

  return Array.from(byPath.values()).sort((left, right) =>
    left.markdownPath.localeCompare(right.markdownPath)
  );
}

/**
 * Cloudflare Pages serves only the last rule block of a path. Where the site has its own
 * block for the Content-Signal path, the managed lines go into that block, and a managed
 * block of their own would drop the site's headers there.
 */
function patchContentSignalHeaders(
  existing: string | null,
  config: ContentSignalHeadersConfig & { path: string }
): string {
  const standalone = (headers: string | null) =>
    patchManagedHeadersBlock(headers, {
      markerStart: CONTENT_SIGNAL_MARKER_START,
      markerEnd: CONTENT_SIGNAL_MARKER_END,
      block: generateContentSignalHeaders(config),
      matches: (text) => hasMatchingContentSignalHeaders(text, config),
    });

  if (!existing) {
    return standalone(existing);
  }

  // The site's lines are those outside the managed ones, in either form.
  const siteLines = existing.split('\n');
  const start = siteLines.findIndex((line) => line.trim() === CONTENT_SIGNAL_MARKER_START);
  const end = siteLines.findIndex(
    (line, index) => index > start && line.trim() === CONTENT_SIGNAL_MARKER_END
  );
  let managedInBlock = false;

  if (start !== -1 && end !== -1) {
    managedInBlock = /^[ \t]/.test(siteLines[start]);
    siteLines.splice(start, end - start + 1);

    // A managed block of its own was written with one empty line around it.
    if (!managedInBlock) {
      if (start > 0 && !siteLines[start - 1].trim()) {
        siteLines.splice(start - 1, 1);
      } else if (start < siteLines.length && !siteLines[start].trim()) {
        siteLines.splice(start, 1);
      }
    }
  }

  let currentPath: string | null = null;
  let insertAfter = -1;
  let hasOwnSignal = false;
  let inMarkdownCanonicals = false;

  siteLines.forEach((line, index) => {
    const trimmed = line.trim();

    // The managed Markdown block is rewritten as a whole: its rules are not the site's.
    if (
      trimmed === MARKDOWN_CANONICAL_MARKER_START ||
      trimmed === MARKDOWN_CANONICAL_MARKER_END
    ) {
      inMarkdownCanonicals = trimmed === MARKDOWN_CANONICAL_MARKER_START;
      currentPath = null;
      return;
    }
    if (inMarkdownCanonicals) return;

    if (!trimmed) {
      currentPath = null;
    } else if (!/^[ \t]/.test(line)) {
      currentPath = trimmed;
      if (trimmed === config.path) insertAfter = index;
    } else if (currentPath === config.path) {
      if (/^Content-Signal:/i.test(trimmed)) hasOwnSignal = true;
      if (!trimmed.startsWith('#')) insertAfter = index;
    }
  });

  if (insertAfter === -1) {
    return standalone(managedInBlock ? siteLines.join('\n') : existing);
  }

  // A second Content-Signal line in one block would be joined to the site's own value.
  if (!hasOwnSignal) {
    const indent = /^[ \t]+/.exec(siteLines[insertAfter])?.[0] ?? '  ';
    siteLines.splice(
      insertAfter + 1,
      0,
      `${indent}${CONTENT_SIGNAL_MARKER_START}`,
      `${indent}Content-Signal: ${generateContentSignalHeaderValue(config)}`,
      `${indent}${CONTENT_SIGNAL_MARKER_END}`
    );
  }

  return ensureTrailingNewline(siteLines.join('\n'));
}

function patchManagedHeadersBlock(
  existing: string | null,
  options: {
    markerStart: string;
    markerEnd: string;
    block: string;
    matches: (headers: string) => boolean;
  }
): string {
  if (!existing) {
    return ensureTrailingNewline(options.block);
  }

  const startIdx = existing.indexOf(options.markerStart);
  const endIdx = existing.indexOf(options.markerEnd);

  if (startIdx !== -1 && endIdx !== -1) {
    const before = existing.slice(0, startIdx).trimEnd();
    const after = existing.slice(endIdx + options.markerEnd.length).trimStart();
    const parts = [before, options.block, after].filter(Boolean);
    return ensureTrailingNewline(parts.join('\n\n'));
  }

  if (options.matches(existing)) {
    return ensureTrailingNewline(existing);
  }

  return ensureTrailingNewline(`${existing.trimEnd()}\n\n${options.block}`);
}

function mountedSignalPath(path: string, basePath = ''): string {
  const base = basePath.replace(/\/$/, '');
  if (!base || path === base || path.startsWith(`${base}/`)) return path;
  if (path === '/') return base;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function hasMatchingContentSignalHeaders(
  existing: string,
  config: ContentSignalHeadersConfig = {},
  basePath = ''
): boolean {
  const path = normalizeContentSignalPath(config.path ?? '/*');
  // A static export can use the configured path or the framework's mounted path.
  const mountedPath = mountedSignalPath(path, basePath);
  const expectedValue = sortedDirectives(generateContentSignalHeaderValue(config));
  const lines = existing.split('\n');

  let currentPath: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed) {
      currentPath = null;
      continue;
    }

    if (!line.startsWith(' ') && !line.startsWith('\t')) {
      currentPath = trimmed;
      continue;
    }

    if (
      (currentPath === path || currentPath === mountedPath) &&
      /^Content-Signal:/i.test(trimmed) &&
      sortedDirectives(trimmed.slice('Content-Signal:'.length)) === expectedValue
    ) {
      return true;
    }
  }

  return false;
}

function sortedDirectives(value: string): string {
  return value.toLowerCase().split(',')
    .map((pair) => pair.split('=').map((part) => part.trim()).join('='))
    .sort()
    .join(',');
}

function normalizeContentSignalDirective(
  directive: ContentSignalDirective | undefined,
  field: 'aiTrain' | 'search' | 'aiInput'
): ContentSignalDirective {
  const value = directive ?? 'yes';

  if (value === 'yes' || value === 'no') {
    return value;
  }

  throw new Error(
    `[agentmarkup/core] Invalid contentSignalHeaders.${field} "${String(
      value
    )}". Expected "yes" or "no".`
  );
}

function normalizeContentSignalPath(path: string): string {
  const normalized = sanitizeHeadersLineValue(path, 'contentSignalHeaders.path');

  if (!normalized) {
    throw new Error(
      '[agentmarkup/core] Invalid contentSignalHeaders.path "". Expected a non-empty _headers path.'
    );
  }

  return normalized;
}

function sanitizeHeadersLineValue(value: string, field: string): string {
  if (hasControlCharacters(value)) {
    // Build tools print this message as it is, so the value is made visible here.
    throw new Error(
      `[agentmarkup/core] Invalid ${field} "${sanitizeForTerminal(value)}". _headers values must not contain control characters or newlines.`
    );
  }

  return value.trim();
}

function hasMatchingMarkdownCanonicalHeaders(
  existing: string,
  entries: MarkdownCanonicalHeaderEntry[]
): boolean {
  const expectedByPath = new Map(
    entries.map((entry) => [
      entry.markdownPath,
      comparableLinkValue(generateMarkdownCanonicalHeaderValue(entry)),
    ])
  );
  const matchedPaths = new Set<string>();
  const lines = existing.split('\n');

  let currentPath: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed) {
      currentPath = null;
      continue;
    }

    if (!line.startsWith(' ') && !line.startsWith('\t')) {
      currentPath = trimmed;
      continue;
    }

    if (
      currentPath &&
      expectedByPath.has(currentPath) &&
      /^Link:/i.test(trimmed) &&
      comparableLinkValue(trimmed.slice('Link:'.length).trim()) ===
        expectedByPath.get(currentPath)
    ) {
      matchedPaths.add(currentPath);
    }
  }

  return matchedPaths.size === expectedByPath.size;
}

/** An authored rule can spell the same URL differently, for example without the slash after the host. */
function comparableLinkValue(value: string): string {
  return value
    .replace(/^<([^<>]*)>/, (match, target: string) => `<${httpUrl(target) ?? target}>`)
    .toLowerCase();
}

function ensureTrailingNewline(value: string): string {
  return value.endsWith('\n') ? value : `${value}\n`;
}
