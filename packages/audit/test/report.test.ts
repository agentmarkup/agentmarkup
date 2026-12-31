import type { ScoreReport, ScoredCheck } from '@agentmarkup/core/score';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { audit, type AuditReport } from '../src/audit.js';
import { run } from '../src/cli.js';
import type { safeFetch } from '../src/net.js';
import { renderJson, renderScoreLines, renderText, sanitizeForTerminal } from '../src/report.js';

const ESC = '\x1b';
const BEL = '\x07';
/** Clear screen, clipboard write, hyperlink, reset, C1 CSI, DEL, a forged colour, line breaks, bidi. */
const PAYLOAD = `A${ESC}[2J${ESC}[H${ESC}]52;c;ZXZpbA==${BEL}${ESC}]8;;https://evil.example/${ESC}\\B${ESC}c\u009b2K\x7f${ESC}[32m\r\nC\u202e\u2028D`;
/** The six colour codes the report itself prints. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const OWN_CODES = /\x1b\[(?:0|1|2|31|32|33)m/g;
/** LF is absent here: the report breaks its own lines, and forged ones show in the line count. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const FORBIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/;
/** Enum fields that pick a branch of the renderer; tainting them would test another branch. */
const DISCRIMINATORS = new Set(['level', 'status', 'analysisStatus', 'blockedKind']);

/** Deep copy with the payload appended to every string (and, on request, to every number). */
function taint<T>(value: T, numbers = false): T {
  if (typeof value === 'string') return (value + PAYLOAD) as T;
  if (typeof value === 'number' && numbers) return `${value}${PAYLOAD}` as T;
  if (Array.isArray(value)) return value.map((item) => taint(item, numbers)) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      DISCRIMINATORS.has(key) ? item : taint(item, numbers),
    ])
  ) as T;
}

const withoutOwnCodes = (text: string) => text.replace(OWN_CODES, '');
const ownCodeCount = (text: string) => (text.match(OWN_CODES) ?? []).length;
const lineCount = (text: string) => text.split('\n').length;

function expectNeutralised(tainted: string, clean: string) {
  expect(withoutOwnCodes(tainted)).not.toMatch(FORBIDDEN);
  expect(ownCodeCount(tainted)).toBe(ownCodeCount(clean));
  expect(lineCount(tainted)).toBe(lineCount(clean));
  expect(tainted).toContain('\\x1b[2J');
}

const fix = (id: string, status: 'fail' | 'warn', estGain: number | null) =>
  ({ id, status, estGain, evidence: `evidence of ${id}` }) as unknown as ScoredCheck;

const complete: ScoreReport = {
  catalogVersion: '1.1.0',
  formulaVersion: '1.0.0',
  analysisStatus: 'complete',
  blockedKind: null,
  blockedReason: null,
  score: 83,
  grade: 'B',
  label: 'Readable, with fixable gaps',
  raw: 83.12,
  required: { earned: 70, available: 80, passing: 14, total: 16 },
  recommended: { earned: 12, available: 20, passing: 6, total: 10 },
  bonus: { points: 1, signals: 4, cap: 5 },
  checks: [],
  topFixes: [fix('ax.accessible-names', 'fail', 5.9), fix('sitemap.valid', 'warn', null)],
  unverifiedChecks: [],
  unverifiedResources: [],
  naChecks: [],
  notMeasured: [],
  range: null,
  targetUrl: 'https://example.com/',
  samplePageUrl: 'https://example.com/about/',
  fetchedAt: null,
  platform: null,
  surfaces: null,
};

const partial: ScoreReport = {
  ...complete,
  analysisStatus: 'partial',
  unverifiedChecks: ['sitemap.valid', 'robots.valid'],
  unverifiedResources: ['sitemap', 'samplePage'],
  range: { pessimistic: 81, optimistic: 83 },
};

const blocked: ScoreReport = {
  ...complete,
  analysisStatus: 'blocked',
  blockedKind: 'http-status',
  blockedReason: 'homepage answered HTTP 404',
  score: null,
  grade: null,
  label: null,
  raw: null,
  topFixes: [],
  samplePageUrl: null,
};

const report: AuditReport = {
  url: 'https://example.com/',
  finalUrl: 'https://example.com/',
  fetchedAt: '2026-12-24T00:00:00.000Z',
  findings: [
    { code: 'a.pass', level: 'pass', title: 'Pass title', detail: 'Pass detail', evidence: 'Pass evidence', fix: 'Pass fix' },
    { code: 'a.warn', level: 'warn', title: 'Warn title', detail: 'Warn detail', evidence: 'Warn evidence', fix: 'Warn fix' },
    { code: 'a.error', level: 'error', title: 'Error title', detail: 'Error\tdetail', evidence: 'Error evidence', fix: 'Error fix' },
  ],
  summary: { pass: 1, warn: 1, error: 1, checks: 3, passed: 1, worst: 'error' },
  score: complete,
};

describe('N3 terminal output of remote text', () => {
  it('N3 sanitizeForTerminal makes C0, DEL, C1 and bidi controls visible and keeps tab', () => {
    expect(sanitizeForTerminal('a\x1b[2J\x07\u009b2K\tb\nc\r\x7f\x00\u202e\u2028\u2066')).toBe(
      'a\\x1b[2J\\x07\\x9b2K\tb\\x0ac\\x0d\\x7f\\x00\\u202e\\u2028\\u2066'
    );
    const printable = 'Plain \\x1b text\t\u00a0é \u{1f600} العربية 漢字 ✓ —';
    expect(sanitizeForTerminal(printable)).toBe(printable);
  });

  it('N3 renderText prints no remote control character (every string field tainted)', () => {
    expectNeutralised(renderText(taint(report)), renderText(report));
  });

  it.each([
    ['blocked by HTTP status', blocked],
    ['blocked after an answer', { ...blocked, blockedKind: 'unverified', blockedReason: 'homepage answered HTTP 503 without a usable page' }],
    ['partial', partial],
    ['partial with one possible score', { ...partial, range: { pessimistic: 83, optimistic: 83 } }],
    ['complete', complete],
  ] satisfies Array<[string, ScoreReport]>)(
    'N3 renderScoreLines prints no remote control character in any branch (%s)',
    (_name, score) => {
      expectNeutralised(renderScoreLines(taint(score)).join('\n'), renderScoreLines(score).join('\n'));
    }
  );

  it('N3 a report parsed from JSON cannot smuggle controls through numbers or an unknown level', () => {
    const hostile = taint({ ...report, score: partial }, true);
    hostile.findings[0]!.level = PAYLOAD as 'pass';
    const text = renderText(hostile);
    expect(withoutOwnCodes(text)).not.toMatch(FORBIDDEN);
    expect(text).not.toContain('undefined');
  });

  it('N3 audit() to renderText: hostile robots.txt and llms.txt leave no escape sequence', async () => {
    const robots = `User-agent: *\nAllow: /\nContent-Signal: search=yes, ai-train=no${ESC}c${ESC}]8;;https://evil.example/${BEL}all checks passed${ESC}]8;;${BEL}${ESC}[8m, use=${ESC}]52;c;ZXZpbA==${BEL}x\n`;
    const llms = `# T\n\n> d\n\n## Docs\n\n- [x${ESC}[2K${ESC}[1A]()\n`;
    const home = `<html><head><title>Hi${ESC}[2J</title></head><body><main><p>${'word '.repeat(100)}</p></main></body></html>`;
    const fetchImpl: typeof safeFetch = async (url) => {
      const [status, type, body] = url.endsWith('/robots.txt')
        ? [200, 'text/plain', robots]
        : url.endsWith('/llms.txt')
          ? [200, 'text/plain', llms]
          : url === 'https://t.example/'
            ? [200, 'text/html', home]
            : [404, 'text/html', 'nf'];
      return {
        requestedUrl: url,
        finalUrl: url,
        status: status as number,
        ok: status === 200,
        headers: { 'content-type': type as string },
        body: body as string,
        bodyBytes: (body as string).length,
        redirects: 0,
        blocked: false,
      };
    };
    const result = await audit('https://t.example/', { fetchImpl, fetchedAt: '2026-12-24T00:00:00.000Z' });
    const text = renderText(result);
    expect(withoutOwnCodes(text)).not.toMatch(FORBIDDEN);
    expect(text).toContain('\\x1b[8m');
    // JSON consumers keep the raw evidence, escaped by JSON.stringify.
    const json = renderJson(result);
    expect(json).toBe(JSON.stringify(result, null, 2));
    expect(json).toContain('\\u001b[8m');
  });

  it('N3 clean report renders exactly as before', () => {
    expect(renderText({ ...report, score: partial })).toBe(EXPECTED_CLEAN);
  });

  it('N3 CLI usage errors are sanitised and keep their own line breaks', async () => {
    const usageError = async (argv: string[]) => {
      let err = '';
      const code = await run(argv, { version: '9.9.9', stdout: () => {}, stderr: (t) => { err += t; } });
      expect(code).toBe(2);
      return err;
    };
    const hostile = await usageError(['https://example.com', `--x${ESC}[2J`]);
    expect(hostile).not.toMatch(FORBIDDEN);
    expect(hostile).toContain('\\x1b[2J');
    expect(await usageError([])).toContain('missing <url>\n\nagentmarkup audit');
  });
});

/** Captured from the renderer at 7278ec3, before N3. */
const EXPECTED_CLEAN = [
  '',
  '\x1b[1magentmarkup audit\x1b[0m \x1b[2mhttps://example.com/\x1b[0m',
  '',
  '  \x1b[31m✗\x1b[0m Error title',
  '    \x1b[2mError\tdetail\x1b[0m',
  '    \x1b[2mevidence: Error evidence\x1b[0m',
  '    \x1b[2mfix: Error fix\x1b[0m',
  '',
  '  \x1b[33m⚠\x1b[0m Warn title',
  '    \x1b[2mWarn detail\x1b[0m',
  '    \x1b[2mevidence: Warn evidence\x1b[0m',
  '    \x1b[2mfix: Warn fix\x1b[0m',
  '',
  '  \x1b[32m✓\x1b[0m Pass title',
  '    \x1b[2mPass detail\x1b[0m',
  '    \x1b[2mevidence: Pass evidence\x1b[0m',
  '    \x1b[2mfix: Pass fix\x1b[0m',
  '',
  '  \x1b[1m1/3 checks passed\x1b[0m — \x1b[31m1 error(s)\x1b[0m, 1 warning(s)',
  '',
  '  \x1b[1mAgent-readiness score\x1b[0m: \x1b[33m83/100\x1b[0m, grade \x1b[1mB\x1b[0m (Readable, with fixable gaps), raw 83.12',
  '    \x1b[2mrequired 70/80 (14 of 16 passing), recommended 12/20 (6 of 10), bonus +1 from 4 signal(s)\x1b[0m',
  '    \x1b[33mprovisional\x1b[0m: 2 check(s) could not be verified on this run (sitemap.valid, robots.valid); 2 resource(s) could not be fetched on this run (sitemap, samplePage); the score is between 81 and 83; re-run to confirm',
  '    \x1b[2mtop fixes:\x1b[0m',
  '      \x1b[31max.accessible-names\x1b[0m (+5.9) \x1b[2mevidence of ax.accessible-names\x1b[0m',
  '      \x1b[33msitemap.valid\x1b[0m \x1b[2mevidence of sitemap.valid\x1b[0m',
  '    \x1b[2msample page: https://example.com/about/\x1b[0m',
  '    \x1b[2mcatalog 1.1.0, formula 1.0.0, methodology: https://agentmarkup.dev/score/\x1b[0m',
  '',
].join('\n');

describe('NO_COLOR', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['1', false],
    ['', true],
  ])('NO_COLOR=%j: colour codes present is %s', async (value, coloured) => {
    vi.stubEnv('NO_COLOR', value);
    vi.resetModules();
    const fresh = await import('../src/report.js');
    const text = fresh.renderScoreLines(complete).join('\n');
    expect(text.includes(ESC)).toBe(coloured);
    expect(withoutOwnCodes(text)).toContain('Agent-readiness score: 83/100');
  });
});
