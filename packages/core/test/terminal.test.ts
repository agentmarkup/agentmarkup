import { afterEach, describe, expect, it, vi } from 'vitest';
import { printReport, sanitizeForTerminal, type ValidationResult } from '../src/index.js';
import { patchHeadersFile, patchMarkdownCanonicalHeaders } from '../src/generators/headers.js';

// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROLS = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/;
// eslint-disable-next-line no-control-regex -- the colour codes the report writes itself
const OWN_COLOURS = /\x1b\[(?:0|1|2|31|32|33)m/g;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('CORE-CTRL: control characters at the print boundary', () => {
  it.each([
    ['0000', '\\x00'],
    ['0007', '\\x07'],
    ['000a', '\\x0a'],
    ['000d', '\\x0d'],
    ['001b', '\\x1b'],
    ['007f', '\\x7f'],
    ['0085', '\\x85'],
    ['009b', '\\x9b'],
    ['009d', '\\x9d'],
    ...['2028', '2029', '202a', '202b', '202c', '202d', '202e', '2066', '2067', '2068', '2069'].map(
      (hex) => [hex, `\\u${hex}`]
    ),
  ])('CORE-CTRL: sanitizeForTerminal shows U+%s as %s', (hex, visible) => {
    const char = String.fromCharCode(parseInt(hex, 16));
    expect(sanitizeForTerminal(`a${char}[2Jb${char}`)).toBe(`a${visible}[2Jb${visible}`);
  });

  it('CORE-CTRL: sanitizeForTerminal keeps tab and printable text', () => {
    const printable = 'a\tb \\x1b "Măr" 日本語 \u00a0 \u{1f600} \u200b';
    expect(sanitizeForTerminal(printable)).toBe(printable);
  });

  it('CORE-CTRL: printReport shows control characters as text and leaves the results alone', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const validationResults: ValidationResult[] = [
      { severity: 'warning', message: 'link \x1b[2K\x1b[1A\rok\x07\u009b2K\u202e', path: '/sub\x1b[31m\ndir' },
      { severity: 'error', message: 'plain\tmessage', path: '/plain' },
    ];
    const before = structuredClone(validationResults);

    printReport({
      label: 'label\x1b]0;x\x07',
      llmsTxtEntries: 0,
      llmsTxtSections: 0,
      jsonLdPages: 0,
      crawlersConfigured: 0,
      validationResults,
    });

    const lines = log.mock.calls.map(([line]) => String(line).replace(OWN_COLOURS, ''));
    expect(lines.filter((line) => CONTROLS.test(line))).toEqual([]);
    expect(lines).toContain('  label\\x1b]0;x\\x07');
    expect(lines).toContain('  ⚠ /sub\\x1b[31m\\x0adir: link \\x1b[2K\\x1b[1A\\x0dok\\x07\\x9b2K\\u202e');
    expect(lines).toContain('  ✗ /plain: plain\tmessage');
    expect(validationResults).toEqual(before);
  });

  it('CORE-CTRL: a rejected _headers value is quoted as visible text in the error', () => {
    const messageOf = (action: () => unknown): string => {
      try {
        action();
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error('expected a rejection');
    };
    const path = messageOf(() =>
      patchMarkdownCanonicalHeaders(null, [
        { markdownPath: '/a\x1b[2K\nb.md', canonicalUrl: 'https://example.com/a' },
      ])
    );
    expect(path).toContain('"/a\\x1b[2K\\x0ab.md"');
    expect(path).not.toMatch(CONTROLS);
    const url = messageOf(() =>
      patchMarkdownCanonicalHeaders(null, [
        { markdownPath: '/a.md', canonicalUrl: 'not a url \u202e' },
      ])
    );
    expect(url).toContain('\\u202e');
    expect(url).not.toMatch(CONTROLS);
    const signal = messageOf(() => patchHeadersFile(null, { path: '/\x1b[2K*' }));
    expect(signal).toContain('"/\\x1b[2K*"');
  });
});

describe('printReport output', () => {
  const report = {
    llmsTxtEntries: 0,
    llmsTxtSections: 0,
    jsonLdPages: 0,
    crawlersConfigured: 0,
    contentSignalHeadersStatus: 'generated' as const,
    markdownCanonicalHeadersCount: 2,
    validationResults: [{ severity: 'error' as const, message: 'broken', path: '/a' }],
  };

  it.each([
    ['1', false],
    ['', true],
  ])('NO_COLOR=%j: colour codes present is %s', async (value, coloured) => {
    vi.stubEnv('NO_COLOR', value);
    vi.resetModules();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const fresh = await import('../src/validation/reporter.js');
    fresh.printReport(report);

    const output = log.mock.calls.map(([line]) => String(line)).join('\n');
    expect(output.includes('\x1b')).toBe(coloured);
    const plain = output.replace(OWN_COLOURS, '');
    expect(plain).toContain('✓ _headers updated with Content-Signal');
    expect(plain).toContain('✓ _headers updated with markdown canonicals (2 files)');
    expect(plain).toContain('✗ /a: broken');
  });
});
