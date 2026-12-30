import type { AgentMarkupConfig, JsonLdBase } from './types.js';
import { blockPattern, scanBlocks } from './html-scan.js';

/** Match a type attribute (including minified HTML), not a data-type suffix. */
const JSON_LD_SCRIPT_BLOCKS = blockPattern(['script'], {
  openerEndsAtGt: true,
  closeAllowsSpace: true,
  openerMust: /\stype\s*=\s*(?:(['"])application\/ld\+json\1|application\/ld\+json(?=[\s>]))/gi,
});

export function collectSchemasForPage(
  config: AgentMarkupConfig,
  pagePath: string | undefined
) {
  const schemas = [...(config.globalSchemas ?? [])];

  if (config.pages && pagePath) {
    for (const page of config.pages) {
      if (matchesPage(pagePath, page.path)) {
        schemas.push(...page.schemas);
      }
    }
  }

  return schemas;
}

export function normalizePagePath(path: string): string {
  const cleanPath = path.split(/[?#]/, 1)[0];
  const withoutIndex = cleanPath.replace(/\/index\.html$/i, '/');
  const withoutHtml = withoutIndex.replace(/\.html$/i, '');

  if (withoutHtml === '' || withoutHtml === '/') {
    return '/';
  }

  return withoutHtml.endsWith('/') ? withoutHtml.slice(0, -1) : withoutHtml;
}

export function matchesPage(actual: string, configured: string): boolean {
  return normalizePagePath(actual) === normalizePagePath(configured);
}

/**
 * False for a `.html` file that holds no markup at all, such as the file a search engine
 * asks for to verify a site: one line of text that must stay exactly as it is. Such a
 * file is not a page. A fragment without `<html>`, `<head>` or `<body>` still is one.
 */
export function isHtmlDocument(html: string): boolean {
  return /<[a-z!/]/i.test(html);
}

export function injectJsonLdTags(html: string, tags: string): string {
  return injectHeadContent(html, tags);
}

export function injectHeadContent(html: string, content: string): string {
  const headEnd = html.search(/<\/head\s*>/i);
  const at = headEnd === -1 ? bodyOpenerIndex(html) : headEnd;
  return at === -1
    ? `${html}\n${content}`
    : `${html.slice(0, at)}${content}\n${html.slice(at)}`;
}

export function hasExistingJsonLdScripts(html: string): boolean {
  return scanBlocks(html, JSON_LD_SCRIPT_BLOCKS, 1).length > 0;
}

export function extractJsonLdScriptContents(html: string): string[] {
  return scanBlocks(html, JSON_LD_SCRIPT_BLOCKS)
    .map((match) => match.content.trim())
    .filter(Boolean);
}

export function findExistingJsonLdTypes(html: string): Set<string> {
  const types = new Set<string>();
  for (const content of extractJsonLdScriptContents(html)) {
    try {
      collectJsonLdTypes(JSON.parse(content), types);
    } catch {
      // Ignore invalid or non-JSON script content. Existing validation remains explicit.
    }
  }

  return types;
}

export function filterJsonLdByExistingTypes(
  schemas: JsonLdBase[],
  html: string
): JsonLdBase[] {
  const existingTypes = findExistingJsonLdTypes(html);
  if (existingTypes.size === 0) {
    return schemas;
  }

  return schemas.filter((schema) =>
    getJsonLdTypes(schema).every((type) => !existingTypes.has(type))
  );
}

/**
 * Accepts Windows separators. On other systems a backslash is part of a file name, and
 * `mirrorPathIssue` must have refused such a name before its result is used as a path.
 */
export function markdownFileNameFromHtmlFile(fileName: string): string {
  const normalized = fileName.replace(/\\/g, '/');

  if (normalized === 'index.html') {
    return 'index.md';
  }

  if (/\/index\.html$/i.test(normalized)) {
    return normalized.replace(/\/index\.html$/i, '.md');
  }

  return normalized.replace(/\.html$/i, '.md');
}

/**
 * True when a page path is listed in `markdownPages.exclude`. Comparison uses
 * the same normalization as `pages[].path`, so "/404", "/404/" and "/404.html"
 * are all the same entry.
 */
export function isMarkdownPageExcluded(
  pagePath: string,
  exclude: string[] | undefined
): boolean {
  if (!exclude || exclude.length === 0) {
    return false;
  }

  return exclude.some((candidate) => matchesPage(pagePath, candidate));
}

export function markdownHrefForPagePath(path: string, basePath = ''): string {
  const normalized = normalizePagePath(path);
  const mirror = normalized === '/' ? '/index.md' : `${normalized}.md`;
  return basePath.replace(/\/$/, '') + mirror;
}

/** `html.search(/<body\b[^>]*>/i)`: when no `>` follows the first opener, none follows a later one. */
function bodyOpenerIndex(html: string): number {
  const at = html.search(/<body\b/i);
  return at !== -1 && html.includes('>', at) ? at : -1;
}

function collectJsonLdTypes(value: unknown, types: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectJsonLdTypes(item, types);
    }
    return;
  }

  if (!value || typeof value !== 'object') {
    return;
  }

  const record = value as Record<string, unknown>;

  for (const type of getTypeValues(record['@type'])) {
    types.add(type);
  }

  if ('@graph' in record) {
    collectJsonLdTypes(record['@graph'], types);
  }
}

function getJsonLdTypes(schema: JsonLdBase): string[] {
  return getTypeValues(schema['@type']);
}

function getTypeValues(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value.toLowerCase()];
  }

  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.toLowerCase());
  }

  return [];
}
