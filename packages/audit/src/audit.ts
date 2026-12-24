import { BROWSER_CONTROL, CRAWLER_AGENTS } from './agents.js';
import {
  analyzeCrawlerAccess,
  type AgentProbe,
} from './analyzers/crawler-access.js';
import {
  analyzeJsDependence,
  analyzeMachineReadable,
  analyzeMarkdown,
  analyzeMetadata,
  analyzeNotFoundHandling,
  analyzeRobots,
  analyzeSitemap,
  isXmlSitemap,
} from './analyzers/site-checks.js';
import { evaluateSiteChecks, scoreChecks, type ScoreReport } from '@agentmarkup/core/score';
import { collectSiteEvidence, HOST_REFUSAL_REASONS, type CollectOptions } from './collect.js';
import { countByLevel, worstLevel, type AuditFinding } from './findings.js';
import { declaresSitemap, trimTrailingSlashes } from './linear-scan.js';
import { raceAbort, safeFetch, type FetchOptions, type FetchResult, type HostResolver } from './net.js';

/** Default of `AuditOptions.deadlineMs`. */
export const DEFAULT_AUDIT_DEADLINE_MS = 60_000;

/** `setTimeout` fires at once for a longer delay. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface AuditOptions {
  /** Limit for one request, redirects included. */
  timeoutMs?: number;
  /**
   * Time budget for all page and resource requests of one `audit()` call
   * (default 60000). Requests still open or not yet made when it ends report
   * `deadline-exceeded`. It cannot be switched off. The `score` pass keeps its
   * own deadline (`collect.deadlineMs`) on top.
   */
  deadlineMs?: number;
  /** Injected for tests; defaults to the guarded `safeFetch`. */
  fetchImpl?: typeof safeFetch;
  /** Resolves host names for the address check of `safeFetch` and of the score collector. */
  resolveHost?: HostResolver;
  /**
   * Also run the checker-shaped collector and attach `score`, the
   * deterministic 0-100 agent-readiness report computed by
   * `@agentmarkup/core/score`. The crawler-UA probes above stay informational
   * and never enter the score evidence.
   */
  score?: boolean;
  /** Collector options for `score` (a raw fetch for tests, politeness knobs). */
  collect?: CollectOptions;
}

export interface AuditReport {
  url: string;
  finalUrl: string;
  fetchedAt: string;
  findings: AuditFinding[];
  summary: {
    pass: number;
    warn: number;
    error: number;
    checks: number;
    passed: number;
    worst: 'pass' | 'warn' | 'error';
  };
  /** Present only when the run deadline cut requests: findings that depend on them are not conclusive. */
  deadlineExceeded?: true;
  /** Present with the `score` option: the published-formula score report. */
  score?: ScoreReport;
}

/**
 * Common non-standard sitemap paths, probed only as a fallback when
 * `/sitemap.xml` is absent and robots.txt declares no sitemap. Kept to
 * text-XML names (no `.gz`, which we cannot decompress to inspect).
 */
const SITEMAP_FALLBACK_PATHS = [
  '/sitemap_index.xml',
  '/sitemap-index.xml',
  '/wp-sitemap.xml',
  '/sitemap/sitemap.xml',
];

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return trimTrailingSlashes(url);
  }
}

/**
 * The conventional markdown-mirror URL for a page (agentmarkup writes
 * `/index.md` for the homepage and `<path>.md` for sub-pages). Returns null
 * when the URL already points at a file, so we do not probe nonsense paths.
 */
function markdownMirrorUrl(pageUrl: string): string | null {
  try {
    const url = new URL(pageUrl);
    const path = trimTrailingSlashes(url.pathname);
    if (path === '') return `${url.origin}/index.md`;
    if (/\.[a-z0-9]+$/i.test(path)) return null;
    return `${url.origin}${path}.md`;
  } catch {
    return null;
  }
}

function notFetched(url: string): FetchResult {
  return {
    requestedUrl: url,
    finalUrl: url,
    status: null,
    ok: false,
    headers: {},
    body: null,
    bodyBytes: 0,
    redirects: 0,
    blocked: false,
  };
}

/** A path no real route should claim, used to observe not-found handling. */
const SOFT_404_PROBE_PATH =
  '/agentmarkup-probe-404-does-not-exist-9f3a2c';

/**
 * Audit a live URL. Fetches the page as a browser control and as each AI
 * crawler user-agent, plus robots.txt and llms.txt, then runs the analyzers.
 * `fetchedAt` is injected by the caller so the core stays deterministic/testable.
 */
export async function audit(
  targetUrl: string,
  options: AuditOptions & { fetchedAt: string }
): Promise<AuditReport> {
  const deadlineMs = options.deadlineMs ?? DEFAULT_AUDIT_DEADLINE_MS;
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    throw new RangeError('deadlineMs must be a positive number of milliseconds');
  }
  const run = new AbortController();
  const timer = setTimeout(() => run.abort(), Math.min(deadlineMs, MAX_TIMER_MS));
  try {
    return await runAudit(targetUrl, options, run.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function runAudit(
  targetUrl: string,
  options: AuditOptions & { fetchedAt: string },
  deadline: AbortSignal
): Promise<AuditReport> {
  const doFetch = options.fetchImpl ?? safeFetch;
  const { timeoutMs, resolveHost } = options;
  let deadlineExceeded = false;

  // Every request goes through here. The race also ends an injected fetch that ignores the signal.
  const fetchOne = async (url: string, request: FetchOptions): Promise<FetchResult> => {
    if (!deadline.aborted) {
      try {
        const pending = doFetch(url, { ...request, timeoutMs, resolveHost, signal: deadline });
        return await raceAbort(pending, deadline);
      } catch (error) {
        if (!deadline.aborted) throw error;
      }
    }
    deadlineExceeded = true;
    return { ...notFetched(url), error: 'deadline-exceeded' };
  };

  const origin = originOf(targetUrl);

  const control: FetchResult = await fetchOne(targetUrl, {
    userAgent: BROWSER_CONTROL.ua,
    readBody: true,
  });

  const probes: AgentProbe[] = [];
  for (const agent of CRAWLER_AGENTS) {
    // Read the full body (same cap as the control) so the crawler-vs-browser
    // content differential is a fair comparison rather than a truncation artifact.
    const result = await fetchOne(targetUrl, {
      userAgent: agent.ua,
      readBody: true,
    });
    probes.push({ agent, result });
  }

  const robots = await fetchOne(`${origin}/robots.txt`, {
    userAgent: BROWSER_CONTROL.ua,
    readBody: true,
    maxBytes: 256 * 1024,
  });
  const llms = await fetchOne(`${origin}/llms.txt`, {
    userAgent: BROWSER_CONTROL.ua,
    readBody: true,
    maxBytes: 1024 * 1024,
  });

  const fetchSitemap = (path: string): Promise<FetchResult> =>
    fetchOne(`${origin}${path}`, {
      userAgent: BROWSER_CONTROL.ua,
      readBody: true,
      maxBytes: 1024 * 1024,
    });

  let sitemap = await fetchSitemap('/sitemap.xml');
  // Only probe common non-standard names when the default path is not a real
  // sitemap and robots.txt does not declare one — keeps the extra fetches rare.
  if (!isXmlSitemap(sitemap) && !declaresSitemap(robots.body ?? '')) {
    for (const path of SITEMAP_FALLBACK_PATHS) {
      const candidate = await fetchSitemap(path);
      if (isXmlSitemap(candidate)) {
        sitemap = candidate;
        break;
      }
    }
  }

  // One extra request, to a path no real site would route. The suffix is fixed
  // rather than random so a run is reproducible and cacheable; it is long and
  // specific enough that a collision with a real route is not a real risk.
  const notFoundProbe = await fetchOne(`${origin}${SOFT_404_PROBE_PATH}`, {
    userAgent: BROWSER_CONTROL.ua,
    readBody: true,
    maxBytes: 1024 * 1024,
  });

  const mirrorUrl = markdownMirrorUrl(control.finalUrl || targetUrl);
  const mirror = mirrorUrl
    ? await fetchOne(mirrorUrl, {
        userAgent: BROWSER_CONTROL.ua,
        readBody: true,
        maxBytes: 1024 * 1024,
      })
    : notFetched(`${origin}/index.md`);

  const findings: AuditFinding[] = [
    ...analyzeCrawlerAccess(control, probes),
    ...analyzeJsDependence(control),
    ...analyzeRobots(robots),
    ...analyzeMachineReadable(control, llms),
    ...analyzeMarkdown(control, mirror),
    ...analyzeSitemap(sitemap, robots),
    ...analyzeMetadata(control),
    ...analyzeNotFoundHandling(control, notFoundProbe),
  ];

  const counts = countByLevel(findings);
  const passed = counts.pass;
  const checks = findings.length;

  const report: AuditReport = {
    url: targetUrl,
    finalUrl: control.finalUrl,
    fetchedAt: options.fetchedAt,
    findings,
    summary: {
      ...counts,
      checks,
      passed,
      worst: worstLevel(findings),
    },
  };

  if (deadlineExceeded) report.deadlineExceeded = true;

  if (options.score) {
    const evidence = await collectSiteEvidence(targetUrl, {
      perFetchMs: timeoutMs,
      fetchedAt: options.fetchedAt,
      resolveHost,
      ...options.collect,
    });
    const evaluation = evaluateSiteChecks(evidence);
    const refusal = HOST_REFUSAL_REASONS.get(evidence.homepage.error);
    if (refusal) {
      evaluation.blockedReason = refusal;
      evaluation.checks = evaluation.checks.map((check) => ({ ...check, evidence: refusal }));
    }
    report.score = scoreChecks(evaluation);
  }

  return report;
}
