import { markdownHrefForPagePath } from '../html.js';
import { escapeAttribute } from '../alternate-links.js';
import { scanHtml } from '../html-tokens.js';
import { httpUrl, pageUrl } from './canonical-url.js';
import { collapseLine, decodeReferences, encodeUrl, escapeProse } from './markdown-text.js';
import { ElementStack, findEndless, isAriaHidden, lacksDoctype, type Attributes, type OpenElement, type PageFacts } from './markdown-elements.js';
import { renderMarkdown, type Range } from './markdown-walker.js';
import type { ValidationResult } from '../types.js';

export interface PageMarkdownOptions {
  html: string;
  pagePath?: string;
  siteUrl?: string;
}

interface HeadMetadata {
  /** Decoded text on one line, not escaped. */
  title: string | null;
  description: string | null;
  canonical: string | null;
}

interface PageOutline extends HeadMetadata {
  main: Range | null;
  article: Range | null;
  body: Range | null;
  noscripts: Range[];
  facts: PageFacts;
}

/** Below this many characters a body is a client shell and its noscript content is used. */
const MIN_BODY_TEXT = 40;

/**
 * Longest page, in characters, that gets a mirror. Escaping makes one character of HTML
 * up to nine of Markdown, and V8 ends the process, without an exception, on arrays that
 * grow past its limits while a string is built.
 */
export const MAX_PAGE_LENGTH = 16 * 1024 * 1024;

/** True for a page that gets no generated mirror because of its length. */
export function isPageTooLong(html: string): boolean {
  return html.length > MAX_PAGE_LENGTH;
}

/** The finding for a page without a mirror. It reports left-out output, so it is not a lint to disable. */
export function missingMirrorWarning(pagePath: string): ValidationResult {
  return {
    severity: 'warning',
    message:
      'Page has no content for a Markdown mirror or is longer than 16 Mi characters: no mirror, alternate link, llms-full.txt content or _headers rule was generated for it',
    path: pagePath,
  };
}

/** Empty when the page has nothing to show or is longer than `MAX_PAGE_LENGTH`: callers write no mirror then. */
export function generatePageMarkdown(options: PageMarkdownOptions): string {
  if (isPageTooLong(options.html)) {
    return '';
  }
  const outline = scanPage(options.html);
  const lines: string[] = [];
  const title = outline.title ? `# ${escapeProse(outline.title)}` : null;
  const sourceUrl = resolveMarkdownCanonicalUrl(options, outline);

  if (title) {
    lines.push(title);
  }

  if (outline.description) {
    lines.push('');
    lines.push(`> ${escapeProse(outline.description)}`);
  }

  if (sourceUrl) {
    lines.push('');
    lines.push(`Source: ${sourceLineUrl(sourceUrl)}`);
  }

  const body = stripDuplicateTitle(renderContent(options.html, outline), title);
  if (body) {
    lines.push('');
    lines.push(body);
  }

  const output = escapeFrontMatter(lines.join('\n').trim());
  return output ? `${output}\n` : '';
}

/** The host stays as the URL parser wrote it: the brackets of an IPv6 address are part of it. */
function sourceLineUrl(sourceUrl: string): string {
  const { origin } = new URL(sourceUrl);
  return origin + encodeUrl(sourceUrl.slice(origin.length));
}

/**
 * A first line that opens front matter (YAML, TOML, JSON and two rarer markers) would
 * take the lines up to its closing marker with it, the opening fence of a code block included.
 */
function escapeFrontMatter(markdown: string): string {
  if (/^---(?:\n|$)/.test(markdown)) {
    // A thematic break, written with the marker that has no second meaning.
    return `***${markdown.slice(3)}`;
  }
  return /^(?:---|\+\+\+|;;;|= yaml =|\{)/.test(markdown) ? `\\${markdown}` : markdown;
}

export function generateMarkdownAlternateLink(pagePath: string, basePath = ''): string {
  const href = markdownHrefForPagePath(pagePath, basePath);
  return `<link rel="alternate" type="text/markdown" href="${escapeAttribute(
    href
  )}" title="Markdown version of this page" />`;
}

/**
 * The first authored canonical that is an absolute http(s) URL, on any origin, else the
 * URL of the page under the configured site. Always in the form the URL parser writes.
 */
export function resolveMarkdownCanonicalUrl(
  options: PageMarkdownOptions,
  metadata: HeadMetadata = scanPage(options.html.slice(0, MAX_PAGE_LENGTH))
): string | null {
  if (metadata.canonical) {
    return metadata.canonical;
  }

  if (!options.pagePath || !options.siteUrl) {
    return null;
  }

  return pageUrl(options.siteUrl, options.pagePath);
}

/** Tracks the range of the first element of a name, same-name nesting honoured. */
class ElementRange {
  range: Range | null = null;
  private depth = 0;

  constructor(private readonly documentEnd: number) {}

  /** A hidden element is no candidate, but its closing tag must not end the range around it. */
  open(contentStart: number, hidden: boolean): void {
    if (!this.range) {
      if (hidden) {
        return;
      }
      this.range = { start: contentStart, end: this.documentEnd };
      this.depth = 1;
    } else if (this.depth > 0) {
      this.depth += 1;
    }
  }

  /** True when this closes the element. */
  close(contentEnd: number): boolean {
    if (this.depth === 0 || (this.depth -= 1) > 0) {
      return false;
    }
    this.range!.end = contentEnd;
    return true;
  }
}

/** Follows which parts of the page a mirror leaves out, so that no root, title or fallback is taken from one. */
class HiddenParts extends ElementStack<OpenElement> {
  get hidden(): boolean {
    return this.skipping;
  }

  protected createFrame(name: string, start: number): OpenElement {
    return { name, start };
  }

  /** A form around the content root is a page wrapper (ASP.NET puts one around every page), not a widget. */
  protected override isSkipped(name: string, attrs: Attributes): boolean {
    return name === 'form' ? isAriaHidden(attrs) : super.isSkipped(name, attrs);
  }

  protected enter(): void {}
  protected leave(): void {}
  protected voidElement(): void {}
}

/**
 * One pass for the head metadata and the content candidates. Tags in comments, scripts
 * and attribute values are not reported by the scanner, so none can be forged there.
 */
function scanPage(html: string): PageOutline {
  const length = html.length;
  const roots = {
    main: new ElementRange(length),
    article: new ElementRange(length),
    body: new ElementRange(length),
  };
  const rootOf = (name: string): ElementRange | null =>
    name === 'main' || name === 'article' || name === 'body' ? roots[name] : null;
  const noscripts: Range[] = [];
  let noscript = new ElementRange(length);
  let title: string | null = null;
  let description: string | null = null;
  let canonical: string | null = null;
  let titleState: 'before' | 'inside' | 'done' = 'before';
  const endless = findEndless(html);
  const facts: PageFacts = { endless: (start) => endless.has(start), quirks: lacksDoctype(html) };
  const parts = new HiddenParts(false, facts);

  scanHtml(html, {
    text(start, end) {
      if (titleState === 'inside') {
        title = oneLine(html.slice(start, end));
      }
    },
    open(name, attrs, selfClosing, start, end) {
      const inHidden = parts.hidden;
      parts.open(name, attrs, selfClosing, start);
      // An implied end tag may just have ended the hidden part.
      const { hidden } = parts;
      if (inHidden && hidden) {
        return;
      }
      if (name === 'title') {
        titleState = titleState === 'before' && !hidden ? 'inside' : titleState;
      } else if (name === 'meta') {
        if (attrs.name?.trim().toLowerCase() === 'description') {
          description ??= oneLine(attrs.content ?? '');
        }
      } else if (name === 'link') {
        canonical ??= canonicalHref(attrs);
      } else if (name === 'noscript') {
        noscript.open(end, hidden);
      } else {
        rootOf(name)?.open(end, hidden);
      }
    },
    close(name, start) {
      parts.close(name);
      if (parts.hidden) {
        return;
      }
      if (name === 'title') {
        titleState = titleState === 'inside' ? 'done' : titleState;
      } else if (name === 'noscript') {
        if (noscript.close(start)) {
          noscripts.push(noscript.range!);
          noscript = new ElementRange(length);
        }
      } else {
        rootOf(name)?.close(start);
      }
    },
  });
  if (noscript.range) {
    noscripts.push(noscript.range);
  }

  return {
    title,
    description,
    canonical,
    main: roots.main.range,
    article: roots.article.range,
    body: roots.body.range,
    noscripts,
    facts,
  };
}

function oneLine(source: string): string | null {
  return collapseLine(decodeReferences(source, 'text')).trim() || null;
}

function canonicalHref(attrs: Record<string, string>): string | null {
  if (!attrs.rel?.toLowerCase().split(/\s+/).includes('canonical')) {
    return null;
  }

  return httpUrl(decodeReferences(attrs.href ?? '', 'literal'));
}

function renderContent(html: string, outline: PageOutline): string {
  for (const root of [outline.main, outline.article]) {
    if (root && root.end > root.start) {
      return renderMarkdown(html, root, false, outline.facts);
    }
  }

  const { body } = outline;
  if (!body) {
    return '';
  }

  const content = renderMarkdown(html, body, true, outline.facts);
  if (hasMeaningfulText(content)) {
    return content;
  }

  for (const { start, end } of outline.noscripts) {
    if (start >= body.start && start < body.end) {
      const fallback = renderMarkdown(html, { start, end: Math.min(end, body.end) }, false, outline.facts);
      if (hasMeaningfulText(fallback)) {
        return fallback;
      }
    }
  }

  return content;
}

function hasMeaningfulText(markdown: string): boolean {
  return markdown.replace(/\s+/g, ' ').trim().length >= MIN_BODY_TEXT;
}

function stripDuplicateTitle(markdown: string, title: string | null): string {
  if (!markdown || !title) {
    return markdown;
  }

  // Only strip the body's first heading when it is exactly `# <title>`. Matching a
  // prefix would wrongly delete `# Introduction` when the title is merely `Intro`.
  const lineEnd = markdown.indexOf('\n');
  const firstLine = lineEnd === -1 ? markdown : markdown.slice(0, lineEnd);
  if (firstLine.trim().toLowerCase() !== title.toLowerCase()) {
    return markdown;
  }

  return lineEnd === -1 ? '' : markdown.slice(lineEnd + 1).trim();
}
