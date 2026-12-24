import type {
  ContentSignalDirective,
  ContentSignalHeadersConfig,
} from '../types.js';
import { sanitizeForTerminal } from '../terminal.js';
import { httpUrl, isLinkTarget } from './canonical-url.js';
import { hasControlCharacters } from './sanitize.js';

const CONTENT_SIGNAL_MARKER_START = '# BEGIN agentmarkup Content-Signal';
const CONTENT_SIGNAL_MARKER_END = '# END agentmarkup Content-Signal';
const MARKDOWN_CANONICAL_MARKER_START = '# BEGIN agentmarkup Markdown canonicals';
const MARKDOWN_CANONICAL_MARKER_END = '# END agentmarkup Markdown canonicals';

export interface MarkdownCanonicalHeaderEntry {
  markdownPath: string;
  canonicalUrl: string;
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
    nextHeaders = patchManagedHeadersBlock(nextHeaders, {
      markerStart: CONTENT_SIGNAL_MARKER_START,
      markerEnd: CONTENT_SIGNAL_MARKER_END,
      block: generateContentSignalHeaders(signalConfig),
      matches: (headers) => hasMatchingContentSignalHeaders(headers, signalConfig),
    });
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
