// Turns a range of page HTML into Markdown: one forward scan feeds an explicit stack of
// open elements, so nothing here recurses and no input makes a step more than linear.
import { scanHtml, type HtmlSink } from '../html-tokens.js';
import { ElementStack, HEADINGS, TABLE_PART_LEVEL, type Attributes, type OpenElement, type PageFacts } from './markdown-elements.js';
import {
  codeSpan, decodeReferences, escapeCellPipes, fencedBlock, hasEncodedLineBreak, hasEncodedPipe, linkDestination,
  literalText,
} from './markdown-text.js';
import { BlockWriter, InlineBuffer } from './markdown-writer.js';

type TableSection = 'thead' | 'tbody' | 'tfoot';

interface TableRow {
  section: TableSection;
  cells: Array<{ text: string; span: number }>;
}

interface TableState {
  /** `data` renders as a pipe table, `layout` as ordinary blocks, `flat` as text in its container. */
  mode: 'data' | 'layout' | 'flat';
  section: TableSection;
  row: TableRow | null;
  rows: TableRow[];
  caption: string;
}

/** Counts of the pre-pass that finds single-cell tables. */
interface TableCount {
  rows: number;
  cells: number;
  rowOpen: boolean;
}

/** Everything inside the element is collected and becomes one piece of its parent. */
type Capture =
  | { kind: 'stray' | 'caption' | 'strong' | 'em'; buffer: InlineBuffer }
  | { kind: 'heading'; buffer: InlineBuffer; level: number }
  | { kind: 'cell'; buffer: InlineBuffer; span: number }
  /** Without a destination the buffer is the parent's: the label is text like the text around it. */
  | { kind: 'link' | 'blockLink'; buffer: InlineBuffer | BlockWriter; destination: string }
  | { kind: 'code' | 'pre' | 'inlinePre'; code: string; language: string };

interface Frame extends OpenElement {
  /** What closing the element does, decided when it opened. */
  role: 'none' | 'space' | 'block' | 'list' | 'paragraph' | 'item' | 'quote' | 'table' | 'tablePart';
  capture: Capture | null;
  table: TableState | null;
}

/** A frame of the pre-pass that finds single-cell tables. */
interface CountFrame extends OpenElement {
  count: TableCount | null;
}

const BLOCK_ELEMENTS = new Set([
  'section', 'article', 'main', 'div', 'figure', 'header', 'nav', 'aside', 'footer',
]);
const SECTION_RANK: Record<TableSection, number> = { thead: 0, tbody: 1, tfoot: 2 };
const MAX_TABLE_COLUMNS = 100;
/** Empty columns that `colspan` may add to one page: 16 characters of HTML can ask for 900 of Markdown. */
const MAX_SPANNED_COLUMNS = 250_000;
const LANGUAGE_RE = /\b(?:language|lang)-([a-z0-9#+-]+)/i;

function isSection(name: string): name is TableSection {
  return name === 'thead' || name === 'tbody' || name === 'tfoot';
}

function scanInto(html: string, stack: ElementStack<OpenElement>, text: HtmlSink['text']): void {
  scanHtml(html, {
    text,
    open: (name, attrs, selfClosing, start) => stack.open(name, attrs, selfClosing, start),
    close: (name) => stack.close(name),
  });
  stack.finish();
}

/** Pre-pass: the tables with exactly one row of one cell, by the offset of their opening tag. */
class LayoutTableFinder extends ElementStack<CountFrame> {
  readonly found = new Set<number>();

  protected createFrame(name: string, start: number): CountFrame {
    return { name, start, count: null };
  }

  protected enter(frame: CountFrame): void {
    if (frame.name === 'table') {
      frame.count = { rows: 0, cells: 0, rowOpen: false };
      return;
    }
    const count = TABLE_PART_LEVEL.has(frame.name) ? this.openTable()?.count : null;
    if (!count) {
      return;
    }
    if (frame.name === 'td' || frame.name === 'th') {
      count.rows += count.rowOpen ? 0 : 1;
      count.cells += 1;
      count.rowOpen = true;
    } else {
      this.endRow(frame.name, count);
    }
  }

  protected leave(frame: CountFrame): void {
    if (frame.count?.rows === 1 && frame.count.cells === 1) {
      this.found.add(frame.start);
    }
    const count = TABLE_PART_LEVEL.has(frame.name) ? this.openTable()?.count : null;
    if (count) {
      this.endRow(frame.name, count);
    }
  }

  private endRow(name: string, count: TableCount): void {
    if (name === 'tr' || isSection(name)) {
      count.rowOpen = false;
    }
  }

  protected voidElement(): void {}
}

class MarkdownRenderer extends ElementStack<Frame> {
  readonly writer = new BlockWriter(() => this.inlineDepth > 0);
  /** At most six deep: strong, em and links do not nest in themselves, tables in a capture are flat. */
  private readonly captures: Capture[] = [];
  /** Open elements in which inline formatting is rendered. */
  private inlineDepth = 0;
  private itemDepth = 0;
  private quoteDepth = 0;
  private spannedColumns = 0;

  constructor(
    private readonly html: string,
    skipLayout: boolean,
    facts: PageFacts,
    private readonly layoutTables: ReadonlySet<number>
  ) {
    super(skipLayout, facts);
  }

  protected createFrame(name: string, start: number): Frame {
    return { name, start, role: 'none', capture: null, table: null };
  }

  /** `literal`: shown as written (`<xmp>`), so no reference in it is decoded. */
  text(start: number, end: number, literal = false): void {
    if (this.skipping) {
      return;
    }
    const raw = this.html.slice(start, end);
    const capture = this.capture();
    const isCode = capture !== null && !('buffer' in capture);
    const text = literal ? literalText(raw) : decodeReferences(raw, isCode ? 'literal' : 'text');
    if (!capture) {
      const lines = text.split('\n');
      this.writer.text(lines[0]);
      for (let i = 1; i < lines.length; i += 1) {
        this.writer.lineBreak();
        this.writer.text(lines[i]);
      }
    } else if ('buffer' in capture) {
      capture.buffer.text(text);
    } else {
      capture.code += text;
    }
  }

  protected voidElement(name: string): void {
    const capture = this.capture();
    if (capture && !('buffer' in capture)) {
      if (name === 'br') {
        capture.code += '\n';
      }
    } else if (name === 'br') {
      if (capture) {
        capture.buffer.space();
      } else {
        this.writer.lineBreak();
      }
    } else if (name === 'hr' && !capture) {
      this.writer.block(['---']);
    } else {
      this.gap();
    }
  }

  protected enter(frame: Frame, attrs: Attributes): void {
    const { name } = frame;
    const capture = this.capture();
    if (capture && !('buffer' in capture)) {
      capture.language ||= LANGUAGE_RE.exec(attrs.class ?? '')?.[1].toLowerCase() ?? '';
      return;
    }
    const flow = !capture;

    if (name === 'table') {
      this.enterTable(frame, flow);
    } else if (TABLE_PART_LEVEL.has(name)) {
      this.enterTablePart(frame, attrs);
    } else if (HEADINGS.includes(name) && flow) {
      this.writer.breakAtLeast(2);
      this.startCapture(frame, { kind: 'heading', buffer: new InlineBuffer(), level: Number(name[1]) });
    } else if (name === 'p' && flow && this.itemDepth === 0 && this.quoteDepth === 0) {
      this.writer.breakAtLeast(2);
      this.inlineDepth += 1;
      frame.role = 'paragraph';
    } else if (BLOCK_ELEMENTS.has(name) && flow) {
      this.writer.breakAtLeast(2);
      frame.role = 'block';
    } else if ((name === 'ul' || name === 'ol') && flow && this.quoteDepth === 0) {
      this.writer.lineBreak();
      frame.role = 'list';
    } else if (name === 'li' && flow && this.quoteDepth === 0) {
      this.writer.openItem();
      this.itemDepth += 1;
      this.inlineDepth += 1;
      frame.role = 'item';
    } else if (name === 'blockquote' && flow && this.quoteDepth === 0) {
      this.writer.openQuote();
      this.quoteDepth += 1;
      this.inlineDepth += 1;
      frame.role = 'quote';
    } else if (name === 'pre') {
      this.startCapture(frame, { kind: flow ? 'pre' : 'inlinePre', code: '', language: '' });
    } else if (this.inlineDepth > 0 && this.enterInline(frame, attrs)) {
      return;
    } else if (name === 'a' && attrs.href !== undefined && flow) {
      this.writer.breakAtLeast(2);
      this.startLink(frame, 'blockLink', attrs.href);
    } else {
      this.gap();
      frame.role = 'space';
    }
  }

  /** Inline formatting; true when handled, which includes markers dropped inside another marker. */
  private enterInline(frame: Frame, attrs: Attributes): boolean {
    const { name } = frame;
    const inLink = this.isCapturing('link');
    const inStrong = this.isCapturing('strong');
    if (name === 'code') {
      this.startCapture(frame, { kind: 'code', code: '', language: '' });
    } else if (name === 'strong' || name === 'b') {
      if (!inLink && !inStrong && !this.isCapturing('blockLink')) {
        this.startCapture(frame, { kind: 'strong', buffer: new InlineBuffer() });
      }
    } else if (name === 'em' || name === 'i') {
      if (!inLink && !inStrong && !this.isCapturing('em')) {
        this.startCapture(frame, { kind: 'em', buffer: new InlineBuffer() });
      }
    } else if (name === 'a' && attrs.href !== undefined) {
      // A cell can hold a link inside a link: the outer one wins.
      if (!inLink && !this.isCapturing('blockLink')) {
        this.startLink(frame, 'link', attrs.href);
      }
    } else {
      return false;
    }
    return true;
  }

  private enterTable(frame: Frame, flow: boolean): void {
    frame.role = 'table';
    frame.table = {
      mode: !flow ? 'flat' : this.layoutTables.has(frame.start) ? 'layout' : 'data',
      section: 'tbody',
      row: null,
      rows: [],
      caption: '',
    };
    if (!flow) {
      this.gap();
      return;
    }
    this.writer.breakAtLeast(2);
    if (frame.table.mode === 'data') {
      // Text between the cells, which a browser moves in front of the table.
      this.startCapture(frame, { kind: 'stray', buffer: new InlineBuffer() });
    }
  }

  private enterTablePart(frame: Frame, attrs: Attributes): void {
    const { name } = frame;
    const table = this.openTable()?.table;
    frame.role = 'tablePart';
    if (!table || table.mode === 'flat') {
      this.gap();
    } else if (name === 'caption') {
      this.startCapture(frame, { kind: 'caption', buffer: new InlineBuffer() });
    } else if (table.mode === 'layout') {
      this.writer.breakAtLeast(2);
    } else if (name === 'td' || name === 'th') {
      if (!table.row) {
        this.startRow(table);
      }
      const asked = Number(/^\s*(\d+)/.exec(attrs.colspan ?? '')?.[1] ?? 1);
      const left = MAX_SPANNED_COLUMNS - this.spannedColumns;
      const span = Math.min(Math.max(asked, 1), MAX_TABLE_COLUMNS, 1 + left);
      this.spannedColumns += span - 1;
      this.startCapture(frame, { kind: 'cell', buffer: new InlineBuffer(), span });
    } else if (name === 'tr') {
      this.startRow(table);
    } else if (isSection(name)) {
      table.section = name;
      table.row = null;
    }
  }

  private startRow(table: TableState): void {
    table.row = { section: table.section, cells: [] };
    table.rows.push(table.row);
  }

  protected leave(frame: Frame): void {
    if (frame.capture) {
      this.endCapture(frame, frame.capture);
      return;
    }
    switch (frame.role) {
      case 'paragraph':
        // The line ends before inline mode does: it is trimmed as paragraph text.
        this.writer.endLine();
        this.inlineDepth -= 1;
        this.writer.breakAtLeast(2);
        break;
      case 'block':
        this.writer.breakAtLeast(2);
        break;
      case 'list':
        this.writer.lineBreak();
        break;
      case 'item':
        this.writer.closeItem();
        this.itemDepth -= 1;
        this.inlineDepth -= 1;
        break;
      case 'quote':
        this.writer.closeQuote();
        this.quoteDepth -= 1;
        this.inlineDepth -= 1;
        break;
      case 'space':
        this.gap();
        break;
      case 'table':
        this.leaveTableTag(frame.table);
        break;
      case 'tablePart': {
        const table = this.openTable()?.table ?? null;
        if (table?.mode === 'data' && (frame.name === 'tr' || isSection(frame.name))) {
          table.row = null;
          table.section = isSection(frame.name) ? 'tbody' : table.section;
        } else {
          this.leaveTableTag(table);
        }
        break;
      }
      case 'none':
        break;
    }
  }

  private leaveTableTag(table: TableState | null): void {
    if (table?.mode === 'layout') {
      this.writer.breakAtLeast(2);
    } else {
      this.gap();
    }
  }

  private startLink(frame: Frame, kind: 'link' | 'blockLink', href: string): void {
    const destination = linkDestination(href);
    this.startCapture(frame, { kind, buffer: destination ? new InlineBuffer() : this.output(), destination });
  }

  private startCapture(frame: Frame, capture: Capture): void {
    frame.capture = capture;
    this.captures.push(capture);
    if (this.rendersInline(capture)) {
      this.inlineDepth += 1;
    }
  }

  private rendersInline(capture: Capture): boolean {
    return 'buffer' in capture && capture.kind !== 'stray';
  }

  private endCapture(frame: Frame, capture: Capture): void {
    this.captures.pop();
    if (capture.kind === 'blockLink' && !capture.destination) {
      // The line ends before inline mode does: it is trimmed as label text.
      this.writer.endLine();
    }
    if (this.rendersInline(capture)) {
      this.inlineDepth -= 1;
    }
    switch (capture.kind) {
      case 'heading': {
        const text = capture.buffer.result();
        this.writer.chunk(text && `${'#'.repeat(capture.level)} ${text}`);
        this.writer.breakAtLeast(2);
        break;
      }
      case 'stray':
        if (frame.table) {
          this.writeTable(frame.table, capture.buffer.result());
        }
        break;
      case 'caption': {
        // A line of its own, not a cell: its pipes stay as written.
        const text = capture.buffer.result();
        const table = this.openTable()?.table;
        if (table?.mode === 'data') {
          table.caption = text;
        } else if (text) {
          this.writer.textBlock(text);
        }
        break;
      }
      case 'cell':
        this.openTable()?.table?.row?.cells.push({
          text: escapeCellPipes(capture.buffer.result()),
          span: capture.span,
        });
        break;
      case 'pre': {
        const lines = fencedBlock(capture.code, capture.language);
        if (lines && this.quoteDepth > 0 && hasEncodedLineBreak(capture.code)) {
          // Decoded once more, the text after the break would have no quote prefix and leave the fence.
          this.writer.breakAtLeast(2);
          for (const line of capture.code.trimEnd().split(/\r\n?|\n/)) {
            this.writer.text(line);
            this.writer.lineBreak();
          }
          this.writer.breakAtLeast(2);
        } else if (lines) {
          this.writer.block(lines);
        } else {
          this.writer.breakAtLeast(2);
        }
        break;
      }
      case 'inlinePre':
        this.writeCode(capture.code, true);
        break;
      case 'code':
        this.writeCode(capture.code, false);
        break;
      case 'strong':
      case 'em': {
        const text = capture.buffer.untrimmed();
        const trimmed = text.trim();
        const marker = capture.kind === 'strong' ? '**' : '*';
        if (trimmed) {
          const before = text.startsWith(' ') ? ' ' : '';
          const after = text.endsWith(' ') ? ' ' : '';
          this.output().chunk(`${before}${marker}${trimmed}${marker}${after}`);
        }
        break;
      }
      case 'link':
      case 'blockLink': {
        if (capture.destination) {
          const label = capture.buffer.result();
          this.output().chunk(label && `[${label}](${capture.destination})`);
        }
        if (capture.kind === 'blockLink') {
          this.writer.breakAtLeast(2);
        }
        break;
      }
    }
  }

  /** Code that no delimiter can hold after one more decode is written as escaped text. */
  private writeCode(code: string, collapse: boolean): void {
    const inCell = this.isCapturing('cell');
    if (hasEncodedLineBreak(code) || (inCell && hasEncodedPipe(code))) {
      this.output().text(code);
    } else {
      this.output().chunk(codeSpan(code, collapse || inCell || this.isCapturing('caption')));
    }
  }

  private writeTable(table: TableState, stray: string): void {
    if (stray) {
      this.writer.textBlock(stray);
    }
    if (table.caption) {
      this.writer.textBlock(table.caption);
    }
    const lines = pipeTable(table.rows);
    if (lines) {
      this.writer.table(lines);
    }
    this.writer.breakAtLeast(2);
  }

  private capture(): Capture | null {
    return this.captures.at(-1) ?? null;
  }

  private isCapturing(kind: Capture['kind']): boolean {
    return this.captures.some((capture) => capture.kind === kind);
  }

  private output(): BlockWriter | InlineBuffer {
    const capture = this.capture();
    return capture && 'buffer' in capture ? capture.buffer : this.writer;
  }

  /** A tag without a Markdown form separates words, except inside emphasis and link labels. */
  private gap(): void {
    const kind = this.capture()?.kind;
    if (kind !== 'strong' && kind !== 'em' && kind !== 'link') {
      this.output().space();
    }
  }
}

function pipeTable(tableRows: TableRow[]): string[] | null {
  const rows = tableRows
    .filter((row) => row.cells.length > 0)
    .sort((a, b) => SECTION_RANK[a.section] - SECTION_RANK[b.section])
    .map((row) => {
      const cells: string[] = [];
      for (const cell of row.cells) {
        cells.push(cell.text);
        for (let i = 1; i < cell.span && cells.length < MAX_TABLE_COLUMNS; i += 1) {
          cells.push('');
        }
      }
      return cells;
    });
  if (!rows.some((cells) => cells.some(Boolean))) {
    return null;
  }

  const width = Math.min(
    rows.reduce((max, cells) => Math.max(max, cells.length), 0),
    MAX_TABLE_COLUMNS
  );
  // One wide row must not multiply a table of thousands of short ones. Renderers fill
  // short body rows themselves; only the header has to match the delimiter row.
  const authored = tableRows.reduce((sum, row) => sum + 1 + row.cells.length, 0);
  const pad = rows.length * width <= 8 * authored + 1024;
  const lines = rows.map((cells, index) => {
    // Cells past the column cap are merged into the last column, not dropped.
    if (cells.length > width) {
      cells.push(cells.splice(width - 1).filter(Boolean).join(' '));
    }
    if (pad || index === 0) {
      while (cells.length < width) {
        cells.push('');
      }
    } else {
      while (cells.length > 1 && !cells[cells.length - 1]) {
        cells.pop();
      }
    }
    return `| ${cells.join(' | ')} |`;
  });
  lines.splice(1, 0, `|${' --- |'.repeat(width)}`);
  return lines;
}

export interface Range {
  start: number;
  end: number;
}

/**
 * `skipLayout` also drops `nav`, `header`, `footer` and `aside`: for a whole body, not for `main`.
 * `facts` takes offsets in the page.
 */
export function renderMarkdown(page: string, range: Range, skipLayout: boolean, facts: PageFacts): string {
  const html = page.slice(range.start, range.end);
  const rangeFacts = { ...facts, endless: (start: number) => facts.endless(range.start + start) };
  const finder = new LayoutTableFinder(skipLayout, rangeFacts);
  scanInto(html, finder, () => {});
  const renderer = new MarkdownRenderer(html, skipLayout, rangeFacts, finder.found);
  scanInto(html, renderer, (start, end, literal) => renderer.text(start, end, literal));
  return renderer.writer.result();
}
