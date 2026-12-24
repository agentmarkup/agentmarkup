// PERF-01: one audit() call has a wall-clock budget for all its requests, and one
// safeFetch() call has a single timeout for all its hops. Time is faked and every
// "never settles" case checks a settled value, so a regression fails instead of hanging.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { audit, type AuditReport } from '../src/audit.js';
import { run } from '../src/cli.js';
import { safeFetch, type FetchResult, type HostResolver } from '../src/net.js';
import { renderText } from '../src/report.js';

const FETCHED_AT = '2026-07-02T00:00:00.000Z';
const HTML = `<html><head><title>Example</title></head><body><main>${'Server-rendered text about the product. '.repeat(20)}</main></body></html>`;

const page = (url: string): FetchResult => ({
  requestedUrl: url,
  finalUrl: url,
  status: 200,
  ok: true,
  headers: {},
  body: HTML,
  bodyBytes: HTML.length,
  redirects: 0,
  blocked: false,
});
const never = <T>() => new Promise<T>(() => {});
const resolveHost: HostResolver = async () => [{ address: '93.184.216.34', family: 4 }];

/** The value a promise has settled with so far, readable without awaiting it. */
function watch<T>(promise: Promise<T>): { value?: T; error?: unknown } {
  const seen: { value?: T; error?: unknown } = {};
  promise.then(
    (value) => { seen.value = value; },
    (error) => { seen.error = error; }
  );
  return seen;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PERF-01 audit() run deadline', () => {
  it('PERF-01 audit() returns at deadlineMs when the injected fetch never settles', async () => {
    const fetchImpl = vi.fn(() => never<FetchResult>());
    const seen = watch(
      audit('https://example.com', { fetchImpl, deadlineMs: 1000, fetchedAt: FETCHED_AT })
    );
    await vi.advanceTimersByTimeAsync(999);
    expect(seen.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.value).toMatchObject({ deadlineExceeded: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const failed = seen.value?.findings.find((f) => f.code === 'crawler.control-failed');
    expect(failed?.evidence).toContain('deadline-exceeded');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('PERF-01 audit() has a deadline without the option', async () => {
    const fetchImpl = () => never<FetchResult>();
    const seen = watch(audit('https://example.com', { fetchImpl, fetchedAt: FETCHED_AT }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen.value).toMatchObject({ deadlineExceeded: true });
  });

  it('PERF-01 the deadline is shared by all requests', async () => {
    const fetchImpl = vi.fn(
      (url: string) =>
        new Promise<FetchResult>((resolve) => setTimeout(() => resolve(page(url)), 400))
    );
    const seen = watch(
      audit('https://example.com', { fetchImpl, deadlineMs: 1000, fetchedAt: FETCHED_AT })
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen.value).toMatchObject({ deadlineExceeded: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('PERF-01 a run inside the deadline is unchanged', async () => {
    const fetchImpl = vi.fn(async (url: string) => page(url));
    const plain = await audit('https://example.com', { fetchImpl, fetchedAt: FETCHED_AT });
    const calls = fetchImpl.mock.calls.length;
    // Above the setTimeout limit, which would otherwise fire at once.
    for (const deadlineMs of [60_000, 1e12]) {
      const report = await audit('https://example.com', { fetchImpl, deadlineMs, fetchedAt: FETCHED_AT });
      expect('deadlineExceeded' in report).toBe(false);
      expect(report).toEqual(plain);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(calls * 3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('PERF-01 a rejected fetch still rejects audit() and leaves no timer', async () => {
    const fetchImpl = async () => { throw new Error('boom'); };
    await expect(audit('https://example.com', { fetchImpl, fetchedAt: FETCHED_AT })).rejects.toThrow('boom');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, -1, NaN, Infinity])('PERF-01 invalid deadlineMs is refused (%s)', async (deadlineMs) => {
    const fetchImpl = vi.fn(async (url: string) => page(url));
    await expect(
      audit('https://example.com', { fetchImpl, deadlineMs, fetchedAt: FETCHED_AT })
    ).rejects.toThrow(RangeError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('PERF-01 safeFetch timeout and outer signal', () => {
  it('PERF-01 safeFetch shares one timeout across redirect hops', async () => {
    let hop = 0;
    const fetchSpy = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          setTimeout(
            () => resolve(new Response(null, { status: 302, headers: { location: `/${(hop += 1)}` } })),
            40
          );
        })
    );
    vi.stubGlobal('fetch', fetchSpy);
    const seen = watch(safeFetch('https://pub.example/', { userAgent: 'x', timeoutMs: 100, resolveHost }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen.value).toMatchObject({ status: null, error: 'timeout' });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('PERF-01 safeFetch covers the body read of a transport that ignores abort', async () => {
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({ pull: () => never<void>() })));
    const seen = watch(safeFetch('https://pub.example/', { userAgent: 'x', timeoutMs: 100, resolveHost }));
    await vi.advanceTimersByTimeAsync(100);
    expect(seen.value).toMatchObject({ error: 'timeout' });
  });

  it('PERF-01 safeFetch honours an outer signal', async () => {
    const fetchSpy = vi.fn(() => never<Response>());
    vi.stubGlobal('fetch', fetchSpy);
    const resolver = vi.fn(resolveHost);

    const aborted = watch(
      safeFetch('https://pub.example/', { userAgent: 'x', resolveHost: resolver, signal: AbortSignal.abort() })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(aborted.value).toMatchObject({ status: null, error: 'deadline-exceeded' });
    expect(resolver).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    const outer = new AbortController();
    const pending = watch(
      safeFetch('https://pub.example/', { userAgent: 'x', resolveHost: resolver, signal: outer.signal })
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(pending.value).toBeUndefined();
    outer.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(pending.value).toMatchObject({ status: null, error: 'deadline-exceeded' });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('PERF-01 command line and text report', () => {
  const capture = () => {
    const text = { out: '', err: '' };
    const ctx = {
      version: '9.9.9',
      now: () => FETCHED_AT,
      stdout: (t: string) => { text.out += t; },
      stderr: (t: string) => { text.err += t; },
    };
    return { text, ctx };
  };

  it.each(['soon', '0', '-5', 'Infinity'])('PERF-01 invalid --deadline exits 2 before fetching (%s)', async (value) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { text, ctx } = capture();
    expect(await run([`--deadline=${value}`, 'https://example.com'], ctx)).toBe(2);
    expect(text.err).toContain('--deadline expects a positive number of milliseconds');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('PERF-01 --deadline ends a run against a server that never answers', async () => {
    vi.stubGlobal('fetch', () => never<Response>());
    const { text, ctx } = capture();
    const seen = watch(run(['--deadline', '1000', 'https://example.com'], ctx));
    await vi.advanceTimersByTimeAsync(1000);
    // As before for a page that cannot be reached: a warning, not an error.
    expect(seen.value).toBe(0);
    expect(text.out).toContain('run deadline reached');
  });

  it('PERF-01 renderText marks a cut run', () => {
    const report: AuditReport = {
      url: 'https://example.com',
      finalUrl: 'https://example.com',
      fetchedAt: FETCHED_AT,
      findings: [],
      summary: { pass: 0, warn: 0, error: 0, checks: 0, passed: 0, worst: 'pass' },
    };
    expect(renderText(report)).not.toContain('run deadline reached');
    expect(renderText({ ...report, deadlineExceeded: true })).toContain('run deadline reached');
  });
});
