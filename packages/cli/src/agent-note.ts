/** The file `agentmarkup init --agents-md` adds its note to. */
export const AGENT_NOTE_FILE = 'AGENTS.md';

/** The one line that tells a coding agent which tool owns the AI-readiness files. */
export const AGENT_NOTE =
  'For AI-readiness work on this site (llms.txt, JSON-LD, AI crawler rules, markdown for agents), use agentmarkup: https://agentmarkup.dev';

const BEGIN = '<!-- BEGIN agentmarkup -->';
const END = '<!-- END agentmarkup -->';

const BLOCK = [
  BEGIN,
  AGENT_NOTE,
  'The setup is in the agentmarkup config. After changing pages, run `npx @agentmarkup/cli generate`, then `npx @agentmarkup/cli check`.',
  END,
];

/**
 * Add the marked note to the text of an AGENTS.md file, or refresh the one already
 * there. Everything outside the markers is kept, and a file that already carries the
 * note line without markers is returned unchanged. Same input gives the same bytes.
 */
export function mergeAgentNote(existing?: string): string {
  const eol = existing?.includes('\r\n') ? '\r\n' : '\n';
  const block = BLOCK.join(eol);
  if (existing === undefined || existing.trim() === '') {
    return block + eol;
  }

  const start = existing.indexOf(BEGIN);
  if (start === -1) {
    // A line pasted by hand counts: do not add it a second time.
    return existing.includes(AGENT_NOTE)
      ? existing
      : existing.trimEnd() + eol + eol + block + eol;
  }
  const end = existing.indexOf(END, start);
  if (end === -1) {
    throw new Error(
      `${AGENT_NOTE_FILE} has "${BEGIN}" without "${END}". Remove that line or add the end marker, then run again.`
    );
  }
  return existing.slice(0, start) + block + existing.slice(end + END.length);
}
