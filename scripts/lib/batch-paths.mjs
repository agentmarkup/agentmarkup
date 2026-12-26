// File and folder names of a batch run (scripts/batch-audit.mjs). A site's name
// comes from a CSV cell or a fetched URL, so it is never used as a path as it is.
// Plain node:path, no package imports, so the root node tests can load it before
// any workspace package is built.

import { resolve, sep } from 'node:path';

const MAX_SLUG_CHARS = 100;

/**
 * The file or folder name of a site: lowercase letters, digits, dots and dashes
 * only, at most 100 characters, never empty, never starting with a dot. An http(s)
 * URL gives its hostname. An ordinary domain is its own slug, so the names that
 * --resume, --sample-pins and batch-diff match on stay as they were.
 */
export function siteSlug(value) {
  let text = String(value ?? '');
  if (/^https?:\/\//i.test(text)) {
    try {
      text = new URL(text).hostname;
    } catch {
      // not a URL after all: the text itself is slugged
    }
  }
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+/, '')
    .slice(0, MAX_SLUG_CHARS);
  // The cut above can end on a dot or a dash.
  let end = cleaned.length;
  while (end > 0 && (cleaned[end - 1] === '.' || cleaned[end - 1] === '-')) end -= 1;
  return cleaned.slice(0, end) || 'site';
}

/** `resolve(root, ...segments)`, refused unless the result is strictly inside `root`. */
export function pathInside(root, ...segments) {
  const base = resolve(root);
  const target = resolve(base, ...segments);
  if (!target.startsWith(base + sep)) {
    throw new Error(`refusing a path outside ${base}: ${target}`);
  }
  return target;
}

/** The folder of one agency inside the run folder. */
export function agencyDirPath(outDir, agencyDomain) {
  return pathInside(outDir, siteSlug(agencyDomain));
}

/** A client's file (`.json`, `.client-summary.txt`) inside its agency's folder. */
export function clientFilePath(agencyDir, clientDomain, suffix) {
  return pathInside(agencyDir, 'clients', `${siteSlug(clientDomain)}${suffix}`);
}
