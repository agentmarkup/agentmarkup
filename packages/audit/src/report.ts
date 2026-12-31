import type { ScoreReport } from '@agentmarkup/core/score';
import type { AuditReport } from './audit.js';
import { hostRefusalReason } from './collect.js';
import type { AuditLevel } from './findings.js';

// https://no-color.org: present and not empty means no colour.
const NO_COLOR = Boolean(process.env.NO_COLOR);
const RESET = NO_COLOR ? '' : '\x1b[0m';
const GREEN = NO_COLOR ? '' : '\x1b[32m';
const YELLOW = NO_COLOR ? '' : '\x1b[33m';
const RED = NO_COLOR ? '' : '\x1b[31m';
const BOLD = NO_COLOR ? '' : '\x1b[1m';
const DIM = NO_COLOR ? '' : '\x1b[2m';

const GLYPH: Record<AuditLevel, string> = {
  pass: `${GREEN}✓${RESET}`,
  warn: `${YELLOW}⚠${RESET}`,
  error: `${RED}✗${RESET}`,
};

const ORDER: Record<AuditLevel, number> = { error: 0, warn: 1, pass: 2 };

// Everything that can move the cursor, recolour, break or reorder a line: C0
// except tab, DEL, C1, line and paragraph separators, bidi overrides and isolates.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const TERMINAL_CONTROLS = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g;

/**
 * Makes control characters visible (`\x1b`, `\u202e`) so text from an audited
 * site cannot drive the terminal. Line breaks are escaped too: only the report
 * breaks its lines. Single characters are escaped, never whole sequences, so
 * unknown or split sequences are covered.
 */
export function sanitizeForTerminal(value: string): string {
  return value.replace(TERMINAL_CONTROLS, (char) => {
    const code = char.charCodeAt(0);
    return code <= 0xff
      ? `\\x${code.toString(16).padStart(2, '0')}`
      : `\\u${code.toString(16).padStart(4, '0')}`;
  });
}

/**
 * Applied to every value the text report interpolates, numbers included: a
 * report read back from JSON can hold a string where the type says number.
 */
const t = (value: unknown): string => sanitizeForTerminal(String(value));

export function renderText(report: AuditReport): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(`${BOLD}agentmarkup audit${RESET} ${DIM}${t(report.url)}${RESET}`);
  lines.push('');

  const sorted = [...report.findings].sort(
    (a, b) => ORDER[a.level] - ORDER[b.level]
  );
  for (const f of sorted) {
    lines.push(`  ${GLYPH[f.level] ?? t(f.level)} ${t(f.title)}`);
    lines.push(`    ${DIM}${t(f.detail)}${RESET}`);
    if (f.evidence) lines.push(`    ${DIM}evidence: ${t(f.evidence)}${RESET}`);
    if (f.fix) lines.push(`    ${DIM}fix: ${t(f.fix)}${RESET}`);
    lines.push('');
  }

  const { passed, checks, error, warn } = report.summary;
  const headline =
    error > 0
      ? `${RED}${t(error)} error(s)${RESET}, ${t(warn)} warning(s)`
      : warn > 0
        ? `${YELLOW}${t(warn)} warning(s)${RESET}`
        : `${GREEN}all clear${RESET}`;
  lines.push(`  ${BOLD}${t(passed)}/${t(checks)} checks passed${RESET} — ${headline}`);
  if (report.deadlineExceeded) {
    lines.push(
      `  ${GLYPH.warn} run deadline reached: some requests were not completed, findings that depend on them are not conclusive`
    );
  }
  lines.push('');
  if (report.score) {
    lines.push(...renderScoreLines(report.score));
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * The score block of the text report: headline, tier totals, status (with the
 * provisional range when a resource could not be verified in time), top fixes
 * with their estimated gain, and the catalog and formula versions.
 */
export function renderScoreLines(score: ScoreReport): string[] {
  const lines: string[] = [];
  if (score.analysisStatus === 'blocked' || score.score === null) {
    // An unverified homepage that answered (429/5xx without challenge markers, or a
    // 2xx without a body) carries its status in the reason; it did not time out.
    const answered = score.blockedKind === 'http-status' ? undefined : score.blockedReason?.match(/HTTP (\d{3})/)?.[1];
    const refused = hostRefusalReason(score.blockedReason);
    lines.push(
      refused
        ? `  ${BOLD}Agent-readiness score${RESET}: not available - ${t(refused)}`
        : score.blockedKind === 'http-status'
          ? `  ${BOLD}Agent-readiness score${RESET}: not available - the ${t(score.blockedReason ?? 'homepage answered an error status')}, so there is nothing to score; make the site root serve a page`
          : answered
            ? `  ${BOLD}Agent-readiness score${RESET}: not available - the homepage answered HTTP ${t(answered)} ${Number(answered) >= 300 ? 'instead of a page' : 'without a readable page'} (never counted against the site); re-run in a few minutes`
            : `  ${BOLD}Agent-readiness score${RESET}: not available - we could not reach the site in time; re-run`
    );
    lines.push(`    ${DIM}catalog ${t(score.catalogVersion)}, formula ${t(score.formulaVersion)}, methodology: https://agentmarkup.dev/score/${RESET}`);
    return lines;
  }
  const colour = score.score >= 86 ? GREEN : score.score >= 70 ? YELLOW : RED;
  lines.push(
    `  ${BOLD}Agent-readiness score${RESET}: ${colour}${t(score.score)}/100${RESET}, grade ${BOLD}${t(score.grade)}${RESET} (${t(score.label)}), raw ${t(score.raw)}`
  );
  lines.push(
    `    ${DIM}required ${t(score.required.earned)}/${t(score.required.available)} (${t(score.required.passing)} of ${t(score.required.total)} passing), recommended ${t(score.recommended.earned)}/${t(score.recommended.available)} (${t(score.recommended.passing)} of ${t(score.recommended.total)}), bonus +${t(score.bonus.points)} from ${t(score.bonus.signals)} signal(s)${RESET}`
  );
  if (score.analysisStatus === 'partial') {
    // A run is partial when a check or a recorded resource is unverified; a
    // timed-out sample page can leave zero unverified checks, so both count.
    const reasons: string[] = [];
    if (score.unverifiedChecks.length > 0) {
      reasons.push(`${score.unverifiedChecks.length} check(s) could not be verified on this run (${t(score.unverifiedChecks.join(', '))})`);
    }
    const resources = score.unverifiedResources ?? [];
    if (resources.length > 0) {
      reasons.push(`${resources.length} resource(s) could not be fetched on this run (${t(resources.join(', '))})`);
    }
    const reason = reasons.length > 0 ? reasons.join('; ') : 'a resource could not be verified on this run';
    const range = !score.range
      ? ''
      : score.range.pessimistic === score.range.optimistic
        ? `; the score is ${t(score.range.pessimistic)} either way`
        : `; the score is between ${t(score.range.pessimistic)} and ${t(score.range.optimistic)}`;
    lines.push(`    ${YELLOW}provisional${RESET}: ${reason}${range}; re-run to confirm`);
  } else {
    lines.push(`    ${DIM}status: complete${RESET}`);
  }
  if (score.topFixes.length > 0) {
    lines.push(`    ${DIM}top fixes:${RESET}`);
    for (const fix of score.topFixes) {
      const gain = fix.estGain === null ? '' : ` (+${t(fix.estGain)})`;
      lines.push(`      ${fix.status === 'fail' ? RED : YELLOW}${t(fix.id)}${RESET}${gain} ${DIM}${t(fix.evidence)}${RESET}`);
    }
  }
  if (score.samplePageUrl) {
    lines.push(`    ${DIM}sample page: ${t(score.samplePageUrl)}${RESET}`);
  }
  lines.push(
    `    ${DIM}catalog ${t(score.catalogVersion)}, formula ${t(score.formulaVersion)}, methodology: https://agentmarkup.dev/score/${RESET}`
  );
  return lines;
}

export function renderJson(report: AuditReport): string {
  return JSON.stringify(report, null, 2);
}
