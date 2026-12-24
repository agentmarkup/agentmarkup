// Everything that can move the cursor, recolour, break or reorder a line: C0
// except tab, DEL, C1, line and paragraph separators, bidi overrides and isolates.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const TERMINAL_CONTROLS = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g;

/**
 * Makes control characters visible (`\x1b`, `\u202e`) so text from a checked file
 * or a remote site cannot drive the terminal. For the print boundary only: results
 * and JSON keep the raw text. Line breaks are escaped too, and single characters
 * are escaped, never whole sequences, so unknown or split sequences are covered.
 */
export function sanitizeForTerminal(value: string): string {
  return value.replace(TERMINAL_CONTROLS, (char) => {
    const code = char.charCodeAt(0);
    return code <= 0xff
      ? `\\x${code.toString(16).padStart(2, '0')}`
      : `\\u${code.toString(16).padStart(4, '0')}`;
  });
}
