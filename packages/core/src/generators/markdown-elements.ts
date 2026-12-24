// The open elements of a page as the Markdown generator sees them, and which of them are
// left out of a mirror. No recursion, and no tag costs more than constant time (amortised).
import { isVoidElement, scanHtml } from '../html-tokens.js';
import { decodeReferences } from './markdown-text.js';

export type Attributes = Record<string, string>;

export interface OpenElement {
  name: string;
  /** Offset of the opening tag. */
  start: number;
  /** A form whose closing tag came while a hidden element inside it was still open. */
  ended?: boolean;
}

/** What a pass over a part of the page has to know about the whole page. */
export interface PageFacts {
  /** For the offset of a skipped element: true when no closing tag ends it, see `findEndless`. */
  endless(start: number): boolean;
  /** The page has no doctype, so a table does not end an open paragraph. */
  quirks: boolean;
}

const SKIPPED_ELEMENTS = new Set(['script', 'style', 'template', 'svg', 'canvas', 'iframe', 'form', 'button']);
const LAYOUT_ELEMENTS = new Set(['nav', 'header', 'footer', 'aside']);
export const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
/** Openers that end an open paragraph. */
const PARAGRAPH_ENDERS = new Set([
  'address', 'article', 'aside', 'blockquote', 'center', 'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'header', 'hgroup', 'hr', 'li', 'listing', 'main', 'menu',
  'nav', 'ol', 'p', 'plaintext', 'pre', 'search', 'section', 'summary', 'table', 'ul', 'xmp', ...HEADINGS,
]);
/** MathML and SVG elements that hold HTML. */
const INTEGRATION_POINTS = ['annotation-xml', 'desc', 'foreignobject', 'mi', 'mn', 'mo', 'ms', 'mtext', 'title'];
/**
 * The default scope of the HTML tree builder: closing tags and implied end tags do not reach
 * through these. Without `html`, which has nothing around it.
 */
const SCOPE_BARRIERS = new Set([
  'applet', 'caption', 'marquee', 'object', 'table', 'td', 'template', 'th', ...INTEGRATION_POINTS,
]);
/** Openers of `PARAGRAPH_ENDERS` that are HTML even directly in svg or math; the others are foreign elements there. */
const FOREIGN_BREAKOUTS = new Set([
  'blockquote', 'center', 'dd', 'div', 'dl', 'dt', 'hr', 'li', 'listing', 'menu', 'ol', 'p', 'pre', 'table', 'ul',
  ...HEADINGS,
]);
/** What stops the search for an element besides `SCOPE_BARRIERS`: "button scope" and "list item scope". */
const EXTRA_BARRIERS = new Map([['p', ['button', 'select']], ['li', ['ol', 'ul']], ['option', ['select']]]);
/**
 * The "special" elements of the HTML tree builder that can hold content, without address,
 * div and p. An `li`, `dt` or `dd` opener looks for the one to end only up to the nearest of these.
 */
const ITEM_BARRIERS = new Set([
  'applet', 'article', 'aside', 'blockquote', 'body', 'button', 'caption', 'center', 'colgroup', 'dd', 'details',
  'dir', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'frameset', 'head', 'header', 'hgroup',
  'html', 'iframe', 'li', 'listing', 'main', 'marquee', 'menu', 'nav', 'noembed', 'noframes', 'noscript', 'object',
  'ol', 'plaintext', 'pre', 'script', 'search', 'section', 'select', 'style', 'summary', 'table', 'tbody', 'td',
  'template', 'textarea', 'tfoot', 'th', 'thead', 'tr', 'ul', 'xmp', ...HEADINGS, ...INTEGRATION_POINTS,
]);
/** Elements that a browser reopens after a block that their closing tag cuts through. */
const FORMATTING_ELEMENTS = new Set([
  'a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small', 'strike', 'strong', 'tt', 'u',
]);
/** Elements that end by themselves when a ruby or select part opens; any other open element is in its way. */
const IMPLIED_END_ELEMENTS = new Set(['dd', 'dt', 'li', 'optgroup', 'option', 'p', 'rb', 'rp', 'rt', 'rtc']);
/** Which open ruby parts an opener ends. */
const RUBY_PART_ENDS = new Map([
  ['rb', ['rb', 'rt', 'rp', 'rtc']], ['rtc', ['rb', 'rt', 'rp', 'rtc']],
  ['rt', ['rb', 'rt', 'rp']], ['rp', ['rb', 'rt', 'rp']],
]);
export const TABLE_PART_LEVEL = new Map([
  ['thead', 1], ['tbody', 1], ['tfoot', 1], ['caption', 1], ['colgroup', 1], ['tr', 2], ['td', 3], ['th', 3],
]);

function isForeignRoot(name: string): boolean {
  return name === 'svg' || name === 'math';
}

/** Name of the frame of a `<td>` and the like that is an svg or math element. No tag can have this name. */
function foreignPart(name: string): string {
  return `foreign ${name}`;
}

/** True for an element of svg or math whose content is parsed as HTML. */
function holdsHtml(name: string, attrs: Attributes): boolean {
  return name === 'annotation-xml'
    ? /^(?:text\/html|application\/xhtml\+xml)$/i.test(decodeReferences(attrs.encoding ?? '', 'literal'))
    : INTEGRATION_POINTS.includes(name);
}

/** True when nothing but white space, comments and an XML declaration comes before the content: no doctype. */
export function lacksDoctype(html: string): boolean {
  let at = 0;
  for (;;) {
    while (/[\s\uFEFF]/.test(html.charAt(at))) {
      at += 1;
    }
    const comment = html.startsWith('<!--', at);
    if (!comment && !html.startsWith('<?', at)) {
      return html.slice(at, at + 9).toLowerCase() !== '<!doctype';
    }
    // `<!-->` is a whole comment.
    const end = comment ? html.indexOf('-->', at + 2) : html.indexOf('>', at);
    if (end === -1) {
      return true;
    }
    at = end + (comment ? 3 : 1);
  }
}

export function isAriaHidden(attrs: Attributes): boolean {
  return decodeReferences(attrs['aria-hidden'] ?? '', 'literal').trim().toLowerCase() === 'true';
}

function isSkippedElement(name: string, attrs: Attributes): boolean {
  return (
    SKIPPED_ELEMENTS.has(name) ||
    isAriaHidden(attrs) ||
    // The gutter as a unit. Numeric spans outside it may be real code or data.
    (name === 'span' && (attrs.class ?? '').includes('line-numbers'))
  );
}

/**
 * The open elements of a range: implied end tags, stray closing tags and skipped
 * subtrees. Every tag costs O(1) amortised, because each frame is popped once and
 * lookups go through one index stack per name. Frames leave only through `closeTo`.
 */
export abstract class ElementStack<Frame extends OpenElement> {
  protected readonly frames: Frame[] = [];
  private readonly indexesByName = new Map<string, number[]>();
  /** Indexes of the open elements that stop a search, one stack per kind of search. */
  private readonly barriers: number[] = [];
  private readonly itemBarriers: number[] = [];
  private readonly impliedEndBarriers: number[] = [];
  /** Indexes of the open svg and math elements that hold HTML. */
  private readonly htmlHolders: number[] = [];
  /**
   * Indexes of the open elements that `</form>` does not end: hidden ones, and the elements
   * directly in a hidden form, each only when it has a closing tag of its own.
   */
  private readonly outliving: number[] = [];
  /** Index of the outermost form that waits for such an element to end, or -1. */
  private waitingForm = -1;
  /**
   * How many elements of a name an implied end tag ended inside a skipped one. Their closing
   * tags are still to come and must not end the skipped element: the first `</span>` in
   * `<span aria-hidden="true"><div><p><span><div></div></span></div>secret</span>`.
   */
  private readonly owed = new Map<string, number>();
  /** Index of the open element whose whole subtree is dropped, or -1. */
  private skipRoot = -1;

  constructor(
    private readonly skipLayout: boolean,
    private readonly facts: PageFacts
  ) {}

  protected abstract createFrame(name: string, start: number): Frame;
  protected abstract enter(frame: Frame, attrs: Attributes): void;
  /** `byOwnTag`: closed by its own closing tag, not by that of an ancestor, an implied one or the end. */
  protected abstract leave(frame: Frame, byOwnTag: boolean): void;
  protected abstract voidElement(name: string): void;

  /** True for an open element that `</form>` does not end. */
  protected isOutliving(index: number): boolean {
    return this.outliving.at(-1) === index;
  }

  protected get skipping(): boolean {
    return this.skipRoot !== -1;
  }

  /** Index of the skipped element that a closing tag still owed must not end, or -1. */
  protected skippedIndex(): number {
    return this.skipRoot;
  }

  open(name: string, attrs: Attributes, selfClosing: boolean, start: number): void {
    if (TABLE_PART_LEVEL.has(name) && this.inForeignContent()) {
      if (selfClosing) {
        return;
      }
      name = foreignPart(name);
    } else if (TABLE_PART_LEVEL.has(name)) {
      const scope = this.tableScope();
      // Outside a table all of them are ignored, inside a select only this one.
      if (scope === -1 || (name === 'colgroup' && this.nearestClosed('select') > scope)) {
        return;
      }
      this.closeTableParts(TABLE_PART_LEVEL.get(name)!, scope);
    } else {
      this.closeImplied(name);
    }

    if (isVoidElement(name)) {
      if (!this.skipping) {
        this.voidElement(name);
      }
      return;
    }
    // `/>` ends an element only in foreign content; browsers ignore it on HTML elements.
    if (selfClosing && isForeignRoot(name)) {
      return;
    }

    const frame = this.createFrame(name, start);
    const index = this.frames.push(frame) - 1;
    const indexes = this.indexesByName.get(name);
    if (indexes) {
      indexes.push(index);
    } else {
      this.indexesByName.set(name, [index]);
    }
    for (const barriers of this.barrierStacks(name)) {
      barriers.push(index);
    }
    if (holdsHtml(name, attrs)) {
      this.htmlHolders.push(index);
    }
    const inHiddenForm = index > 0 && this.outliving.at(-1) === index - 1 && this.frames[index - 1].name === 'form';
    if ((inHiddenForm || isAriaHidden(attrs)) && !this.facts.endless(start)) {
      this.outliving.push(index);
    }

    if (this.skipping) {
      return;
    }
    if (this.isSkipped(name, attrs)) {
      this.skipRoot = index;
    } else {
      this.enter(frame, attrs);
    }
  }

  close(name: string): void {
    const foreign = TABLE_PART_LEVEL.has(name) ? this.nearest(foreignPart(name)) : -1;
    if (foreign > Math.max(this.tableScope(), this.htmlHolders.at(-1) ?? -1)) {
      this.closeTo(foreign, true);
      return;
    }
    const index = this.nearest(name);
    const owed = this.owed.get(name) ?? 0;
    if (owed > 0 && index <= this.skippedIndex()) {
      this.owed.set(name, owed - 1);
      return;
    }
    // A closing tag reaches the barrier itself: `</object>` ends the innermost object.
    if (index === -1 || index < this.closingBarrier(name)) {
      return;
    }
    if (name === 'form' && (this.outliving.at(-1) ?? -1) > index) {
      // The parser takes only the form off its stack: what was opened in it stays open.
      this.frames[index].ended = true;
      this.indexesByName.get(name)!.pop();
      this.waitingForm = this.waitingForm === -1 ? index : Math.min(this.waitingForm, index);
    } else {
      this.closeTo(index, true);
    }
  }

  /** Ends the range: whatever is still open closes here. */
  finish(): void {
    this.closeTo(0);
  }

  protected openTable(): Frame | null {
    const index = this.nearest('table');
    return index === -1 ? null : this.frames[index];
  }

  protected isSkipped(name: string, attrs: Attributes): boolean {
    return isSkippedElement(name, attrs) || (this.skipLayout && LAYOUT_ELEMENTS.has(name));
  }

  private nearest(name: string): number {
    return this.indexesByName.get(name)?.at(-1) ?? -1;
  }

  /** Index of the innermost open element that a search for an open `name` does not pass. */
  private barrier(name: string): number {
    const extra = (EXTRA_BARRIERS.get(name) ?? []).map((barrier) => this.nearestClosed(barrier));
    return Math.max(this.barriers.at(-1) ?? -1, ...extra);
  }

  /** The same for an opener that is no HTML element directly in svg or math. */
  private foreignBarrier(name: string): number {
    return Math.max(this.barrier(name), this.nearestClosed('svg'), this.nearestClosed('math'));
  }

  /**
   * An unclosed button or svg that is left out would take the rest of the page with it, so it stops
   * no search. Nothing hidden around it can show: the skip root is the outermost element left out.
   */
  private nearestClosed(name: string): number {
    const index = this.nearest(name);
    return index !== -1 && index === this.skipRoot && this.facts.endless(this.frames[index].start) ? -1 : index;
  }

  /** Index of the innermost open element of a name that has a closing tag of its own, or -1. */
  private nearestWithEnd(name: string): number {
    const index = this.nearest(name);
    return index !== -1 && this.facts.endless(this.frames[index].start) ? -1 : index;
  }

  /** True where a `<td>` is an svg or math element instead of a part of the table around that. */
  private inForeignContent(): boolean {
    const root = Math.max(this.nearestClosed('svg'), this.nearestClosed('math'));
    return root > Math.max(this.tableScope(), this.htmlHolders.at(-1) ?? -1);
  }

  /** Index of the table or template that a row or cell belongs to, or -1. */
  private tableScope(): number {
    return Math.max(this.nearest('table'), this.nearest('template'));
  }

  private closingBarrier(name: string): number {
    if (name === 'template') {
      return -1;
    }
    if (name === 'table') {
      return this.nearest('template');
    }
    if (TABLE_PART_LEVEL.has(name)) {
      return this.tableScope();
    }
    if (isForeignRoot(name)) {
      // `<svg><desc>a</svg>` ends the svg.
      return this.tableScope();
    }
    const barrier = this.barrier(name);
    const isBlock = name === 'address' || name === 'div' || name === 'p';
    if (isBlock || (ITEM_BARRIERS.has(name) && !INTEGRATION_POINTS.includes(name))) {
      return barrier;
    }
    // `</span>` does not reach through a button or form. `</b>` does, but leaves a skipped one open.
    const control = Math.max(this.nearestWithEnd('button'), this.nearestWithEnd('form'));
    return FORMATTING_ELEMENTS.has(name) && control !== this.skippedIndex() ? barrier : Math.max(barrier, control);
  }

  private barrierStacks(name: string): number[][] {
    const stacks: number[][] = [];
    if (SCOPE_BARRIERS.has(name)) {
      stacks.push(this.barriers);
    }
    if (ITEM_BARRIERS.has(name)) {
      stacks.push(this.itemBarriers);
    }
    if (!IMPLIED_END_ELEMENTS.has(name)) {
      stacks.push(this.impliedEndBarriers);
    }
    return stacks;
  }

  private closeTo(index: number, byOwnTag = false): void {
    while (this.frames.length > index) {
      const frame = this.frames.pop()!;
      for (const barriers of this.barrierStacks(frame.name)) {
        barriers.pop();
      }
      for (const indexes of [this.indexesByName.get(frame.name)!, this.htmlHolders, this.outliving]) {
        if (indexes.at(-1) === this.frames.length) {
          indexes.pop();
        }
      }
      if (this.skipRoot === this.frames.length) {
        this.skipRoot = -1;
      } else if (!this.skipping) {
        this.leave(frame, frame.ended || (byOwnTag && this.frames.length === index));
      }
    }
    if (this.owed.size > 0 && this.skippedIndex() === -1) {
      this.owed.clear();
    }
    const form = this.waitingForm;
    if (form >= this.frames.length) {
      this.waitingForm = -1;
    } else if (form !== -1 && (this.outliving.at(-1) ?? -1) <= form) {
      this.waitingForm = -1;
      this.closeTo(form, true);
    }
  }

  /** A cell ends the previous cell, a row or section also the open row and cell, and each of them a caption or colgroup. */
  private closeTableParts(level: number, scope: number): void {
    let lowest = Number.POSITIVE_INFINITY;
    for (const [part, partLevel] of TABLE_PART_LEVEL) {
      const index = this.nearest(part);
      if ((partLevel >= level || part === 'caption' || part === 'colgroup') && index > scope) {
        lowest = Math.min(lowest, index);
      }
    }
    this.closeTo(lowest);
  }

  private closeImplied(name: string): void {
    // Without a doctype a hidden paragraph goes on after a table. For a visible one it makes no difference.
    if (PARAGRAPH_ENDERS.has(name) && !(name === 'table' && this.facts.quirks && this.skipping)) {
      this.closeImpliedElement('p', FOREIGN_BREAKOUTS.has(name) ? this.barrier('p') : this.foreignBarrier('p'));
    }
    if (name === 'li' || name === 'dt' || name === 'dd') {
      const nearest = this.itemBarriers.at(-1) ?? -1;
      const ended = this.frames[nearest]?.name;
      if (name === 'li' ? ended === 'li' : ended === 'dt' || ended === 'dd') {
        this.closeImpliedElement(ended, nearest - 1);
      }
    } else if (RUBY_PART_ENDS.has(name)) {
      if (this.nearest('ruby') > this.barrier('ruby')) {
        const floor = this.impliedEndBarriers.at(-1) ?? -1;
        RUBY_PART_ENDS.get(name)!.forEach((part) => this.closeImpliedElement(part, floor));
      }
    } else if (name === 'option' || name === 'optgroup') {
      const inSelect = this.nearest('select') > this.barrier('select');
      // Outside a select only the innermost open element ends.
      const floor = inSelect ? (this.impliedEndBarriers.at(-1) ?? -1) : this.frames.length - 2;
      this.closeImpliedElement('option', floor);
      if (name === 'optgroup' && inSelect) {
        this.closeImpliedElement('optgroup', floor);
      }
    } else if (name === 'a' || name === 'nobr') {
      const barrier = name === 'a' ? this.foreignBarrier(name) : this.barrier(name);
      this.closeImpliedElement(name, Math.max(barrier, this.nearestClosed('select')));
    } else if (name === 'button') {
      // Only a button without a closing tag of its own: the text around a nested pair stays out.
      const open = this.nearest('button');
      if (open > this.barrier(name) && open === this.skipRoot && this.facts.endless(this.frames[open].start)) {
        this.closeTo(open);
      }
    } else if (HEADINGS.includes(name)) {
      // Only a heading that is the innermost open element ends.
      const innermost = this.frames.at(-1)?.name ?? '';
      if (HEADINGS.includes(innermost)) {
        this.closeImpliedElement(innermost, this.frames.length - 2);
      }
    }
  }

  /**
   * An implied end tag ends a skipped element inside the closed one only when that has no
   * closing tag of its own. With `<p><i aria-hidden="true"><div>a</div>b</i>` the author said where
   * the hidden part ends, and ending it at the `<div>` would reveal the rest.
   */
  private closeImpliedElement(name: string, floor: number): void {
    const index = this.nearest(name);
    // With nothing open the floor of an option is below -1, the index of "not found".
    if (index !== -1 && index > floor && this.reachesThrough(index)) {
      if (index > this.skippedIndex() && this.skippedIndex() !== -1) {
        for (let i = index + 1; i < this.frames.length; i += 1) {
          const inner = this.frames[i].name;
          this.owed.set(inner, (this.owed.get(inner) ?? 0) + 1);
        }
      }
      this.closeTo(index);
    }
  }

  protected reachesThrough(index: number): boolean {
    return index >= this.skipRoot || this.facts.endless(this.frames[this.skipRoot].start);
  }
}

/**
 * Pre-pass over the page: which elements that a mirror may skip end without their own
 * closing tag. It nests as the renderer does, except that no implied end tag reaches
 * through such an element. So a closing tag counts only while its opener is still open:
 * the `</i>` after the list in `<ul><li><i aria-hidden="true">x<li>y</ul></i>` is stray.
 */
class EndlessFinder extends ElementStack<OpenElement> {
  readonly found = new Set<number>();
  /** Indexes of the open elements that may be skipped. */
  private readonly skippable: number[] = [];

  constructor() {
    super(false, { endless: () => false, quirks: false });
  }

  protected override skippedIndex(): number {
    return this.skippable.at(-1) ?? -1;
  }

  protected createFrame(name: string, start: number): OpenElement {
    return { name, start };
  }

  /** Nothing is skipped here: an element inside a skipped one may be reached after all. */
  protected override isSkipped(): boolean {
    return false;
  }

  protected override reachesThrough(index: number): boolean {
    return index > (this.skippable.at(-1) ?? -1);
  }

  protected enter(frame: OpenElement, attrs: Attributes): void {
    // An element directly in a hidden form may keep its content hidden after `</form>`.
    const parent = this.frames.at(-2);
    const inHiddenForm = parent?.name === 'form' && this.isOutliving(this.frames.length - 1);
    if (isSkippedElement(frame.name, attrs) || LAYOUT_ELEMENTS.has(frame.name) || inHiddenForm) {
      this.skippable.push(this.frames.length - 1);
    }
  }

  protected leave(frame: OpenElement, byOwnTag: boolean): void {
    if (this.skippable.at(-1) === this.frames.length) {
      this.skippable.pop();
      if (!byOwnTag) {
        this.found.add(frame.start);
      }
    }
  }

  protected voidElement(): void {}
}

/** Offsets of the skipped elements that no closing tag of their own ends. */
export function findEndless(html: string): Set<number> {
  const finder = new EndlessFinder();
  scanHtml(html, {
    text() {},
    open: (name, attrs, selfClosing, start) => finder.open(name, attrs, selfClosing, start),
    close: (name) => finder.close(name),
  });
  finder.finish();
  return finder.found;
}
