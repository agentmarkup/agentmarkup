// SEC-02: every request, on every redirect hop, is refused when the host name
// resolves to an address that is not public. No test here uses the network: the
// resolver is injected (or stubbed by helpers/dns-stub.setup.ts) and fetch is a spy.
import { lookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST_REFUSAL_ERRORS, evaluateSiteChecks, scoreChecks } from '@agentmarkup/core/score';
import { audit } from '../src/audit.js';
import { run } from '../src/cli.js';
import {
  HOST_REFUSAL_REASONS,
  collectSiteEvidence,
  fetchResource,
  normalizeTargetUrl,
  type FetchBudget,
} from '../src/collect.js';
import { discoverAgencyClients } from '../src/discover-clients.js';
import {
  isBlockedAddress,
  isBlockedHostname,
  isFetchableUrl,
  safeFetch,
  type HostResolver,
} from '../src/net.js';
import { renderScoreLines } from '../src/report.js';

const PUBLIC = [{ address: '93.184.216.34', family: 4 }];
const LOOPBACK = [{ address: '127.0.0.1', family: 4 }];
const ADDRESS_ERROR = 'Host name resolves to a non-public address.';

const resolver = (answer: (hostname: string, call: number) => unknown) => {
  let calls = 0;
  return vi.fn(async (hostname: string) => answer(hostname, (calls += 1))) as unknown as HostResolver;
};
const redirectTo = (location: string) => new Response(null, { status: 302, headers: { location } });

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response('SECRET', { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
  vi.mocked(lookup).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('SEC-02 text and address rules', () => {
  it('SEC-02 hostname check ignores trailing dots and case', () => {
    for (const host of [
      'localhost.', 'LOCALHOST.', 'localhost..', 'foo.localhost.', 'printer.local.',
      'metadata.google.internal', 'x.internal.', 'router.home.arpa', 'home.arpa', '.', '',
    ]) {
      expect(isBlockedHostname(host), host).toBe(true);
    }
    for (const host of ['localhost.', 'LOCALHOST.', 'foo.localhost.', 'printer.local.', 'x.internal.']) {
      expect(isFetchableUrl(new URL(`http://${host}/`)), host).toBe(false);
    }
    for (const host of ['internal.example.com', 'mylocal', 'notlocalhost', 'example.com.']) {
      expect(isBlockedHostname(host), host).toBe(false);
    }
  });

  it('SEC-02 special ranges are refused and their neighbours are not', () => {
    const blocked = [
      '[::ffff:0:7f00:1]', '[64:ff9b::7f00:1]', '[64:ff9b::a00:1]', '[64:ff9b:1::1]',
      '[2002:7f00:1::]', '[2001:db8::1]', '[2001::1]', '[3fff::1]', '[100::1]', '[ff02::1]',
      '[::8.8.8.8]', '[4000::1]',
      '192.0.0.8', '192.0.2.1', '192.88.99.1', '198.18.0.1', '198.19.255.255', '198.51.100.7',
      '203.0.113.9', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    ];
    const allowed = [
      '[::ffff:8.8.8.8]', '[64:ff9b::808:808]', '[2606:4700::1]', '[2a00:1450:4001::1]',
      '[2001:200::1]', '[3fff:1000::1]',
      '223.255.255.255', '192.0.1.1', '198.17.255.255', '198.20.0.1',
    ];
    for (const host of blocked) expect(isFetchableUrl(new URL(`http://${host}/`)), host).toBe(false);
    for (const host of allowed) expect(isFetchableUrl(new URL(`http://${host}/`)), host).toBe(true);
  });

  it('SEC-02 isBlockedAddress fails closed on resolver output forms', () => {
    for (const address of [
      '127.0.0.1', '::1', '::', '::ffff:127.0.0.1', '::127.0.0.1', 'fe80::1%lo0', 'FE80::1',
      'fd00::1', '64:ff9b::127.0.0.1', '', ' ', 'not-an-ip', '127.1', '2130706433', '1.2.3.4.5',
      '[::1]', '8.8.8.8%eth0', '2606:4700::1]/x', undefined, null, 134744072,
    ]) {
      expect(isBlockedAddress(address as string), String(address)).toBe(true);
    }
    for (const address of [
      '93.184.216.34', '2606:4700::1', '::ffff:8.8.8.8', '64:ff9b::8.8.8.8', '2A00:1450:4001::1',
    ]) {
      expect(isBlockedAddress(address), address).toBe(false);
    }
  });

  it('SEC-02 normalizeTargetUrl refuses trailing-dot local names', () => {
    for (const url of ['http://localhost./', 'http://printer.local./', 'http://[2001:db8::1]/']) {
      expect(() => normalizeTargetUrl(url), url).toThrow('Enter a public');
    }
  });
});

describe('SEC-02 safeFetch', () => {
  const ua = { userAgent: 'test' };

  it('SEC-02 safeFetch refuses a public name that resolves to loopback', async () => {
    const resolveHost = resolver(() => LOOPBACK);
    const url = 'http://public-name.example/d';
    expect(await safeFetch(url, { ...ua, resolveHost })).toMatchObject({
      requestedUrl: url, finalUrl: url, status: null, body: null,
      blocked: true, error: 'host-resolves-to-non-public-address',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(resolveHost).toHaveBeenCalledTimes(1);
    expect(resolveHost).toHaveBeenCalledWith('public-name.example');
  });

  it.each([
    ['private address last', [...PUBLIC, ...LOOPBACK]],
    ['IPv6 loopback', [{ address: '::1', family: 6 }]],
    ['IPv4-mapped private', [{ address: '::ffff:10.0.0.5', family: 6 }]],
    ['link-local with a zone', [{ address: 'fe80::1%en0', family: 6 }]],
    ['IPv4-compatible loopback', [{ address: '::127.0.0.1', family: 6 }]],
    ['cloud metadata', [{ address: '169.254.169.254', family: 4 }]],
    ['unparseable', [{ address: 'x', family: 4 }]],
    ['entry without an address', [{}]],
    ['null entry', [null]],
  ])('SEC-02 safeFetch refuses when any resolved address is private or unparseable (%s)', async (_label, answer) => {
    const result = await safeFetch('https://pub.example/', { ...ua, resolveHost: resolver(() => answer) });
    expect(result).toMatchObject({ blocked: true, error: 'host-resolves-to-non-public-address' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('SEC-02 safeFetch checks every redirect hop, also back to the same host', async () => {
    const other = resolver((host) =>
      host === 'pub.example' ? PUBLIC : [{ address: '10.0.0.5', family: 4 }]
    );
    fetchSpy.mockImplementationOnce(async () => redirectTo('http://rebind.example/secret'));
    expect(await safeFetch('https://pub.example/robots.txt', { ...ua, resolveHost: other })).toMatchObject({
      finalUrl: 'http://rebind.example/secret', status: 302, redirects: 0,
      headers: { location: 'http://rebind.example/secret' },
      blocked: true, error: 'host-resolves-to-non-public-address',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(2);

    fetchSpy.mockClear();
    const same = resolver((_host, call) => (call === 1 ? PUBLIC : LOOPBACK));
    fetchSpy.mockImplementationOnce(async () => redirectTo('/again'));
    expect(await safeFetch('https://pub.example/', { ...ua, resolveHost: same })).toMatchObject({
      finalUrl: 'https://pub.example/again', status: 302, redirects: 0, blocked: true,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(same).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['ENOTFOUND', () => { throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' }); }],
    ['a plain error', () => { throw new Error('nope'); }],
    ['an empty list', () => []],
    ['undefined', () => undefined],
  ])('SEC-02 safeFetch fails closed on resolver errors (%s)', async (_label, answer) => {
    const result = await safeFetch('https://pub.example/', { ...ua, resolveHost: resolver(answer) });
    expect(result).toMatchObject({ status: null, blocked: false, error: 'network-error' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('SEC-02 a resolver that throws synchronously is a resolver error', async () => {
    const resolveHost = (() => { throw new Error('sync'); }) as unknown as HostResolver;
    const result = await safeFetch('https://pub.example/', { ...ua, resolveHost });
    expect(result).toMatchObject({ blocked: false, error: 'network-error' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('SEC-02 a resolver that never settles ends in a timeout without a request', async () => {
    vi.useFakeTimers();
    const pending = safeFetch('https://pub.example/', {
      ...ua, timeoutMs: 100, resolveHost: () => new Promise(() => {}),
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toMatchObject({ status: null, error: 'timeout' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('SEC-02 literal addresses are judged by text and never resolved', async () => {
    const resolveHost = resolver(() => LOOPBACK);
    expect(await safeFetch('http://93.184.216.34/', { ...ua, resolveHost })).toMatchObject({ status: 200 });
    expect(await safeFetch('http://[2606:4700::1]/', { ...ua, resolveHost })).toMatchObject({ status: 200 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    for (const url of ['http://127.0.0.1/', 'http://[::ffff:127.0.0.1]/']) {
      expect(await safeFetch(url, { ...ua, resolveHost })).toMatchObject({ blocked: true });
    }
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(resolveHost).not.toHaveBeenCalled();
  });

  it('SEC-02 the resolver receives the URL hostname verbatim', async () => {
    const resolveHost = resolver(() => PUBLIC);
    await safeFetch('https://Example.COM./x', { ...ua, resolveHost });
    expect(resolveHost).toHaveBeenCalledWith('example.com.');
    expect(fetchSpy.mock.calls[0][0]).toBe('https://example.com./x');
  });

  it('SEC-02 the default resolver is the system lookup with all addresses', async () => {
    expect(await safeFetch('http://rebind.test/', ua)).toMatchObject({ blocked: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledWith('rebind.test', { all: true });
  });

  it('SEC-02 audit passes resolveHost to every probe and to the score collector', async () => {
    const report = await audit('https://pub.example/', {
      fetchedAt: '2026-12-24T00:00:00.000Z',
      resolveHost: resolver(() => LOOPBACK),
      score: true,
      collect: { minGapMs: 0 },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(report.score?.analysisStatus).toBe('blocked');
  });
});

describe('SEC-02 collector', () => {
  const newBudget = (): FetchBudget => ({ fetches: 0, maxFetches: 30 });

  it('SEC-02 fetchResource resolves before each request and counts no refused hop', async () => {
    const run = (resolveHost: HostResolver, budget: FetchBudget) =>
      fetchResource('https://pub.example/', { minGapMs: 0, perFetchMs: 200, budget, resolveHost });

    let budget = newBudget();
    const refused = await run(resolver(() => LOOPBACK), budget);
    expect(refused).toMatchObject({ status: 0, error: ADDRESS_ERROR, outcome: 'unverified' });
    expect(refused).not.toHaveProperty('skipped');
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(budget.fetches).toBe(0);

    budget = newBudget();
    fetchSpy.mockImplementationOnce(async () => redirectTo('http://inside.example/secret'));
    expect(
      await run(resolver((host) => (host === 'pub.example' ? PUBLIC : LOOPBACK)), budget)
    ).toMatchObject({ status: 0, error: ADDRESS_ERROR });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(budget.fetches).toBe(1);

    fetchSpy.mockClear();
    budget = newBudget();
    expect(await run(resolver(() => { throw new Error('ENOTFOUND'); }), budget)).toMatchObject({
      status: 0, error: 'Host name could not be resolved.',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(budget.fetches).toBe(0);

    vi.useFakeTimers();
    const pending = run(() => new Promise(() => {}), newBudget());
    await vi.advanceTimersByTimeAsync(200);
    expect(await pending).toMatchObject({ status: 0, error: 'Request timed out.' });
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it('SEC-02 concurrent resources cannot pass the request budget while they resolve', async () => {
    const budget: FetchBudget = { fetches: 0, maxFetches: 1 };
    const options = { minGapMs: 0, budget, resolveHost: resolver(() => PUBLIC) };
    await Promise.all(
      ['/a', '/b', '/c'].map((path) => fetchResource(`https://pub.example${path}`, options))
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(budget.fetches).toBe(1);
  });

  it.each<[string, () => unknown, string]>([
    ['a dead domain', () => { throw new Error('ENOTFOUND'); }, 'Host name could not be resolved'],
    ['a private address', () => [{ address: '10.1.2.3', family: 4 }], 'Host name resolves to a non-public address'],
    ['a lookup without an answer', () => new Promise(() => {}), 'Request timed out'],
  ])('SEC-02 direct collector users see the real reason, not a spent budget: %s', async (_name, answer, reason) => {
    const evidence = await collectSiteEvidence('https://pub.example/', {
      minGapMs: 0, perFetchMs: 50, resolveHost: resolver(answer),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    const report = scoreChecks(evaluateSiteChecks(evidence));
    expect(report).toMatchObject({ analysisStatus: 'blocked', blockedReason: expect.stringContaining(reason) });
    expect(JSON.stringify(report)).not.toContain('budget exhausted');
  });

  it('SEC-02 a lookup cut by the run deadline is still a skipped fetch', async () => {
    const result = await fetchResource('https://pub.example/', {
      minGapMs: 0, perFetchMs: 500, deadlineMs: 50, resolveHost: () => new Promise(() => {}),
    });
    expect(result).toMatchObject({ error: 'Checker time budget exhausted.', skipped: true });
  });

  it('SEC-02 the same when the timer fires before the clock shows the deadline as passed', async () => {
    // A clock that stands still: the run deadline never reads as passed, as when a timer fires a millisecond early.
    const result = await fetchResource('https://pub.example/', {
      minGapMs: 0, perFetchMs: 500, deadlineMs: 50, now: () => 1_000, resolveHost: () => new Promise(() => {}),
    });
    expect(result).toMatchObject({ error: 'Checker time budget exhausted.', skipped: true });
  });

  it('SEC-02 collectSiteEvidence and discoverAgencyClients pass resolveHost down', async () => {
    const fetchImpl = vi.fn(async () => new Response('SECRET'));
    const options = { fetchImpl, minGapMs: 0, resolveHost: resolver(() => LOOPBACK) };

    const evidence = await collectSiteEvidence('https://pub.example/', options);
    expect(evidence.homepage.error).toBe(ADDRESS_ERROR);
    expect(evidence.fetchSummary.fetches).toBe(0);

    const discovery = await discoverAgencyClients(
      {
        agencyDomain: 'pub.example',
        homepageUrl: 'https://pub.example/',
        homepageHtml: '<a href="/portfolio/">Portfolio</a><a href="https://client.example/">Client</a>',
        homepageStatus: 200,
      },
      options
    );
    expect(discovery.fetches).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('SEC-02 a refused host is reported as such', () => {
  const cli = async (args: string[], answer: () => unknown) => {
    vi.mocked(lookup).mockImplementation((async () => answer()) as never);
    let out = '';
    const code = await run(['https://pub.example/', '--score', ...args], {
      version: '0', now: () => 'x', stdout: (chunk) => (out += chunk), collect: { minGapMs: 0 },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    return { code, out };
  };
  const original = vi.mocked(lookup).getMockImplementation();
  afterEach(() => {
    vi.mocked(lookup).mockImplementation(original!);
  });

  it.each(['198.18.0.37', '192.0.0.8', '10.0.0.5'])(
    'SEC-02 the CLI names the non-public address as the reason, not time or budget (%s)',
    async (address) => {
      const answer = () => [{ address, family: 4 }];
      const text = await cli([], answer);
      expect(text.code).toBe(1);
      expect(text.out).toContain('The host name pub.example resolves to an address that is not on the public internet');
      expect(text.out).toContain('not available - homepage not read: its host name, or the one it redirects to, resolves to a non-public address');
      expect(text.out).not.toMatch(/re-run|budget exhausted|in time/);

      const json = await cli(['--json'], answer);
      expect(json.code).toBe(1);
      expect(json.out).not.toMatch(/budget exhausted|in time/);
      expect(JSON.parse(json.out).score).toMatchObject({
        analysisStatus: 'blocked',
        blockedReason: 'homepage not read: its host name, or the one it redirects to, resolves to a non-public address',
      });
    }
  );

  it('SEC-02 the score names an unresolved host name', async () => {
    const { code, out } = await cli([], () => { throw new Error('ENOTFOUND'); });
    expect(code).toBe(0);
    expect(out).toContain('not available - homepage not read: its host name, or the one it redirects to, could not be resolved');
  });

  // A-REFUSED: without audit(), core words the reason itself; the text report must still name it.
  it.each<[string, HostResolver, string, string]>([
    [
      'a non-public address',
      async () => [{ address: '10.0.0.5', family: 4 }],
      'homepage not fetched (Host name resolves to a non-public address)',
      'homepage not read: its host name, or the one it redirects to, resolves to a non-public address',
    ],
    [
      'an unresolvable host',
      async () => { throw new Error('ENOTFOUND'); },
      'homepage not fetched (Host name could not be resolved)',
      'homepage not read: its host name, or the one it redirects to, could not be resolved',
    ],
  ])(
    'A-REFUSED collectSiteEvidence, evaluateSiteChecks, scoreChecks: the score block names %s',
    async (_label, resolveHost, coreReason, shown) => {
      const evidence = await collectSiteEvidence('https://pub.example/', { resolveHost, minGapMs: 0 });
      const score = scoreChecks(evaluateSiteChecks(evidence));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(score).toMatchObject({ analysisStatus: 'blocked', blockedReason: coreReason });
      const text = renderScoreLines(score).join('\n');
      expect(text).toContain(`not available - ${shown}`);
      expect(text).not.toMatch(/re-run|budget exhausted|in time/);
    }
  );

  // R-REFUSED-THIRD: a refusal the audit has no wording for falls back to "could not reach the site in time; re-run".
  it('R-REFUSED-THIRD every refusal core lists has a reason here', () => {
    expect([...HOST_REFUSAL_REASONS.keys()].sort()).toEqual([...HOST_REFUSAL_ERRORS].sort());
  });

  const BLOCKED_SHOWN = 'homepage not read: its URL, or the one it redirects to, is not a public http or https address on port 80 or 443';
  const redirectCli = async (location: string, answer: (hostname: string) => unknown) => {
    fetchSpy.mockImplementation(async () => redirectTo(location));
    vi.mocked(lookup).mockImplementation((async (hostname: string) => answer(hostname)) as never);
    let out = '';
    await run(['https://pub.example/', '--score'], {
      version: '0', now: () => 'x', stdout: (chunk) => (out += chunk), collect: { minGapMs: 0 },
    });
    return out;
  };

  it.each([
    ['another port', 'https://pub.example:8443/'],
    ['a reserved host name', 'http://localhost/'],
    ['a literal private address', 'http://192.168.1.10/'],
    ['another scheme', 'ftp://pub.example/'],
  ])('R-REFUSED-THIRD the score block names a redirect the text rules refuse: %s', async (_label, location) => {
    const fetchImpl = vi.fn(async () => redirectTo(location));
    const evidence = await collectSiteEvidence('https://pub.example/', { fetchImpl, resolveHost: async () => PUBLIC, minGapMs: 0 });
    expect(evidence.homepage.error).toBe('Request was blocked by checker safety rules.');
    const text = renderScoreLines(scoreChecks(evaluateSiteChecks(evidence))).join('\n');
    expect(text).toContain(`not available - ${BLOCKED_SHOWN}`);
    expect(text).not.toMatch(/re-run|budget exhausted|in time/);
  });

  it('R-REFUSED-THIRD the CLI score block does not ask to re-run after such a redirect', async () => {
    const out = await redirectCli('https://pub.example:8443/', () => PUBLIC);
    expect(out).toContain(`not available - ${BLOCKED_SHOWN}`);
    expect(out.slice(out.indexOf('Agent-readiness score'))).not.toMatch(/re-run|budget exhausted|in time/);
  });

  it('R-HOP-SCORE-LINE after a redirect to a private host the score block does not say the homepage was not requested', async () => {
    const out = await redirectCli('http://inside.example/', (hostname) => (hostname === 'inside.example' ? [{ address: '10.0.0.5', family: 4 }] : PUBLIC));
    expect(fetchSpy).toHaveBeenCalledWith('https://pub.example/', expect.anything());
    expect(out).toContain('redirected (HTTP 302) to inside.example');
    expect(out).toContain('not available - homepage not read: its host name, or the one it redirects to, resolves to a non-public address');
    expect(out).not.toContain('homepage not fetched');
  });

  it('SEC-02 a page that redirects to a private host names that host', async () => {
    fetchSpy.mockImplementation(async () => redirectTo('http://inside.example/'));
    const report = await audit('https://pub.example/', {
      fetchedAt: 'x',
      resolveHost: resolver((host) => (host === 'pub.example' ? PUBLIC : LOOPBACK)),
    });
    expect(report.findings[0]).toMatchObject({ code: 'crawler.control-failed', level: 'error' });
    expect(report.findings[0].detail).toContain('inside.example');
    // A-HOP: the audited URL was requested, so the finding must not say otherwise.
    expect(report.findings[0].detail).toContain('redirected (HTTP 302) to inside.example');
    expect(report.findings[0].detail).not.toContain('was not requested');
    expect(fetchSpy).toHaveBeenCalledWith('https://pub.example/', expect.anything());
  });

  it('SEC-02 an injected fetchImpl works without DNS once resolveHost is injected', async () => {
    vi.mocked(lookup).mockImplementation(async () => { throw new Error('ENOTFOUND'); });
    const fetchImpl = vi.fn(async () => new Response('<p>page</p>', { headers: { 'content-type': 'text/html' } }));
    const refused = await collectSiteEvidence('https://pub.example/', { fetchImpl, minGapMs: 0 });
    expect(refused.homepage.error).toBe('Host name could not be resolved.');
    expect(fetchImpl).not.toHaveBeenCalled();
    const replayed = await collectSiteEvidence('https://pub.example/', {
      fetchImpl, minGapMs: 0, resolveHost: async () => PUBLIC,
    });
    expect(replayed.homepage.status).toBe(200);
  });
});

describe('SEC-02 wording', () => {
  it('SEC-02 README states what the guard does not cover', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).not.toMatch(/ssrf-safe/i);
    expect(readme).toContain('DNS rebinding');
    for (const term of ['resolveHost', '198.18.0.0/15', '192.0.0.0/24', 'staging host', '### Behaviour changes']) {
      expect(readme).toContain(term);
    }
  });
});
