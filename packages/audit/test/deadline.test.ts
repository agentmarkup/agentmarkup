// PERF-01: one audit() call has a wall-clock budget for all its requests, and one
// safeFetch() call has a single timeout for all its hops. Time is faked and every
// "never settles" case checks a settled value, so a regression fails instead of hanging.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { audit, type AuditReport } from '../src/audit.js';
import { run } from '../src/cli.js';
import { createHostGate, fetchResource } from '../src/collect.js';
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

  // A-CANCEL: a body whose cancel() never settles must not outlive the timeout.
  it.each<[string, () => Response, boolean]>([
    [
      'a redirect answer',
      () => new Response(new ReadableStream({ cancel: () => never<void>() }), { status: 302, headers: { location: '/next' } }),
      true,
    ],
    ['an answer whose body is not read', () => new Response(new ReadableStream({ cancel: () => never<void>() })), false],
  ])('A-CANCEL safeFetch times out when cancelling the body of %s never settles', async (_label, answer, readBody) => {
    const fetchSpy = vi.fn(async () => answer());
    vi.stubGlobal('fetch', fetchSpy);
    const seen = watch(
      safeFetch('https://pub.example/', { userAgent: 'x', timeoutMs: 100, readBody, resolveHost })
    );
    await vi.advanceTimersByTimeAsync(99);
    expect(seen.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.value).toMatchObject({ error: 'timeout' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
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

// R-CANCEL-COLLECT: the collector waits on the body too. Its default transport is the
// global fetch, so a body whose cancel() or read never settles must end with the timeout.
describe('R-CANCEL-COLLECT fetchResource waits on a response body', () => {
  const stuckCancel = () => new ReadableStream({ cancel: () => never<void>() });
  const redirect = (location?: string) => () =>
    new Response(stuckCancel(), { status: 302, headers: location ? { location } : {} });

  it.each<[string, () => Response, number | undefined]>([
    ['a redirect that is followed', redirect('/next'), undefined],
    ['a redirect that is the answer', redirect('/next'), 0],
    ['a redirect without a Location', redirect(), undefined],
    ['a redirect to a refused URL', redirect('http://localhost/'), undefined],
  ])('R-CANCEL-COLLECT times out when cancelling the body of %s never settles', async (_label, answer, maxRedirects) => {
    const fetchImpl = vi.fn(async () => answer());
    const seen = watch(
      fetchResource('https://pub.example/', { perFetchMs: 100, deadlineMs: 1000, minGapMs: 0, resolveHost, fetchImpl, maxRedirects })
    );
    await vi.advanceTimersByTimeAsync(99);
    expect(seen.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.value).toBeDefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('R-CANCEL-COLLECT a followed redirect whose body cannot be cancelled reports a timeout', async () => {
    const seen = watch(
      fetchResource('https://pub.example/', {
        perFetchMs: 100, deadlineMs: 1000, minGapMs: 0, resolveHost, fetchImpl: async () => redirect('/next')(),
      })
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(seen.value).toMatchObject({ status: 0, error: 'Request timed out.' });
  });

  it('R-CANCEL-COLLECT a body whose read never settles times out and keeps the status', async () => {
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream({ pull: () => never<void>() }), { status: 200 }));
    const seen = watch(
      fetchResource('https://pub.example/', { perFetchMs: 100, deadlineMs: 1000, minGapMs: 0, resolveHost, fetchImpl })
    );
    await vi.advanceTimersByTimeAsync(99);
    expect(seen.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.value).toMatchObject({ status: 200, body: null, error: 'Request timed out.' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('R-CANCEL-COLLECT audit() with score returns when the global fetch never settles a body cancel', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => redirect('/next')()));
    const seen = watch(
      audit('https://pub.example/', {
        fetchedAt: FETCHED_AT, deadlineMs: 2000, timeoutMs: 100, score: true, resolveHost, collect: { minGapMs: 0 },
      })
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen.value?.score).toMatchObject({ analysisStatus: 'blocked' });
    expect(vi.getTimerCount()).toBe(0);
  });
});

// A-TIMER: Node fires a timer after 1 ms when its delay is above 2^31-1 ms, so an
// unclamped "--timeout 3000000000" would act like "--timeout 1". Real timers: the
// overflow is Node's behaviour, and the stubs answer after 50 real milliseconds.
describe('A-TIMER delays above the setTimeout limit', () => {
  const OVER_LIMIT_MS = 2 ** 31;
  const after50ms = <T>(value: () => T | Promise<T>) =>
    new Promise<T>((resolve) => setTimeout(() => resolve(value()), 50));

  beforeEach(() => {
    vi.useRealTimers();
  });

  it('A-TIMER safeFetch with timeoutMs 2**31 waits for a transport that answers after 50 ms', async () => {
    vi.stubGlobal('fetch', () => after50ms(() => new Response('late but fine')));
    const result = await safeFetch('https://pub.example/', { userAgent: 'x', timeoutMs: OVER_LIMIT_MS, resolveHost });
    expect(result).toMatchObject({ status: 200, body: 'late but fine' });
    expect(result.error).toBeUndefined();
  });

  it.each<[string, boolean, boolean]>([
    ['a lookup that takes 50 ms', true, false],
    ['a transport that answers after 50 ms', false, true],
  ])('A-TIMER fetchResource with limits of 2**31 ms waits for %s', async (_label, slowLookup, slowFetch) => {
    const answer = () => new Response('late but fine', { headers: { 'content-type': 'text/plain' } });
    const resource = await fetchResource('https://pub.example/', {
      perFetchMs: OVER_LIMIT_MS,
      deadlineMs: OVER_LIMIT_MS,
      minGapMs: 0,
      resolveHost: (hostname) => (slowLookup ? after50ms(() => resolveHost(hostname)) : resolveHost(hostname)),
      fetchImpl: (_url, init) =>
        new Promise<Response>((resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          void (slowFetch ? after50ms(answer) : Promise.resolve(answer())).then(resolve);
        }),
    });
    expect(resource).toMatchObject({ status: 200, body: 'late but fine' });
    expect(resource.error).toBeUndefined();
  });

  // The run deadline is the one clamped timer the cases above do not reach.
  it('A-TIMER audit() with deadlineMs 2**31 waits for a fetch that answers after 50 ms', async () => {
    const report = await audit('https://pub.example/', {
      fetchedAt: FETCHED_AT,
      deadlineMs: OVER_LIMIT_MS,
      fetchImpl: (url) => after50ms(() => page(url)),
    });
    expect(report.deadlineExceeded).toBeUndefined();
    expect(report.findings.map((finding) => finding.evidence ?? '').join('\n')).not.toContain('deadline-exceeded');
  });

  it('A-TIMER a host gap above the limit is not cut to 1 ms', async () => {
    // Fake timers copy the overflow, and leave no 24-day timer behind.
    vi.useFakeTimers();
    const gate = createHostGate(OVER_LIMIT_MS);
    await gate.wait('pub.example');
    const second = watch(gate.wait('pub.example'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(second.value).toBeUndefined();
  });
});
