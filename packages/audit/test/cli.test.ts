import { describe, it, expect, vi } from 'vitest';
import { run } from '../src/cli.js';

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    ctx: {
      version: '9.9.9',
      now: () => '2026-07-02T00:00:00.000Z',
      stdout: (t: string) => out.push(t),
      stderr: (t: string) => err.push(t),
    },
  };
}

describe('cli argument handling', () => {
  it('prints help and exits 0', async () => {
    const c = capture();
    const code = await run(['--help'], c.ctx);
    expect(code).toBe(0);
    expect(c.out.join('')).toContain('Usage:');
  });

  it('prints version and exits 0', async () => {
    const c = capture();
    const code = await run(['--version'], c.ctx);
    expect(code).toBe(0);
    expect(c.out.join('')).toContain('9.9.9');
  });

  it('errors (exit 2) when no url is given', async () => {
    const c = capture();
    const code = await run([], c.ctx);
    expect(code).toBe(2);
    expect(c.err.join('')).toContain('missing <url>');
  });

  it('rejects a non-numeric --timeout (exit 2)', async () => {
    const c = capture();
    const code = await run(['--timeout', 'soon', 'https://example.com'], c.ctx);
    expect(code).toBe(2);
    expect(c.err.join('')).toContain('--timeout');
  });

  it.each([
    ['not a url'],
    ['not a url', '--score'],
    ['ftp://example.com'],
    ['https://localhost/'],
    ['http://localhost./'],
    ['http://printer.local./'],
    ['https://user:pass@example.com/'],
    ['example.com', 'other.example.com'],
    ['example.com', '--typo'],
    ['example.com', '--timeout=oops'],
  ])('rejects invalid arguments before fetching (%j)', async (...args) => {
    const c = capture();
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
    try {
      expect(await run(args, c.ctx)).toBe(2);
      expect(fetch).not.toHaveBeenCalled();
      expect(c.out).toHaveLength(0);
      expect(c.err.join('')).toContain('agentmarkup-audit:');
    } finally {
      fetch.mockRestore();
    }
  });

  it('audits the requested path and fails on a missing page even when the root works', async () => {
    const c = capture();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const { pathname } = new URL(String(input));
      return pathname === '/' ? new Response('<html>Home</html>') : new Response('', { status: 404 });
    });
    try {
      expect(await run(['example.com/missing', '--timeout=15000', '--json'], c.ctx)).toBe(1);
      const report = JSON.parse(c.out.join(''));
      expect(report.url).toBe('https://example.com/missing');
      expect(report.findings).toContainEqual(
        expect.objectContaining({ code: 'crawler.control-failed', level: 'error' })
      );
    } finally {
      fetch.mockRestore();
    }
  });
});
