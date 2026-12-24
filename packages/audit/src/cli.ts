import { parseArgs } from 'node:util';
import { normalizeTargetUrl } from './collect.js';
import { audit, type AuditOptions } from './audit.js';
import { renderJson, renderText, sanitizeForTerminal } from './report.js';

const HELP = `agentmarkup audit — see a URL the way AI crawlers do

Usage:
  agentmarkup-audit <url> [options]

Options:
  --json            Output the full report as JSON (for CI / league tables)
  --score           Add the deterministic 0-100 agent-readiness score
                    (published formula, https://agentmarkup.dev/score/)
  --timeout <ms>    Per-request timeout in milliseconds (default 10000)
  --version         Print version
  --help            Show this help

Exit codes:
  0  no error-level findings
  1  at least one error-level finding (CI gate)
  2  usage error
`;

export interface RunContext {
  version: string;
  now?: () => string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  /** Collector options for `--score` (tests inject a fetch and shorten the gap). */
  collect?: AuditOptions['collect'];
}

function parseOptions(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      score: { type: 'boolean' },
      timeout: { type: 'string' },
    },
  });
  const target = positionals[0]?.trim();
  if (!target) throw new Error('missing <url>\n\n' + HELP);
  if (positionals.length !== 1) throw new Error('expected exactly one <url>');

  const timeoutMs = values.timeout === undefined ? undefined : Number(values.timeout);
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw new Error('--timeout expects a positive number of milliseconds');
  }

  // Apply the collector's public URL checks, keeping the path for the page audit.
  normalizeTargetUrl(target);
  const url = /^https?:\/\//i.test(target) ? target : `https://${target}`;
  return { url, timeoutMs, json: values.json, score: values.score };
}

export async function run(argv: string[], ctx: RunContext): Promise<number> {
  const out = ctx.stdout ?? ((t) => process.stdout.write(t));
  const err = ctx.stderr ?? ((t) => process.stderr.write(t));

  if (argv.includes('--help') || argv.includes('-h')) {
    out(HELP);
    return 0;
  }
  if (argv.includes('--version')) {
    out(`${ctx.version}\n`);
    return 0;
  }

  let options: ReturnType<typeof parseOptions>;
  try {
    options = parseOptions(argv);
  } catch (error) {
    // The message can quote argv. Its own line breaks (the help text) stay.
    const message = error instanceof Error ? error.message : String(error);
    err(`agentmarkup-audit: ${message.split('\n').map(sanitizeForTerminal).join('\n')}\n`);
    return 2;
  }
  const { url, timeoutMs, json, score } = options;
  const fetchedAt = (ctx.now ?? (() => new Date().toISOString()))();

  const report = await audit(url, {
    timeoutMs,
    fetchedAt,
    score,
    ...(ctx.collect ? { collect: ctx.collect } : {}),
  });
  out(json ? `${renderJson(report)}\n` : renderText(report));

  return report.summary.worst === 'error' ? 1 : 0;
}
