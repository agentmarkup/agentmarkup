import { markdownHrefForPagePath } from '../html.js';
import { escapeAttribute } from '../alternate-links.js';

export interface PageMarkdownOptions {
  html: string;
  pagePath?: string;
  siteUrl?: string;
}

type TableContent = Array<string | TableNode>;

interface TableCell {
  content: TableContent;
  span: number;
}

interface TableRow {
  section: 'thead' | 'tbody' | 'tfoot';
  cells: TableCell[];
}

interface TableNode {
  caption: TableContent;
  stray: TableContent;
  rows: TableRow[];
}

interface HeadMetadata {
  title: string | null;
  description: string | null;
  canonical: string | null;
}

const PRE_BLOCK_RE = /<pre\b[^>]*>([\s\S]*?)<\/pre>/gi;
const TABLE_TAG_START = 'table|thead|tbody|tfoot|tr|th|td|caption)(?=[\\s/>])';
// A `>` inside a quoted attribute value does not end the tag. The alternatives
// start with different characters, so the repetition cannot backtrack badly.
const QUOTED_ATTRIBUTES = `(?:=\\s*"[^"]*"|=\\s*'[^']*'|=(?!\\s*["'])|[^>"'=])*`;
// Comments are matched so that tags inside them are ignored. A tag with a stray
// quote falls through to the last alternative and ends at the first `>`.
const TABLE_TOKEN_SOURCE = [
  '<!--(?:[\\s\\S]*?-->|[\\s\\S]*$)',
  `<(?<slash>\\/?)(?<name>${TABLE_TAG_START}(?<attributes>${QUOTED_ATTRIBUTES})>`,
  `<(?<looseSlash>\\/?)(?<looseName>${TABLE_TAG_START}(?<looseAttributes>[^>]*)>`,
].join('|');
// Bounds recursion depth and row padding on pathological input.
const MAX_TABLE_DEPTH = 32;
const MAX_TABLE_COLUMNS = 100;
const TAGS_TO_REMOVE_RE =
  /<(script|style|template|svg|canvas|iframe|form|button)\b[^>]*>[\s\S]*?<\/\1>/gi;
const LAYOUT_TAGS_RE = /<(nav|header|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi;
const NOSCRIPT_RE = /<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi;
const UI_CHROME_RE = [
  /<button\b[^>]*class=(['"])[^'"]*copy-btn[^'"]*\1[^>]*>[\s\S]*?<\/button>/gi,
  // Remove the gutter as a unit. Numeric spans outside it may be real code or data.
  /<span\b[^>]*class=(['"])[^'"]*line-numbers[^'"]*\1[^>]*>(?:\s*<span\b[^>]*>[^<]*<\/span>)*[^<]*<\/span>/gi,
  /<[^>]+\baria-hidden=(['"])true\1[^>]*>[\s\S]*?<\/[^>]+>/gi,
];
const ENTITY_MAP: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
  middot: '·',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

export function generatePageMarkdown(options: PageMarkdownOptions): string {
  const metadata = extractHeadMetadata(options.html);
  const contentHtml = extractContentHtml(options.html);
  const markdownBody = htmlFragmentToMarkdown(contentHtml);
  const lines: string[] = [];
  const sourceUrl = resolveMarkdownCanonicalUrl(options, metadata);

  if (metadata.title) {
    lines.push(`# ${metadata.title}`);
  }

  if (metadata.description) {
    lines.push('');
    lines.push(`> ${metadata.description}`);
  }

  if (sourceUrl) {
    lines.push('');
    lines.push(`Source: ${sourceUrl}`);
  }

  const normalizedBody = stripDuplicateTitle(markdownBody, metadata.title);
  if (normalizedBody) {
    lines.push('');
    lines.push(normalizedBody);
  }

  const output = lines.join('\n').trim();
  return output ? `${output}\n` : '';
}

export function generateMarkdownAlternateLink(pagePath: string, basePath = ''): string {
  const href = markdownHrefForPagePath(pagePath, basePath);
  return `<link rel="alternate" type="text/markdown" href="${escapeAttribute(
    href
  )}" title="Markdown version of this page" />`;
}

export function resolveMarkdownCanonicalUrl(
  options: PageMarkdownOptions,
  metadata = extractHeadMetadata(options.html)
): string | null {
  if (metadata.canonical) {
    return metadata.canonical;
  }

  if (!options.pagePath || !options.siteUrl) {
    return null;
  }

  const base = options.siteUrl.replace(/\/$/, '');
  return options.pagePath === '/' ? `${base}/` : `${base}${options.pagePath}`;
}

function extractHeadMetadata(html: string): HeadMetadata {
  return {
    title: extractHeadValue(html, /<title\b[^>]*>([\s\S]*?)<\/title>/i),
    description: extractHeadValue(
      html,
      /<meta\b[^>]*name=(['"])description\1[^>]*content=(['"])([\s\S]*?)\2[^>]*>/i,
      3
    ),
    canonical: extractCanonicalLink(html),
  };
}

function extractCanonicalLink(html: string): string | null {
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = extractAttributeValue(match[0], 'rel');
    if (!rel?.toLowerCase().split(/\s+/).includes('canonical')) {
      continue;
    }

    const href = extractAttributeValue(match[0], 'href');
    if (href) {
      return href;
    }
  }

  return null;
}

function extractAttributeValue(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(['"])([\\s\\S]*?)\\1`, 'i'));
  if (!match) {
    return null;
  }

  const value = decodeHtmlEntities(match[2].trim());
  return value || null;
}

function extractHeadValue(
  html: string,
  pattern: RegExp,
  groupIndex = 1
): string | null {
  const match = html.match(pattern);
  if (!match) {
    return null;
  }

  const value = decodeHtmlEntities(match[groupIndex].trim());
  return value || null;
}

function extractContentHtml(html: string): string {
  const main = extractTagInnerHtml(html, 'main');
  if (main) {
    return cleanContentHtml(main);
  }

  const article = extractTagInnerHtml(html, 'article');
  if (article) {
    return cleanContentHtml(article);
  }

  const body = extractTagInnerHtml(html, 'body');
  if (!body) {
    return '';
  }

  const cleanedBody = cleanContentHtml(body, true);
  if (hasMeaningfulText(cleanedBody)) {
    return cleanedBody;
  }

  const noscriptMatches = Array.from(body.matchAll(NOSCRIPT_RE));
  const noscriptFallback = noscriptMatches
    .map((match) => cleanContentHtml(match[1]))
    .find((fragment) => hasMeaningfulText(fragment));

  return noscriptFallback ?? cleanedBody;
}

function cleanContentHtml(html: string, stripSiteLayout = false): string {
  let cleaned = html.replace(TAGS_TO_REMOVE_RE, '');

  if (stripSiteLayout) {
    cleaned = cleaned.replace(LAYOUT_TAGS_RE, '');
  }

  cleaned = cleaned.trim();

  for (const pattern of UI_CHROME_RE) {
    cleaned = cleaned.replace(pattern, '');
  }

  return cleaned.trim();
}

function hasMeaningfulText(html: string): boolean {
  const text = stripTags(html).replace(/\s+/g, ' ').trim();
  return text.length >= 40;
}

function extractTagInnerHtml(html: string, tagName: string): string | null {
  const match = html.match(
    new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i')
  );

  return match ? match[1] : null;
}

function htmlFragmentToMarkdown(html: string): string {
  if (!html) {
    return '';
  }

  // Protect literal examples of the placeholders used during conversion.
  const source = html.replaceAll('@@AGENTMARKUP_', '@@AGENTMARKUP_LITERAL_');
  const preBlocks: string[] = [];
  let working = source.replace(PRE_BLOCK_RE, (_match, inner) => {
    const code = renderCodeBlock(inner);
    if (!code) return '';
    const token = `@@AGENTMARKUP_PRE_${preBlocks.length}@@`;
    preBlocks.push(code);
    return `\n\n${token}\n\n`;
  });

  const tables: string[] = [];
  working = extractTables(working)
    .map((part) => (typeof part === 'string' ? part : renderTable(part, tables, preBlocks)))
    .join('');

  working = working
    .replace(/<(section|article|main|div|figure|header|nav|aside|footer)\b[^>]*>/gi, '\n\n')
    .replace(/<\/(section|article|main|div|figure|header|nav|aside|footer)>/gi, '\n\n')
    .replace(/<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi, (_match, tag, inner) => {
      const level = Number(tag.slice(1));
      return `\n\n${'#'.repeat(level)} ${renderInline(inner)}\n\n`;
    })
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_match, inner) => {
      const content = renderInline(inner)
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => `> ${line}`)
        .join('\n');
      return content ? `\n\n${content}\n\n` : '\n\n';
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_match, inner) => {
      const content = renderInline(inner);
      return content ? `- ${content}\n` : '';
    })
    .replace(/<(ul|ol)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_match, _tag, inner) => {
      return `\n${inner}\n`;
    })
    .replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_match, inner) => {
      const content = renderInline(inner);
      return content ? `\n\n${content}\n\n` : '\n\n';
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n\n---\n\n')
    .replace(/<a\b[^>]*href=(['"])([\s\S]*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_m, _q, href, inner) => {
      const label = renderInline(inner)
        .replace(/^\s*#{1,6}\s+/gm, '')
        .replace(/\*\*/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const normalizedHref = decodeHtmlEntities(href.trim());
      return label && normalizedHref ? `\n\n[${label}](${normalizedHref})\n\n` : label;
    });

  working = stripResidualTagsPreservingMarkdown(working);

  // Restore tables and code after prose whitespace normalization. Replacement callbacks
  // keep dollar sequences such as $& and $$ literal in the source.
  return working
    .replace(
      /^((?:> )*)(?:- )?@@AGENTMARKUP_TABLE_(\d+)@@$/gm,
      (token, quote: string, index) =>
        tables[Number(index)]?.replace(/^/gm, quote) ?? token
    )
    .replace(
      /@@AGENTMARKUP_TABLE_(\d+)@@/g,
      (token, index) => (tables[Number(index)] ? `\n\n${tables[Number(index)]}\n\n` : token)
    )
    .replace(/@@AGENTMARKUP_PRE_(\d+)@@/g, (token, index) => preBlocks[index] ?? token)
    .replaceAll('@@AGENTMARKUP_LITERAL_', '@@AGENTMARKUP_');
}

// One pass over the table tags. Text outside tables is returned unchanged.
function extractTables(html: string): TableContent {
  const tokens = new RegExp(TABLE_TOKEN_SOURCE, 'gi');
  const root: TableContent = [];
  const stack: Array<{
    node: TableNode;
    section: TableRow['section'];
    row: TableRow | null;
    target: TableContent;
  }> = [];
  let ignoredDepth = 0;
  let last = 0;

  const append = (part: string | TableNode) => {
    (stack[stack.length - 1]?.target ?? root).push(part);
  };

  for (const match of html.matchAll(tokens)) {
    const [raw] = match;
    const groups = match.groups ?? {};
    const name = groups.name ?? groups.looseName;
    const slash = groups.slash ?? groups.looseSlash;
    const attributes = groups.attributes ?? groups.looseAttributes;
    append(html.slice(last, match.index));
    last = match.index + raw.length;

    if (!name) continue;

    const tag = name.toLowerCase();
    const closing = slash === '/';
    const frame = stack[stack.length - 1];

    if (tag === 'table') {
      if (!closing) {
        if (stack.length >= MAX_TABLE_DEPTH) {
          ignoredDepth += 1;
          append(' ');
          continue;
        }
        const node: TableNode = { caption: [], stray: [], rows: [] };
        append(node);
        stack.push({ node, section: 'tbody', row: null, target: node.stray });
      } else if (ignoredDepth > 0) {
        ignoredDepth -= 1;
        append(' ');
      } else if (frame) {
        stack.pop();
      } else {
        append(raw);
      }
      continue;
    }

    if (!frame) {
      append(raw);
    } else if (ignoredDepth > 0) {
      append(' ');
    } else if (tag === 'caption') {
      frame.target = closing ? frame.node.stray : frame.node.caption;
    } else if (tag === 'td' || tag === 'th') {
      if (closing) {
        frame.target = frame.node.stray;
        continue;
      }
      if (!frame.row) {
        frame.row = { section: frame.section, cells: [] };
        frame.node.rows.push(frame.row);
      }
      const span = Number(/\bcolspan\s*=\s*['"]?\s*(\d+)/i.exec(attributes)?.[1] ?? 1);
      const cell: TableCell = {
        content: [],
        span: Math.min(Math.max(span, 1), MAX_TABLE_COLUMNS),
      };
      frame.row.cells.push(cell);
      frame.target = cell.content;
    } else {
      // A row or section boundary also ends any unclosed cell or row.
      frame.row = null;
      frame.target = frame.node.stray;
      if (tag === 'tr') {
        if (!closing) {
          frame.row = { section: frame.section, cells: [] };
          frame.node.rows.push(frame.row);
        }
      } else {
        frame.section = closing ? 'tbody' : (tag as TableRow['section']);
      }
    }
  }

  append(html.slice(last));
  return root;
}

function flattenTableContent(content: TableContent): string {
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      const cells = part.rows.flatMap((row) => row.cells.map((cell) => cell.content));
      return ` ${[part.stray, part.caption, ...cells].map(flattenTableContent).join(' ')} `;
    })
    .join('');
}

function renderTableCell(content: TableContent, preBlocks: string[]): string {
  // A fenced block cannot live in a table row, so it becomes inline code.
  const html = flattenTableContent(content).replace(
    /@@AGENTMARKUP_PRE_(\d+)@@/g,
    (token, index) => {
      const code = preBlocks[Number(index)]?.split('\n').slice(1, -1).join(' ');
      if (!code) return token;
      const escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return ` <code>${escaped}</code> `;
    }
  );

  return renderInline(html).replace(/\s+/g, ' ').trim();
}

function renderTable(table: TableNode, tables: string[], preBlocks: string[]): string {
  const stray = flattenTableContent(table.stray);
  const before = stripTags(stray).trim() ? `\n\n${stray}\n\n` : '';
  const captionText = renderTableCell(table.caption, preBlocks);
  const rows = table.rows.filter((row) => row.cells.length > 0);
  const store = (block: string) => {
    tables.push(block);
    return `\n\n@@AGENTMARKUP_TABLE_${tables.length - 1}@@\n\n`;
  };
  const caption = captionText ? store(captionText) : '';

  // A single cell is page layout: keep its content as ordinary blocks.
  if (rows.length === 1 && rows[0].cells.length === 1) {
    const content = rows[0].cells[0].content
      .map((part) => (typeof part === 'string' ? part : renderTable(part, tables, preBlocks)))
      .join('');
    return `${before}${caption}\n\n${content}\n\n`;
  }

  const rank = { thead: 0, tbody: 1, tfoot: 2 };
  const rendered = rows
    .sort((a, b) => rank[a.section] - rank[b.section])
    .map((row) => {
      const cells: string[] = [];
      for (const cell of row.cells) {
        cells.push(renderTableCell(cell.content, preBlocks).replace(/\|/g, '\\|'));
        for (let i = 1; i < cell.span; i += 1) cells.push('');
      }
      return cells;
    });

  if (!rendered.some((cells) => cells.some(Boolean))) {
    return `${before}${caption}`;
  }

  const width = Math.min(
    rendered.reduce((max, cells) => Math.max(max, cells.length), 0),
    MAX_TABLE_COLUMNS
  );
  const lines = rendered.map((cells) => {
    while (cells.length < width) cells.push('');
    // Cells past the column cap are merged into the last column, not dropped.
    if (cells.length > width) {
      cells.push(cells.splice(width - 1).filter(Boolean).join(' '));
    }
    return `| ${cells.join(' | ')} |`;
  });
  lines.splice(1, 0, `|${' --- |'.repeat(width)}`);

  return `${before}${caption}${store(lines.join('\n'))}`;
}

function renderInline(html: string): string {
  const inlineCodeTokens: string[] = [];
  let working = html.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner) => {
    const token = `@@AGENTMARKUP_CODE_${inlineCodeTokens.length}@@`;
    const code = decodeHtmlEntities(stripTags(inner)).trim();
    inlineCodeTokens.push(code ? `\`${code}\`` : '');
    return token;
  });

  working = working
    .replace(/<a\b[^>]*href=(['"])([\s\S]*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_m, _q, href, inner) => {
      const label = stripTags(inner).replace(/\s+/g, ' ').trim();
      const normalizedHref = decodeHtmlEntities(href.trim());
      return label && normalizedHref ? `[${label}](${normalizedHref})` : label;
    })
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _tag, inner) => {
      const label = stripTags(inner).replace(/\s+/g, ' ').trim();
      return label ? `**${label}**` : '';
    })
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _tag, inner) => {
      const label = stripTags(inner).replace(/\s+/g, ' ').trim();
      return label ? `*${label}*` : '';
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(span|small|sup|sub)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');

  working = decodeHtmlEntities(working);

  return normalizeInlineText(working).replace(
    /@@AGENTMARKUP_CODE_(\d+)@@/g,
    (token, index) => inlineCodeTokens[index] ?? token
  );
}

function stripResidualTagsPreservingMarkdown(markdownishHtml: string): string {
  const preservedBlocks: string[] = [];
  let working = markdownishHtml
    .replace(/```[\s\S]*?```/g, (match) => {
      const token = `@@AGENTMARKUP_BLOCK_${preservedBlocks.length}@@`;
      preservedBlocks.push(match);
      return token;
    })
    .replace(/`[^`\n]+`/g, (match) => {
      const token = `@@AGENTMARKUP_BLOCK_${preservedBlocks.length}@@`;
      preservedBlocks.push(match);
      return token;
    });

  working = decodeHtmlEntities(
    working
      .replace(/<\/?(span|small|sup|sub)\b[^>]*>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  );

  return normalizeMarkdown(working).replace(
    /@@AGENTMARKUP_BLOCK_(\d+)@@/g,
    (token, index) => preservedBlocks[index] ?? token
  );
}

function normalizeMarkdown(markdown: string): string {
  return markdown
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\n[ \t]+-/g, '\n-')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function normalizeInlineText(value: string): string {
  return value
    .replace(/\r/g, '')
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([,.;:!?])/g, '$1')
        .trim()
    )
    .join('\n')
    .trim();
}

function stripDuplicateTitle(markdown: string, title: string | null): string {
  if (!markdown || !title) {
    return markdown;
  }

  // Only strip the body's first heading when it is exactly `# <title>`. Matching a
  // prefix would wrongly delete `# Introduction` when the title is merely `Intro`.
  const duplicateHeading = `# ${title}`.trim().toLowerCase();
  const firstLine = (markdown.split('\n', 1)[0] ?? '').trim().toLowerCase();
  if (firstLine !== duplicateHeading) {
    return markdown;
  }

  return markdown
    .split('\n')
    .slice(1)
    .join('\n')
    .trim();
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, '');
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (_match, entity) => {
    const normalized = entity.toLowerCase();

    if (normalized.startsWith('#x')) {
      return decodeNumericEntity(entity, normalized.slice(2), 16);
    }

    if (normalized.startsWith('#')) {
      return decodeNumericEntity(entity, normalized.slice(1), 10);
    }

    return ENTITY_MAP[normalized] ?? `&${entity};`;
  });
}

function decodeNumericEntity(
  originalEntity: string,
  value: string,
  radix: 10 | 16
): string {
  const codePoint = Number.parseInt(value, radix);
  if (
    !Number.isInteger(codePoint) ||
    codePoint < 0 ||
    codePoint > 0x10ffff ||
    (codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return `&${originalEntity};`;
  }

  return String.fromCodePoint(codePoint);
}

function renderCodeBlock(innerHtml: string): string {
  const language = innerHtml.match(/\b(?:language|lang)-([a-z0-9#+-]+)/i)?.[1];
  const code = decodeHtmlEntities(stripTags(innerHtml.replace(/<br\s*\/?>/gi, '\n')))
    .replace(/\r\n?/g, '\n')
    .trimEnd();
  if (!code) return '';

  // Markdown examples can themselves contain fenced blocks.
  let length = 3;
  for (const [run] of code.matchAll(/`{3,}/g)) {
    length = Math.max(length, run.length + 1);
  }
  const fence = '`'.repeat(length);
  return [fence + (language?.toLowerCase() ?? ''), code, fence].join('\n');
}
