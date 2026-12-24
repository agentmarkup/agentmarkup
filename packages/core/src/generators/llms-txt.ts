import { alternateHrefs, escapeAttribute } from '../alternate-links.js';
import { isMarkdownPageExcluded, markdownHrefForPagePath } from '../html.js';
import type {
  AgentMarkupConfig,
  ResolvedLlmsTxtEntry,
  ResolvedLlmsTxtSection,
} from '../types.js';

export interface LlmsFullTxtOptions {
  contentByUrl?: Record<string, string>;
}

export function generateLlmsTxt(config: AgentMarkupConfig): string | null {
  if (!config.llmsTxt) return null;

  const lines: string[] = [];
  const sections = resolveLlmsTxtSections(config);

  lines.push(`# ${collapseInline(config.name)}`);
  lines.push('');

  if (config.description) {
    lines.push(`> ${collapseInline(config.description)}`);
    lines.push('');
  }

  if (config.llmsTxt.instructions) {
    lines.push(config.llmsTxt.instructions);
    lines.push('');
  }

  pushWhenToUse(lines, config);

  for (const section of sections) {
    lines.push(`## ${collapseInline(section.title)}`);
    lines.push('');

    for (const entry of section.entries) {
      lines.push(renderLlmsTxtEntryLine(entry));
    }

    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

/**
 * Collapses newlines and runs of whitespace to single spaces so a multi-line
 * value cannot escape a single-line Markdown construct (H1, blockquote, list item).
 */
function collapseInline(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Renders the optional "when to use" guidance into the free-form details block
 * of llms.txt. Items are collapsed to single lines so a multi-line string
 * cannot escape its list item, and the block is skipped entirely when every
 * configured item is blank.
 */
function pushWhenToUse(lines: string[], config: AgentMarkupConfig): void {
  const items = (config.llmsTxt?.whenToUse ?? [])
    .map((item) => collapseInline(item))
    .filter((item) => item.length > 0);

  if (items.length === 0) {
    return;
  }

  lines.push(`**When to use ${collapseInline(config.name)}:**`);
  lines.push('');

  for (const item of items) {
    lines.push(`- ${item}`);
  }

  lines.push('');
}

/** Escapes Markdown link-label delimiters so a `]` in a title cannot close the label early. */
function escapeLinkText(text: string): string {
  return collapseInline(text).replace(/[\\[\]]/g, '\\$&');
}

/**
 * Percent-encodes characters that would break a bare Markdown link destination
 * (whitespace, parentheses, angle brackets, control chars) while leaving the
 * rest of the URL untouched, so a `)` in a query string cannot close the link early.
 */
function encodeLinkDestination(url: string): string {
  return Array.from(collapseInline(url))
    .map((char) => {
      const code = char.charCodeAt(0);
      if (/[\s()<>]/.test(char) || code <= 0x1f || code === 0x7f) {
        return `%${code.toString(16).toUpperCase().padStart(2, '0')}`;
      }
      return char;
    })
    .join('');
}

function renderLlmsTxtEntryLine(entry: {
  title: string;
  url: string;
  description?: string;
}): string {
  const description = entry.description
    ? `: ${collapseInline(entry.description)}`
    : '';
  return `- [${escapeLinkText(entry.title)}](${encodeLinkDestination(entry.url)})${description}`;
}

export function generateLlmsFullTxt(
  config: AgentMarkupConfig,
  options: LlmsFullTxtOptions = {}
): string | null {
  if (!config.llmsTxt || !config.llmsFullTxt?.enabled) {
    return null;
  }

  const sections = resolveLlmsTxtSections(config);
  const lines: string[] = [];

  lines.push(`# ${collapseInline(config.name)}`);
  lines.push('');

  if (config.description) {
    lines.push(`> ${collapseInline(config.description)}`);
    lines.push('');
  }

  if (config.llmsTxt.instructions) {
    lines.push(config.llmsTxt.instructions);
    lines.push('');
  }

  pushWhenToUse(lines, config);

  lines.push(
    'This optional agentmarkup context file expands the published llms.txt manifest with inline same-site markdown content when those mirrors are available.'
  );
  lines.push('');

  for (const section of sections) {
    lines.push(`## ${collapseInline(section.title)}`);
    lines.push('');

    for (const entry of section.entries) {
      lines.push(renderLlmsTxtEntryLine(entry));
    }

    const entriesWithContent = section.entries.filter((entry) =>
      Boolean(resolveLlmsFullContent(entry, options.contentByUrl))
    );

    if (entriesWithContent.length > 0) {
      lines.push('');
    }

    for (const entry of entriesWithContent) {
      const inlineContent = resolveLlmsFullContent(entry, options.contentByUrl);

      if (!inlineContent) {
        continue;
      }

      lines.push(`### ${collapseInline(entry.title)}`);
      lines.push('');

      if (entry.description) {
        lines.push(`> ${collapseInline(entry.description)}`);
        lines.push('');
      }

      lines.push(`Source: ${entry.canonicalUrl}`);
      if (entry.markdownUrl && entry.markdownUrl !== entry.canonicalUrl) {
        lines.push(`Preferred fetch: ${entry.url}`);
      }

      const normalizedBody = stripEmbeddedMarkdownPreamble(inlineContent);
      if (normalizedBody) {
        lines.push('');
        lines.push(normalizedBody);
      }

      lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

export function resolveLlmsTxtSections(
  config: AgentMarkupConfig
): ResolvedLlmsTxtSection[] {
  if (!config.llmsTxt) {
    return [];
  }

  const site = parseSiteUrl(config.site);
  return config.llmsTxt.sections.map((section) => ({
    title: section.title,
    entries: section.entries.map((entry) => resolveLlmsTxtEntry(config, site, entry)),
  }));
}

export function generateLlmsTxtDiscoveryLink(basePath = ''): string {
  const href = escapeAttribute(`${basePath.replace(/\/$/, '')}/llms.txt`);
  return `<link rel="alternate" type="text/plain" href="${href}" title="LLM-readable site summary" />`;
}

export function hasLlmsTxtDiscoveryLink(html: string, basePath = ''): boolean {
  return alternateHrefs(html, 'text/plain').includes(`${basePath.replace(/\/$/, '')}/llms.txt`);
}

export function getSiteBasePath(siteUrl: string): string {
  return parseSiteUrl(siteUrl).pathname.replace(/\/$/, '');
}

/** Absolute key for an emitted mirror. Disk paths have no query or fragment. */
export function buildAbsoluteMarkdownUrl(siteUrl: string, pagePath: string): string {
  const site = parseSiteUrl(siteUrl);
  site.pathname = markdownHrefForPagePath(pagePath, site.pathname);
  site.search = '';
  site.hash = '';
  return site.href;
}

function resolveLlmsTxtEntry(
  config: AgentMarkupConfig,
  site: URL,
  entry: { title: string; url: string; description?: string }
): ResolvedLlmsTxtEntry {
  const canonicalUrl = resolveUrl(config.site, entry.url);
  const target = new URL(canonicalUrl);
  const sameSite = target.origin === site.origin;
  const base = site.pathname.replace(/\/$/, '');
  const inOutput = sameSite && (target.pathname === base || target.pathname.startsWith(`${base}/`));
  // Adapters write index.md at the root of their output and match exclusions
  // against routes relative to that root, including on subdirectory installs.
  const pagePath = inOutput ? target.pathname.slice(base.length) || '/' : target.pathname;
  const htmlLike = isHtmlLikeRoute(pagePath);
  let markdownUrl: string | null = null;
  if (inOutput && htmlLike && !isMarkdownPageExcluded(pagePath, config.markdownPages?.exclude)) {
    target.pathname = markdownHrefForPagePath(pagePath, base);
    markdownUrl = target.href;
  }
  const preferMarkdown = config.markdownPages && config.markdownPages.enabled !== false &&
    config.llmsTxt?.preferMarkdownMirrors !== false;

  return {
    title: entry.title,
    description: entry.description,
    originalUrl: entry.url,
    url: markdownUrl && preferMarkdown ? markdownUrl : canonicalUrl,
    canonicalUrl,
    markdownUrl,
    sameSite,
    htmlLike,
  };
}

export function countInlinedLlmsFullEntries(
  sections: ResolvedLlmsTxtSection[],
  contentByUrl: Record<string, string>
): number {
  return sections.reduce(
    (sum, section) =>
      sum + section.entries.filter((entry) => resolveLlmsFullContent(entry, contentByUrl)).length,
    0
  );
}

function resolveLlmsFullContent(
  entry: ResolvedLlmsTxtEntry,
  contentByUrl: Record<string, string> | undefined
): string | null {
  if (!contentByUrl) {
    return null;
  }

  const mirror = entry.markdownUrl ?? entry.url;
  const withoutSuffix = mirror.split(/[?#]/, 1)[0];
  return (
    contentByUrl[mirror] ??
    // A literal % in a filename is %25 in the entry URL but not in the mirror key.
    contentByUrl[mirror.replaceAll('%25', '%')] ??
    contentByUrl[entry.url] ??
    contentByUrl[entry.canonicalUrl] ??
    (entry.sameSite
      ? (contentByUrl[withoutSuffix] ?? contentByUrl[withoutSuffix.replaceAll('%25', '%')])
      : null) ??
    null
  );
}

function stripEmbeddedMarkdownPreamble(markdown: string): string {
  const lines = markdown.trim().split('\n');

  trimLeadingBlankLines(lines);

  if (lines[0]?.startsWith('# ')) {
    lines.shift();
  }

  stripGeneratedMarkdownMetadata(lines);

  if (lines[0]?.startsWith('# ')) {
    lines.shift();
  }

  trimLeadingBlankLines(lines);
  return lines.join('\n').trim();
}

function stripGeneratedMarkdownMetadata(lines: string[]): void {
  while (true) {
    trimLeadingBlankLines(lines);

    if (lines[0]?.startsWith('> ')) {
      while (lines[0]?.startsWith('> ')) {
        lines.shift();
      }
      continue;
    }

    if (lines[0]?.startsWith('Source: ') || lines[0]?.startsWith('By ')) {
      lines.shift();
      continue;
    }

    break;
  }

  trimLeadingBlankLines(lines);
}

function trimLeadingBlankLines(lines: string[]): void {
  while (lines[0]?.trim() === '') {
    lines.shift();
  }
}

function resolveUrl(site: string, path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }

  const base = site.replace(/\/$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${cleanPath}`;
}

function parseSiteUrl(siteUrl: string): URL {
  try {
    const url = new URL(siteUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('unsupported-protocol');
    }
    return url;
  } catch {
    throw new Error(
      `[agentmarkup/core] Invalid config.site "${siteUrl}". Expected an absolute http(s) URL like "https://example.com".`
    );
  }
}

function isHtmlLikeRoute(pathname: string): boolean {
  if (pathname === '' || pathname === '/' || pathname.endsWith('/')) {
    return true;
  }

  if (pathname.toLowerCase().endsWith('.html')) {
    return true;
  }

  const lastSegment = pathname.split('/').pop() ?? '';
  return !lastSegment.includes('.');
}
