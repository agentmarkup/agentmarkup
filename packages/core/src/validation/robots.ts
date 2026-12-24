import type { AiCrawlersConfig, ValidationResult } from '../types.js';
import { findBlockedCrawlers } from '../generators/robots-txt.js';
import { fieldValue } from '../linear-text.js';

export function validateRobotsTxt(
  robotsTxt: string | null,
  crawlers: AiCrawlersConfig
): ValidationResult[] {
  if (!robotsTxt) return [];

  const blocked = findBlockedCrawlers(robotsTxt, crawlers);

  return blocked.map((bot) => ({
    severity: 'warning' as const,
    message: `Existing robots.txt may block ${bot} (configured as 'allow')`,
  }));
}

/**
 * Syntax findings only, with no expectations about which crawlers are allowed.
 * A rule needs a preceding User-agent line (RFC 9309), and crawlers skip any line
 * that is not a `field: value` record. Unknown fields are valid extensions.
 */
export function validateRobotsTxtSyntax(robotsTxt: string): ValidationResult[] {
  const results: ValidationResult[] = [];
  let hasUserAgent = false;

  robotsTxt.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/).forEach((line, index) => {
    const record = line.split('#', 1)[0].trim();
    if (!record) return;

    const where = `robots.txt line ${index + 1}`;
    const value = fieldValue(record, /^[a-z][a-z0-9_-]*\s*:/i);
    const field = record.slice(0, record.indexOf(':')).trimEnd();
    if (value === null) {
      results.push({
        severity: 'warning',
        message: `${where} is not a "field: value" record, so crawlers ignore it`,
      });
    } else if (/^user-agent$/i.test(field)) {
      hasUserAgent = true;
      if (!value) {
        results.push({ severity: 'error', message: `${where} has an empty User-agent` });
      }
    } else if (/^(?:allow|disallow)$/i.test(field) && !hasUserAgent) {
      results.push({
        severity: 'error',
        message: `${where} has a rule before any User-agent line, so crawlers ignore it`,
      });
    }
  });

  return results;
}
