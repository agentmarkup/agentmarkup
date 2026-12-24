import type { ValidationResult } from '../types.js';

export function validateLlmsTxt(content: string): ValidationResult[] {
  const results: ValidationResult[] = [];
  // Strip a leading UTF-8 BOM (U+FEFF): it is invisible but would otherwise
  // fail the H1 check, since the first line would start with the BOM, not "# ".
  const withoutBom =
    content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const lines = withoutBom.split('\n');

  const firstContentLine = lines.find((line) => line.trim() !== '');
  if (!firstContentLine || !firstContentLine.startsWith('# ')) {
    results.push({
      severity: 'error',
      message: 'llms.txt must start with an H1 heading (# Site Name)',
    });
  }

  let markdownLinkCount = 0;
  let bareUrlListLineCount = 0;
  // Everything before the first `## ` heading is the free-form details block,
  // which the llms.txt spec leaves as arbitrary Markdown. The bare-URL rule
  // exists for the link-list sections, so applying it to the details block
  // would flag prose (for example `llmsTxt.whenToUse` guidance) that is not a
  // link list at all.
  let inLinkSection = false;

  for (const line of linesOutsideCode(lines)) {
    if (line.startsWith('## ')) {
      inLinkSection = true;
    }

    // Link labels may contain backslash-escaped brackets (e.g. "[A \[b\] title]"),
    // which is valid CommonMark, so the label group accepts escaped characters.
    const linkPattern = /\[((?:\\.|[^\]\\])*)\]\(([^)]*)\)/g;
    let match;
    while ((match = linkPattern.exec(line)) !== null) {
      markdownLinkCount++;
      const [, title, url] = match;
      if (!title.trim()) {
        results.push({
          severity: 'warning',
          message: `llms.txt has link with empty title: ${match[0]}`,
        });
      }

      if (!url.trim()) {
        results.push({
          severity: 'error',
          message: `llms.txt has link with empty URL: ${match[0]}`,
        });
      }
    }

    // A list item that carries an http(s) URL outside Markdown link syntax is
    // a plain-text link the llms.txt spec (and tools like Google Lighthouse's
    // agentic-browsing audit) will not recognize as a link. Per-line regexes
    // keep URL checks independent across lines.
    const isListItem =
      inLinkSection && /^\s*(?:[-*+]|\d+[.)])\s+/.test(line);
    const lineWithoutMarkdownLinks = line.replace(
      /\[(?:\\.|[^\]\\])*\]\([^)]*\)/g,
      ''
    );
    const hasBareUrl = /https?:\/\/\S/.test(lineWithoutMarkdownLinks);
    if (isListItem && hasBareUrl) {
      bareUrlListLineCount++;
    }
  }

  if (!inLinkSection) {
    results.push({
      severity: 'warning',
      message: 'llms.txt has no sections (## headings)',
    });
  }

  if (bareUrlListLineCount > 0) {
    const lineWord = bareUrlListLineCount === 1 ? 'line' : 'lines';
    if (markdownLinkCount === 0) {
      results.push({
        severity: 'warning',
        message: `llms.txt links use plain-text URLs instead of Markdown links (found ${bareUrlListLineCount} bare-URL list ${lineWord}, 0 Markdown links). The llms.txt spec and tools like Google Lighthouse expect "- [Label](https://example.com)" link syntax.`,
      });
    } else {
      results.push({
        severity: 'warning',
        message: `llms.txt mixes Markdown links with ${bareUrlListLineCount} plain-text URL list ${lineWord}. Convert bare "- Label: https://example.com" lines to "- [Label](https://example.com)" so every link parses as Markdown.`,
      });
    }
  }

  return results;
}

/**
 * Report relative links (`about.html`, `./about.md`, `/about.html`) whose target is
 * absent. Links with a scheme or host are skipped, because the site origin is unknown.
 * `exists` receives a decoded, slash-separated path relative to the site root, with
 * '' for the root itself and a trailing slash kept for directory links.
 */
export function validateLlmsTxtLocalLinks(
  content: string,
  exists: (path: string) => boolean
): ValidationResult[] {
  const missing = new Set<string>();

  for (const line of linesOutsideCode(content.split('\n'))) {
    // A destination is `<...>` or a run without spaces that may hold one balanced
    // level of parentheses, then an optional title. Parsing the title on its own
    // keeps a parenthesis inside it from pairing with the link's closing one.
    // The last alternative covers destinations with an unbalanced `(`.
    for (const match of line.matchAll(
      /\[(?:\\.|[^\]\\])*\]\((\s*(?:<[^<>]*>|(?:[^\s()]|\([^\s()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*|[^)]*)\)/g
    )) {
      // A destination is `<url with spaces>` or runs up to an optional "title".
      const [, bracketed, plain] =
        match[1].trim().match(/^(?:<([^>]*)>|(\S+))/) ?? [];
      const href = bracketed ?? plain;
      if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/|[?#])/i.test(href)) {
        continue;
      }
      if (!exists(localPath(href))) {
        missing.add(href);
      }
    }
  }

  return [...missing].map((href) => ({
    severity: 'warning',
    message: `llms.txt links to ${href} but no matching file exists in the directory`,
  }));
}

/** Resolve like a browser would from /llms.txt: `..` never climbs above the root. */
function localPath(href: string): string {
  try {
    return decodeURIComponent(new URL(href, 'https://site.invalid/').pathname).slice(1);
  } catch {
    return href;
  }
}

function* linesOutsideCode(lines: string[]): Generator<string> {
  let fence = '';
  for (const rawLine of lines) {
    // Expanded manifests can embed code examples that look like link lists.
    // A closing fence must use the same marker and be at least as long.
    const marker = rawLine.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && rawLine.trim() === marker) fence = '';
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    // Keep a nonempty label for links such as [`package`](url).
    yield rawLine.replace(/`[^`]+`/g, 'code');
  }
}
