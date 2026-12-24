import type {
  AiCrawlersConfig,
  ContentSignalHeadersConfig,
  CrawlerDirective,
} from '../types.js';
import { fieldValue, trimEndChars } from '../linear-text.js';
import { generateContentSignalHeaderValue } from './headers.js';
import { hasControlCharacters } from './sanitize.js';

const MARKER_START = '# BEGIN agentmarkup AI crawlers';
const MARKER_END = '# END agentmarkup AI crawlers';
const CONTENT_SIGNAL_MARKER_START = '# BEGIN agentmarkup Content-Signal';
const CONTENT_SIGNAL_MARKER_END = '# END agentmarkup Content-Signal';

/**
 * Builds the canonical robots.txt Content-Signal group. The Content Signals
 * Policy (and tools like Lighthouse) expect this directive in robots.txt, not
 * only in an HTTP header, so this mirrors the `_headers` value into robots.txt.
 */
export function generateContentSignalRobotsBlock(
  config: ContentSignalHeadersConfig = {}
): string {
  return [
    CONTENT_SIGNAL_MARKER_START,
    'User-agent: *',
    `Content-Signal: ${generateContentSignalHeaderValue(config)}`,
    CONTENT_SIGNAL_MARKER_END,
  ].join('\n');
}

export function generateCrawlerRules(crawlers: AiCrawlersConfig): string {
  const lines: string[] = [MARKER_START];

  for (const [bot, directive] of Object.entries(crawlers)) {
    if (directive === undefined) continue;
    if (hasControlCharacters(bot)) {
      throw new Error(
        `[agentmarkup/core] Invalid AI crawler name "${bot}". Crawler names must not contain control characters or newlines.`
      );
    }
    lines.push(`User-agent: ${bot}`);
    lines.push(directive === 'allow' ? 'Allow: /' : 'Disallow: /');
    lines.push('');
  }

  lines.push(MARKER_END);
  return lines.join('\n');
}

export function patchRobotsTxt(
  existing: string | null,
  crawlers: AiCrawlersConfig,
  contentSignal?: ContentSignalHeadersConfig
): string {
  const withCrawlers = patchCrawlerRules(existing, crawlers);

  if (!contentSignal || contentSignal.enabled === false) {
    return withCrawlers;
  }

  return patchContentSignalBlock(withCrawlers, contentSignal);
}

function patchCrawlerRules(
  existing: string | null,
  crawlers: AiCrawlersConfig
): string {
  existing ||= 'User-agent: *\nAllow: /\n';
  const missing = unmatchedCrawlerRules(existing, crawlers, false);
  const rules = missing.length ? generateCrawlerRules(Object.fromEntries(missing)) : '';

  const startIdx = existing.indexOf(MARKER_START);
  const endIdx = existing.indexOf(MARKER_END);

  if (startIdx !== -1 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx).trimEnd();
    const after = existing.slice(endIdx + MARKER_END.length).trimStart();
    const parts = [before, rules, after].filter(Boolean);
    return parts.join('\n\n').trimEnd() + '\n';
  }

  if (!rules) {
    return existing;
  }

  const trimmed = existing.trimEnd();
  return `${trimmed}\n\n${rules}\n`;
}

/**
 * Inserts (or replaces) the marked Content-Signal group at the top of
 * robots.txt without touching any other user-authored directives.
 */
function patchContentSignalBlock(
  content: string,
  config: ContentSignalHeadersConfig
): string {
  const block = generateContentSignalRobotsBlock(config);
  const startIdx = content.indexOf(CONTENT_SIGNAL_MARKER_START);
  const endIdx = content.indexOf(CONTENT_SIGNAL_MARKER_END);

  if (startIdx !== -1 && endIdx !== -1) {
    const before = content.slice(0, startIdx).trimEnd();
    const after = content
      .slice(endIdx + CONTENT_SIGNAL_MARKER_END.length)
      .trimStart();
    const parts = [before, block, after].filter(Boolean);
    return trimEndChars(parts.join('\n\n'), '\n') + '\n';
  }

  return trimEndChars(`${block}\n\n${content.trimStart()}`, '\n') + '\n';
}

/**
 * A named group overrides the wildcard even if it has no root rule. Generation
 * ignores the block it will replace, whereas checks of served files include it.
 */
function rootDirectives(
  robotsTxt: string,
  includeManaged: boolean
): Map<string, CrawlerDirective | undefined> {
  const directives = new Map<string, CrawlerDirective | undefined>();
  let insideManagedBlock = false;
  let agents: string[] = [];
  let hasRules = false;
  let root: CrawlerDirective | undefined;

  function finishGroup(): void {
    for (const agent of agents) {
      // Prefer Allow on an equal-length match across or within groups.
      if (root === 'allow' || directives.get(agent) === undefined) {
        directives.set(agent, root);
      }
    }
    agents = [];
    hasRules = false;
    root = undefined;
  }

  for (const line of robotsTxt.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === MARKER_START || trimmed === MARKER_END) {
      finishGroup();
      insideManagedBlock = trimmed === MARKER_START;
      continue;
    }
    if (insideManagedBlock && !includeManaged) continue;
    if (!trimmed) {
      finishGroup();
      continue;
    }

    const record = trimmed.split('#', 1)[0].trim();
    const agent = fieldValue(record, /^user-agent\s*:/i);
    if (agent) {
      if (hasRules) finishGroup();
      agents.push(agent.toLowerCase());
      continue;
    }

    const rule = fieldValue(record, /^(?:allow|disallow)\s*:/i);
    if (rule !== null) {
      hasRules = true;
      if (rule === '/' && root !== 'allow') {
        root = /^allow/i.test(record) ? 'allow' : 'disallow';
      }
    }
  }

  finishGroup();
  return directives;
}

export function unmatchedCrawlerRules(
  robotsTxt: string,
  crawlers: AiCrawlersConfig,
  includeManaged: boolean
) {
  const directives = rootDirectives(robotsTxt, includeManaged);
  return Object.entries(crawlers).filter(
    ([bot, directive]) =>
      directive !== undefined && directives.get(bot.toLowerCase()) !== directive
  );
}

export function findBlockedCrawlers(
  robotsTxt: string,
  crawlers: AiCrawlersConfig,
  options: { includeManaged?: boolean } = {}
): string[] {
  const directives = rootDirectives(robotsTxt, options.includeManaged ?? false);
  return Object.keys(crawlers).filter((bot) => {
    const key = bot.toLowerCase();
    const group = directives.has(key) ? key : '*';
    return crawlers[bot] === 'allow' && directives.get(group) === 'disallow';
  });
}
