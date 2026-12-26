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
  --timeout <ms>    Timeout for one resource, redirects included, in milliseconds
                    (default 10000)
  --deadline <ms>   Total time budget for the page and resource requests in
                    milliseconds (default 60000)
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

/** The one usage error that is followed by the help text. */
class MissingUrlError extends Error {}

function parseMilliseconds(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new Error(`${flag} expects a positive number of milliseconds`);
  }
  return ms;
}

function parseOptions(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      score: { type: 'boolean' },
      timeout: { type: 'string' },
      deadline: { type: 'string' },
    },
  });
  const target = positionals[0]?.trim();
  if (!target) throw new MissingUrlError('missing <url>');
  if (positionals.length !== 1) throw new Error('expected exactly one <url>');

  const timeoutMs = parseMilliseconds('--timeout', values.timeout);
  const deadlineMs = parseMilliseconds('--deadline', values.deadline);

  // Apply the collector's public URL checks, keeping the path for the page audit.
  normalizeTargetUrl(target);
  const url = /^https?:\/\//i.test(target) ? target : `https://${target}`;
  return { url, timeoutMs, deadlineMs, json: values.json, score: values.score };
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
    // The message can quote argv, line breaks included, so it is printed as one
    // line. The help text is ours and follows with its own line breaks.
    const message = error instanceof Error ? error.message : String(error);
    const help = error instanceof MissingUrlError ? `\n${HELP}\n` : '';
    err(`agentmarkup-audit: ${sanitizeForTerminal(message)}\n${help}`);
    return 2;
  }
  const { url, timeoutMs, deadlineMs, json, score } = options;
  const fetchedAt = (ctx.now ?? (() => new Date().toISOString()))();

  const report = await audit(url, {
    timeoutMs,
    deadlineMs,
    fetchedAt,
    score,
    ...(ctx.collect ? { collect: ctx.collect } : {}),
  });
  out(json ? `${renderJson(report)}\n` : renderText(report));

  return report.summary.worst === 'error' ? 1 : 0;
}
