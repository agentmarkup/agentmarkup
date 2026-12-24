/**
 * The body of a mirror: everything below the lines `generatePageMarkdown` writes first,
 * which are `# title`, `> description` and `Source: url`, each optional, one line long and
 * followed by a blank line.
 *
 * Only these exact lines go. A body can itself start with a quote, a heading or a sentence
 * like "Source: my notes", and removing the first lines of a quoted code block would turn
 * the code below them into live markup.
 */
export function stripGeneratedPreamble(markdown: string): string {
  // Files kept from an earlier build or written by hand can start with a byte order mark.
  const text = markdown.startsWith('\uFEFF') ? markdown.slice(1) : markdown;
  const start = skipBlankLines(text, 0);
  const head = text.slice(start).split('\n', 6);

  const generated = head.slice(0, countGeneratedLines(head));
  const end = generated.reduce((at, line) => at + line.length + 1, start);
  // The end can lie one past the last line, which has no line break.
  return text.slice(skipBlankLines(text, end)).trimEnd();
}

/** How many of the first lines the generator wrote, the blank ones between them included. */
function countGeneratedLines(lines: string[]): number {
  const isBlank = (at: number) => at >= lines.length || lines[at].trim() === '';
  const isSource = (at: number) => at < lines.length && /^Source: \S+\s*$/.test(lines[at]) && isBlank(at + 1);

  const title = /^# +\S/.test(lines[0]);
  const next = title && isBlank(1) ? 2 : 0;
  if (!title || next) {
    if (isSource(next)) {
      return next + 1;
    }
    // Without the Source line below it, a description looks like any quote and stays.
    if (lines[next]?.startsWith('> ') && isBlank(next + 1) && isSource(next + 2)) {
      return next + 3;
    }
  }
  return title ? 1 : 0;
}

/** The start of the first line from `from` on that has text. Its indentation stays: it can mean code. */
function skipBlankLines(text: string, from: number): number {
  let start = from;
  for (;;) {
    const end = text.indexOf('\n', start);
    if (end === -1 || text.slice(start, end).trim() !== '') {
      return start;
    }
    start = end + 1;
  }
}
