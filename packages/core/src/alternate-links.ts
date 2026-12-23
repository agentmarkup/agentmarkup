import { collectLinkTags, extractHead } from './score/html-lite.js';

/** Match real head links the same way during injection and validation. */
export function alternateHrefs(html: string, type: string): string[] {
  return collectLinkTags(extractHead(html)).flatMap((link) =>
    link.rel.includes('alternate') && link.type === type && link.href
      ? [link.href.split(/[?#]/, 1)[0]]
      : []
  );
}

export function hasMarkdownAlternateLink(html: string, expectedHref?: string): boolean {
  const hrefs = alternateHrefs(html, 'text/markdown');
  return expectedHref === undefined ? hrefs.length > 0 : hrefs.includes(expectedHref);
}

export function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
