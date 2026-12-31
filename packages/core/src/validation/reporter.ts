import { sanitizeForTerminal } from '../terminal.js';
import type { ValidationResult } from '../types.js';

// https://no-color.org. This module also ships in the browser-safe entry, where process may not exist.
const NO_COLOR = typeof process !== 'undefined' && Boolean(process.env?.NO_COLOR);
const RESET = NO_COLOR ? '' : '\x1b[0m';
const GREEN = NO_COLOR ? '' : '\x1b[32m';
const YELLOW = NO_COLOR ? '' : '\x1b[33m';
const RED = NO_COLOR ? '' : '\x1b[31m';
const BOLD = NO_COLOR ? '' : '\x1b[1m';
const DIM = NO_COLOR ? '' : '\x1b[2m';

function countLabel(count: number, singular: string, plural = singular + 's'): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function printReport(opts: {
  label?: string;
  agentCardStatus?: 'generated' | 'preserved' | 'none';
  llmsTxtEntries: number;
  llmsTxtSections: number;
  llmsTxtStatus?: 'generated' | 'preserved' | 'none';
  llmsFullTxtEntries?: number;
  llmsFullTxtStatus?: 'generated' | 'preserved' | 'none';
  jsonLdPages: number;
  markdownPages?: number;
  markdownPagesStatus?: 'generated' | 'preserved' | 'none';
  markdownCanonicalHeadersCount?: number;
  markdownCanonicalHeadersStatus?: 'generated' | 'preserved' | 'none';
  crawlersConfigured: number;
  robotsTxtStatus?: 'patched' | 'preserved' | 'none';
  contentSignalHeadersStatus?: 'generated' | 'preserved' | 'none';
  validationResults: ValidationResult[];
}): void {
  const {
    label = '@agentmarkup',
    agentCardStatus = 'none',
    llmsTxtEntries,
    llmsTxtSections,
    llmsTxtStatus = llmsTxtEntries > 0 ? 'generated' : 'none',
    llmsFullTxtEntries = 0,
    llmsFullTxtStatus = llmsFullTxtEntries > 0 ? 'generated' : 'none',
    jsonLdPages,
    markdownPages = 0,
    markdownPagesStatus = markdownPages > 0 ? 'generated' : 'none',
    markdownCanonicalHeadersCount = 0,
    markdownCanonicalHeadersStatus =
      markdownCanonicalHeadersCount > 0 ? 'generated' : 'none',
    crawlersConfigured,
    robotsTxtStatus = crawlersConfigured > 0 ? 'patched' : 'none',
    contentSignalHeadersStatus = 'none',
    validationResults,
  } = opts;

  console.log('');
  console.log(`  ${BOLD}${sanitizeForTerminal(label)}${RESET}`);
  console.log('');

  if (agentCardStatus === 'generated') {
    console.log(`  ${GREEN}✓${RESET} .well-known/agent-card.json generated`);
  } else if (agentCardStatus === 'preserved') {
    console.log(
      `  ${GREEN}✓${RESET} .well-known/agent-card.json preserved (existing file retained)`
    );
  }

  if (llmsTxtStatus === 'generated' && llmsTxtEntries > 0) {
    console.log(
      `  ${GREEN}✓${RESET} llms.txt generated (${countLabel(llmsTxtEntries, 'entry', 'entries')}, ${countLabel(llmsTxtSections, 'section')})`
    );
  } else if (llmsTxtStatus === 'preserved') {
    console.log(`  ${GREEN}✓${RESET} llms.txt preserved (existing file retained)`);
  }

  if (llmsFullTxtStatus === 'generated') {
    console.log(
      `  ${GREEN}✓${RESET} llms-full.txt generated (${countLabel(llmsFullTxtEntries, 'inlined entry', 'inlined entries')})`
    );
  } else if (llmsFullTxtStatus === 'preserved') {
    console.log(`  ${GREEN}✓${RESET} llms-full.txt preserved (existing file retained)`);
  }

  if (jsonLdPages > 0) {
    console.log(`  ${GREEN}✓${RESET} JSON-LD injected into ${countLabel(jsonLdPages, 'page')}`);
  }

  if (markdownPagesStatus === 'generated' && markdownPages > 0) {
    console.log(`  ${GREEN}✓${RESET} Markdown pages generated (${countLabel(markdownPages, 'file')})`);
  } else if (markdownPagesStatus === 'preserved') {
    console.log(`  ${GREEN}✓${RESET} Markdown pages preserved (existing files retained)`);
  }

  if (robotsTxtStatus === 'patched' && crawlersConfigured > 0) {
    console.log(
      `  ${GREEN}✓${RESET} robots.txt patched (${countLabel(crawlersConfigured, 'AI crawler')} configured)`
    );
  } else if (robotsTxtStatus === 'preserved' && crawlersConfigured > 0) {
    console.log(
      `  ${GREEN}✓${RESET} robots.txt left unchanged (${countLabel(crawlersConfigured, 'AI crawler')} already configured)`
    );
  }

  if (contentSignalHeadersStatus === 'generated') {
    console.log(`  ${GREEN}✓${RESET} _headers updated with Content-Signal`);
  } else if (contentSignalHeadersStatus === 'preserved') {
    console.log(`  ${GREEN}✓${RESET} _headers preserved (Content-Signal already configured)`);
  }

  if (
    markdownCanonicalHeadersStatus === 'generated' &&
    markdownCanonicalHeadersCount > 0
  ) {
    console.log(
      `  ${GREEN}✓${RESET} _headers updated with markdown canonicals (${countLabel(markdownCanonicalHeadersCount, 'file')})`
    );
  } else if (markdownCanonicalHeadersStatus === 'preserved') {
    console.log(
      `  ${GREEN}✓${RESET} _headers preserved (markdown canonicals already configured)`
    );
  }

  if (validationResults.length === 0) {
    console.log('');
    console.log(`  ${DIM}No issues found${RESET}`);
    console.log('');
    return;
  }

  console.log('');
  console.log(`  ${BOLD}Checks:${RESET}`);

  for (const result of validationResults) {
    const icon = result.severity === 'error' ? `${RED}✗${RESET}` : `${YELLOW}⚠${RESET}`;
    const location = result.path ? `${DIM}${sanitizeForTerminal(result.path)}:${RESET} ` : '';
    console.log(`  ${icon} ${location}${sanitizeForTerminal(result.message)}`);
  }

  console.log('');
}
