// File and folder names of a batch run (scripts/batch-audit.mjs). A site's name
// comes from a CSV cell or a fetched URL, so it is never used as a path as it is.
// Plain node built-ins, no package imports, so the root node tests can load it
// before any workspace package is built.

import { createHash } from 'node:crypto';
import { resolve, sep } from 'node:path';

const MAX_SLUG_CHARS = 100;
const HASH_CHARS = 8;
// How a suffixed name ends. The letter or digit before the dash keeps `example.xn--3e0b707e` an ordinary name.
const SUFFIXED_NAME = /[a-z0-9]-[0-9a-f]{8}$/;

/** The first `max` characters of a cleaned name, without the dots and dashes a cut can end on. */
function cutName(cleaned, max) {
  let end = Math.min(cleaned.length, max);
  while (end > 0 && (cleaned[end - 1] === '.' || cleaned[end - 1] === '-')) end -= 1;
  return cleaned.slice(0, end) || 'site';
}

/**
 * The file or folder name of a site: lowercase letters, digits, dots and dashes
 * only, at most 100 characters, never empty, never starting with a dot. An http(s)
 * URL gives its hostname. An ordinary domain is its own slug, so the names that
 * --resume, --sample-pins and batch-diff match on stay as they were. Ordinary
 * means: letters (capitals are only lowered), digits, dots and dashes, starting
 * with a letter or digit, not ending in a dot or dash, no two dots in a row, at
 * most 100 characters. Every other name was cut or rewritten and ends in `-` and
 * 8 hex characters of the SHA-256 of the name as it came in (the hostname, for a
 * URL), so two sites do not share a folder, a file or a lookup key. A name that
 * already ends that way gets a suffix too: typed as it is, it would be the name
 * of the site that was given it.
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
  const lower = text.toLowerCase();
  const cleaned = lower
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+/, '');
  const name = cutName(cleaned, MAX_SLUG_CHARS);
  if (name === lower && !SUFFIXED_NAME.test(name)) return name;
  const hash = createHash('sha256').update(text).digest('hex').slice(0, HASH_CHARS);
  return `${cutName(cleaned, MAX_SLUG_CHARS - HASH_CHARS - 1)}-${hash}`;
}

/** `resolve(root, ...segments)`, refused unless the result is strictly inside `root`. */
export function pathInside(root, ...segments) {
  const base = resolve(root);
  const target = resolve(base, ...segments);
  // A filesystem root already ends in the separator, and is not inside itself.
  if (target === base || !target.startsWith(base.endsWith(sep) ? base : base + sep)) {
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
