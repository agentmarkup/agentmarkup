// Output buffers of the Markdown generator. Page text is collected as a run and escaped
// once, when the generator writes something of its own next to it: a run can span text
// nodes, and a reference split across two of them must be escaped as the whole it became.
//
// Lines are arrays of parts with a remembered ending. Reading the end of a string that
// grows by concatenation flattens it every time, which made one paragraph of 260,000
// links take a minute.
import { collapseLine, escapeProse, escapeTableDelimiter } from './markdown-text.js';

function tidyPunctuation(text: string): string {
  // A function, because V8 aborts the process on a long text full of matches when the replacement is a `$1` pattern.
  return text.replace(/ [,.;:!?]/g, (match) => match[1]);
}

abstract class LineBuffer {
  protected parts: string[] = [];
  protected run = '';
  protected endsWithSpace = false;

  /** Page text, decoded and not escaped. */
  text(value: string): void {
    this.run += value;
  }

  space(): void {
    this.run += ' ';
  }

  /** Markdown the generator built. An empty chunk leaves the text around it one run. */
  chunk(markdown: string): void {
    if (markdown) {
      this.flush();
      this.appendChunk(markdown);
    }
  }

  protected abstract flush(): void;
  protected abstract appendChunk(markdown: string): void;

  protected push(value: string): void {
    let part = this.endsWithSpace && value.startsWith(' ') ? value.slice(1) : value;
    if (!part) {
      return;
    }
    const last = this.parts.length - 1;
    if (last >= 0) {
      if (part.startsWith('`') && this.parts[last].endsWith('`')) {
        // Two adjacent code spans would share one delimiter run and expose their content.
        part = ` ${part}`;
      } else if (part.startsWith('[') && this.parts[last].endsWith('!')) {
        // "Hurry!" followed by a link would read as an image. Prose never starts with a bare "[".
        this.parts[last] = `${this.parts[last].slice(0, -1)}\\!`;
      }
    }
    this.parts.push(part);
    this.endsWithSpace = part.endsWith(' ');
  }

  /** Text that starts with punctuation closes the gap an inline tag left before it. */
  protected pushTidy(value: string): void {
    if (!/^ ?[,.;:!?]/.test(value)) {
      this.push(value);
      return;
    }
    if (this.endsWithSpace) {
      const last = this.parts.length - 1;
      this.parts[last] = this.parts[last].trimEnd();
      this.endsWithSpace = false;
    }
    this.push(value.trimStart());
  }
}

/** One line that becomes a single chunk of its parent: a heading, a cell, a label. */
export class InlineBuffer extends LineBuffer {
  protected flush(): void {
    if (this.run) {
      const text = tidyPunctuation(collapseLine(this.run));
      this.run = '';
      this.pushTidy(escapeProse(text));
    }
  }

  protected appendChunk(markdown: string): void {
    this.push(markdown);
  }

  /** With the space at either end, which belongs outside emphasis markers. */
  untrimmed(): string {
    this.flush();
    return this.parts.join('');
  }

  result(): string {
    return this.untrimmed().trim();
  }
}

/** The document body: lines, the blank lines owed between them, list and quote prefixes. */
export class BlockWriter extends LineBuffer {
  private lines: string[] = [];
  /** Line breaks owed before the next content: 0, 1, or 2 for a blank line. */
  private pending = 0;
  private prefix = '';
  /** A list item is open and has no content yet, so its marker is not written. */
  private itemPending = false;
  /** The owed blank line separates a block and survives inside a quote. */
  private separated = false;
  /** Nothing of the current quote is written: the owed blank line lies outside it. */
  private quoteStart = false;
  /** The last line is a table row: any line right after it would become another one. */
  private afterTable = false;

  /** `isInline`: inside a paragraph, list item or quote, where lines are trimmed on both sides. */
  constructor(private readonly isInline: () => boolean) {
    super();
  }

  protected flush(): void {
    if (!this.run) {
      return;
    }
    const inline = this.isInline();
    const collapsed = collapseLine(this.run);
    this.run = '';
    let text = escapeProse(inline ? tidyPunctuation(collapsed) : collapsed);
    if (this.parts.length > 0) {
      if (inline) {
        this.pushTidy(text);
      } else {
        this.push(text);
      }
      return;
    }
    if (inline || this.lines.length === 0 || text.trimStart().startsWith('-')) {
      text = text.trimStart();
    }
    if (text.trim()) {
      this.startLine();
      this.push(text);
    }
  }

  protected appendChunk(markdown: string): void {
    if (this.parts.length > 0) {
      this.push(markdown);
      return;
    }
    this.startLine();
    this.push(markdown.trimStart());
  }

  private startLine(): void {
    if (this.pending >= 2 || this.afterTable) {
      this.pushBlankLine();
    }
    this.afterTable = false;
    this.pending = 0;
    this.separated = false;
    this.quoteStart = false;
    if (this.itemPending) {
      this.parts.push('- ');
      this.endsWithSpace = true;
      this.itemPending = false;
    }
  }

  private pushBlankLine(): void {
    if (this.lines.length > 0) {
      this.lines.push(this.quoteStart ? '' : this.prefix.trimEnd());
    }
  }

  /** Ends the current line; false when there was nothing on it. */
  endLine(): boolean {
    this.flush();
    const line = this.parts.join('').trimEnd();
    this.parts = [];
    this.endsWithSpace = false;
    if (!line.trim()) {
      return false;
    }
    this.lines.push(this.prefix + escapeTableDelimiter(line));
    return true;
  }

  /** Inside a quote, only a block is set off by a blank line. */
  private owe(breaks: number): void {
    this.pending = this.prefix && !this.separated ? Math.min(breaks, 1) : breaks;
  }

  /** One more line break: `<br>`, a newline in the source, a list boundary. */
  lineBreak(): void {
    const ended = this.endLine();
    if (!this.itemPending) {
      this.owe(ended ? Math.max(this.pending, 1) : Math.min(2, this.pending + 1));
    }
  }

  /** At least this many: a block boundary. */
  breakAtLeast(breaks: number): void {
    this.endLine();
    if (!this.itemPending) {
      this.owe(Math.max(this.pending, breaks));
    }
  }

  /** Finished lines, set off by blank lines. Every one carries the quote prefix, or it would leave the quote. */
  block(lines: string[]): void {
    this.endLine();
    this.pushBlankLine();
    this.afterTable = false;
    this.itemPending = false;
    this.quoteStart = false;
    for (const line of lines) {
      this.lines.push(line ? this.prefix + line : this.prefix.trimEnd());
    }
    this.pending = 2;
    this.separated = true;
  }

  /** One finished line of page text as a block of its own. */
  textBlock(line: string): void {
    this.block([escapeTableDelimiter(line)]);
  }

  /** A block that only a blank line ends, whatever comes next. */
  table(lines: string[]): void {
    this.block(lines);
    this.afterTable = true;
  }

  openItem(): void {
    this.breakAtLeast(1);
    this.itemPending = true;
    this.quoteStart = false;
  }

  closeItem(): void {
    this.endLine();
    if (!this.itemPending) {
      this.pending = 1;
      this.separated = false;
    }
    this.itemPending = false;
  }

  openQuote(): void {
    this.endLine();
    if (!this.itemPending) {
      this.pending = 2;
    }
    this.prefix = '> ';
    this.quoteStart = true;
    this.separated = true;
  }

  closeQuote(): void {
    this.endLine();
    this.prefix = '';
    this.pending = 2;
    this.separated = false;
    this.quoteStart = false;
  }

  result(): string {
    this.endLine();
    return this.lines.join('\n').trim();
  }
}
