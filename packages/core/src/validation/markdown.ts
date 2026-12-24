import { markdownHrefForPagePath, normalizePagePath } from '../html.js';
import { alternateHrefs } from '../alternate-links.js';
import { stripGeneratedPreamble } from '../generators/markdown-preamble.js';
import { unwrapFences, unwrapInlineLinks } from '../linear-text.js';
import type {
  ResolvedLlmsTxtSection,
  ValidationResult,
} from '../types.js';

export function validateMarkdownContent(
  markdown: string,
  pagePath?: string
): ValidationResult[] {
  const text = markdownBodyText(stripGeneratedPreamble(markdown));

  if (text.length < 80) {
    return [
      {
        severity: 'warning',
        message:
          'Markdown mirror has very little useful body content beyond title and metadata',
        path: pagePath,
      },
    ];
  }

  return [];
}

/** The words of a mirror body, without the markup around them. */
export function markdownBodyText(body: string): string {
  const withoutCodeMarks = unwrapFences(body).replace(/`([^`\n]+)`/g, '$1');
  return unwrapInlineLinks(withoutCodeMarks)
    .replace(/[#>*_~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function validateMarkdownAlternateLink(
  html: string,
  pagePath: string,
  basePath = ''
): ValidationResult[] {
  const expectedHref = markdownHrefForPagePath(pagePath, basePath);
  const hrefs = alternateHrefs(html, 'text/markdown');

  if (!hrefs.length) {
    return [
      {
        severity: 'warning',
        message: 'Page is missing a markdown alternate link in the head',
        path: pagePath,
      },
    ];
  }

  if (!hrefs.includes(expectedHref)) {
    return [
      {
        severity: 'warning',
        message: `Page markdown alternate link points to ${hrefs[0]} instead of ${expectedHref}`,
        path: pagePath,
      },
    ];
  }

  return [];
}

export function validateLlmsTxtMarkdownCoverage(
  sections: ResolvedLlmsTxtSection[],
  availableMarkdownUrls: Set<string>
): ValidationResult[] {
  const results: ValidationResult[] = [];
  const seen = new Set<string>();

  for (const section of sections) {
    for (const entry of section.entries) {
      const requiredMarkdownUrl = getRequiredMarkdownUrl(entry);

      // An entry URL writes a literal % in a filename as %25; the mirror key keeps %.
      if (
        !requiredMarkdownUrl ||
        availableMarkdownUrls.has(requiredMarkdownUrl) ||
        availableMarkdownUrls.has(requiredMarkdownUrl.replaceAll('%25', '%'))
      ) {
        continue;
      }

      const key = `${entry.canonicalUrl}|${requiredMarkdownUrl}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);

      results.push({
        severity: 'warning',
        message: `llms.txt entry points to markdown mirror ${requiredMarkdownUrl} but no markdown file was emitted`,
        path: pathFromUrl(entry.canonicalUrl),
      });
    }
  }

  return results;
}

function getRequiredMarkdownUrl(entry: ResolvedLlmsTxtSection['entries'][number]): string | null {
  try {
    const emittedUrl = new URL(entry.url);

    if (entry.sameSite && emittedUrl.pathname.toLowerCase().endsWith('.md')) {
      emittedUrl.search = '';
      emittedUrl.hash = '';
      return emittedUrl.toString();
    }
  } catch {
    return null;
  }

  return null;
}

function pathFromUrl(url: string): string | undefined {
  try {
    return normalizePagePath(new URL(url).pathname);
  } catch {
    return undefined;
  }
}
