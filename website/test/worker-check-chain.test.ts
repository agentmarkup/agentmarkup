// @vitest-environment node
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CHALLENGE_HEADERS,
  CHALLENGE_MARKERS,
  CHALLENGE_MARKERS_NON_2XX,
  CHALLENGE_STATUSES,
  classifyResource,
  evaluateSiteChecks,
  findChallengeHeader,
  findChallengeMarker,
  scoreChecks,
  type SiteEvidence,
} from '@agentmarkup/core/score'
import {
  apiRequest,
  installSite,
  loadWorker,
  nextClientIp,
  storingD1,
  WORKER_SOURCE,
  workerConstant,
} from './helpers/worker-harness'

// @ts-expect-error - the deployed Pages worker is plain JS with no type declarations
import worker from '../public/_worker.js'

/** A top-level `const NAME = ...;` or `function name(...) {...}` of the worker, as source text. */
function workerDeclaration(name: string): string {
  const pattern = new RegExp(`^(?:const ${name} = [\\s\\S]*?;|function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\})$`, 'm')
  const match = WORKER_SOURCE.match(pattern)
  if (!match) throw new Error(`no top-level declaration ${name} in public/_worker.js`)
  return match[0]
}

type Classify = (resource: unknown) => string
type Marker = (resource: unknown) => string | null

/** The worker's own classifier, run from its source with its own constants. */
const WORKER_CLASSIFIER = runInNewContext(
  [
    'CHALLENGE_STATUSES',
    'CHALLENGE_SCAN_CHARS',
    'CHALLENGE_HEADERS',
    'CHALLENGE_MARKERS_NON_2XX',
    'CHALLENGE_MARKERS',
    'statusOf',
    'isChallengeStatus',
    'challengeHeaderValue',
    'findChallengeHeader',
    'findChallengeMarker',
    'classifyResource',
  ]
    .map(workerDeclaration)
    .join('\n') + '\n({ classifyResource, findChallengeHeader, findChallengeMarker })'
) as { classifyResource: Classify; findChallengeHeader: Marker; findChallengeMarker: Marker }


// AWS WAF answers (catalog 1.1.0): the Captcha action is 405 with x-amzn-waf-action:
// captcha, the Challenge action 202 with x-amzn-waf-action: challenge; emag.ro served
// its captcha page with 511 (observed 2026-11-09). AWS tells sites to load the SDK on
// normal pages, so the same strings on a 2xx page are integration, not a block.
const AWS_CAPTCHA_PAGE =
  '<!doctype html><html><head><title>Captcha</title><script src="https://b1.eu-central-1.captcha-sdk.awswaf.com/b1/jsapi.js" defer></script></head><body><div id="b"></div><script>AwsWafIntegration.fetch("/x")</script></body></html>'

const PROBE_PATH = '/agentmarkup-probe-404-does-not-exist-9f3a2c'
const PROBE_ACCEPT = 'text/markdown, application/json;q=0.9, text/html;q=0.8, */*;q=0.1'
const HTML_ACCEPT = 'text/html,text/plain,application/xml,text/xml;q=0.9,*/*;q=0.1'
const CHECK_URL = 'https://agentmarkup.dev/api/check?url=https%3A%2F%2Fexample.com'
const FIVE_MINUTES_MS = 5 * 60 * 1000

const HOMEPAGE_HTML =
  '<!doctype html><html lang="en"><head><title>Example</title></head><body><main><h1>Example</h1><p>Enough text for a homepage.</p><a href="/about/">About</a></main></body></html>'
const ABOUT_HTML =
  '<!doctype html><html lang="en"><head><title>About</title></head><body><main><h1>About</h1><p>About us.</p></main></body></html>'
const NOT_FOUND_HTML = '<html><body><h1>Not found</h1></body></html>'
const ROBOTS_TXT = 'User-agent: *\nAllow: /\nSitemap: https://example.com/sitemap_index.xml\n'
const AWS_SDK_HOMEPAGE = HOMEPAGE_HTML.replace(
  '</head>',
  '<script src="https://x.token.awswaf.com/x/challenge.js" defer></script><script>AwsWafIntegration.getToken()</script></head>'
)

const SDK_BODY =
  '<html><head><script src="https://x.token.awswaf.com/x/challenge.js" defer></script></head><body><main><h1>Shop</h1><script>AwsWafIntegration.getToken()</script></main></body></html>'
const AWS_HEADER = { 'x-amzn-waf-action': 'challenge' }

function answer(status: number, body: string | null | undefined, headers: Record<string, string> = {}) {
  return { requestedUrl: 'https://example.com/x', finalUrl: 'https://example.com/x', status, ok: status >= 200 && status < 300, contentType: 'text/html', body, headers }
}

/** Shared inputs for the classifier parity test: outcome and marker are core's answers. */
const CLASSIFY_PARITY_CASES = [
  // Finding A: a challenge header on a 2xx is a challenge, whatever the body.
  { name: '202 + x-amzn-waf-action: challenge, HTML body', resource: answer(202, '<html><body>Verifying</body></html>', AWS_HEADER), outcome: 'challenge', marker: 'x-amzn-waf-action: challenge' },
  { name: '202 + x-amzn-waf-action: challenge, empty body', resource: answer(202, '', AWS_HEADER), outcome: 'challenge', marker: 'x-amzn-waf-action: challenge' },
  { name: '202 + x-amzn-waf-action: challenge, null body', resource: answer(202, null, AWS_HEADER), outcome: 'challenge', marker: 'x-amzn-waf-action: challenge' },
  { name: '200 + cf-mitigated: challenge', resource: answer(200, '<html><body>Checking</body></html>', { 'cf-mitigated': 'challenge' }), outcome: 'challenge', marker: 'cf-mitigated: challenge' },
  { name: '200 with the AWS SDK strings and no header', resource: answer(200, SDK_BODY), outcome: 'ok', marker: null },
  { name: '200 with a Cloudflare body marker and no header', resource: answer(200, '<title>Just a moment...</title>'), outcome: 'ok', marker: 'Just a moment...' },
  { name: '404 + cf-mitigated: challenge', resource: answer(404, '', { 'cf-mitigated': 'challenge' }), outcome: 'challenge', marker: 'cf-mitigated: challenge' },
  { name: '302 + cf-mitigated: challenge', resource: answer(302, '', { 'cf-mitigated': 'challenge' }), outcome: 'challenge', marker: 'cf-mitigated: challenge' },
  { name: '500 + x-amzn-waf-action: captcha', resource: answer(500, '', { 'x-amzn-waf-action': 'captcha' }), outcome: 'challenge', marker: 'x-amzn-waf-action: captcha' },
  { name: '202 + x-amzn-waf-action: allow', resource: answer(202, '', { 'x-amzn-waf-action': 'allow' }), outcome: 'ok', marker: null },
  { name: '202 + a mixed-case X-Amzn-Waf-Action: Challenge', resource: answer(202, '', { 'X-Amzn-Waf-Action': 'Challenge' }), outcome: 'challenge', marker: 'x-amzn-waf-action: Challenge' },
  // Finding B: the edge guards and the 404/410 order.
  { name: 'a negative status', resource: answer(-1, 'x'), outcome: 'unverified', marker: null },
  { name: 'a NaN status', resource: answer(Number.NaN, 'x'), outcome: 'unverified', marker: null },
  { name: 'a NaN status with a challenge header', resource: answer(Number.NaN, '', AWS_HEADER), outcome: 'unverified', marker: 'x-amzn-waf-action: challenge' },
  { name: 'an undefined body on a 2xx', resource: answer(200, undefined), outcome: 'unverified', marker: null },
  { name: 'a null body on a 2xx', resource: answer(200, null), outcome: 'unverified', marker: null },
  { name: '404 with a challenge body marker', resource: answer(404, '<title>Just a moment...</title>'), outcome: 'not-found', marker: 'Just a moment...' },
  { name: '410', resource: answer(410, ''), outcome: 'not-found', marker: null },
  { name: '405 with a marker', resource: answer(405, AWS_CAPTCHA_PAGE), outcome: 'challenge', marker: 'awswaf.com' },
  { name: '405 without a marker', resource: answer(405, 'Method Not Allowed'), outcome: 'http-error', marker: null },
  { name: '511 with a marker', resource: answer(511, AWS_CAPTCHA_PAGE), outcome: 'challenge', marker: 'awswaf.com' },
  { name: '511 without a marker', resource: answer(511, '<html><body>Network Authentication Required</body></html>'), outcome: 'unverified', marker: null },
  { name: '429 with a marker', resource: answer(429, 'px-captcha'), outcome: 'challenge', marker: 'px-captcha' },
  { name: '503 with a marker', resource: answer(503, '<title>Just a moment...</title>'), outcome: 'challenge', marker: 'Just a moment...' },
  { name: '500 with a body marker (not a challenge status)', resource: answer(500, '<title>Just a moment...</title>'), outcome: 'unverified', marker: 'Just a moment...' },
]

interface Reply {
  status: number
  body?: string | null
  headers?: Record<string, string>
  /** Fake-timer delay before the reply resolves. */
  delayMs?: number
  /** Never resolve: only the request's abort signal ends the call. */
  never?: boolean
  /** A streamed body instead of `body`, so a test can see it cancelled. */
  bodyStream?: () => ReadableStream<Uint8Array>
}

/** `hit` counts earlier requests for the same pathname. */
type Route = (url: URL, hit: number) => Reply

interface Call {
  url: string
  path: string
  init: RequestInit
  startedAt: number
  endedAt: number | null
}

interface Resource {
  requestedUrl: string
  finalUrl: string
  status: number
  ok: boolean
  body: string | null
  error?: string
  durationMs: number
  hops: number
  skipped?: boolean
  outcome: string
  headers?: Record<string, string>
  bodyBytes?: number
  bodyDropped?: boolean
}

type ResourceKey =
  | 'homepage'
  | 'homepageMarkdown'
  | 'llmsTxt'
  | 'robotsTxt'
  | 'sitemap'
  | 'notFoundProbe'
  | 'samplePage'
  | 'samplePageMarkdown'

type CheckPayload = Record<ResourceKey, Resource | null> & {
  homepage: Resource
  sitemapUrl: string | null
  sitemapSource: string | null
  fetchSummary: {
    analysisStatus: string
    unverified: string[]
    elapsedMs: number
    fetches: number
    hops: number
    d1Statements: number
    samplePageUrl: string | null
  }
  cache: { hit: boolean; cachedAt: string | null; expiresAt: string | null }
  storage: { persisted: boolean; binding?: string; reason?: string }
}

const RESOURCE_KEYS: ResourceKey[] = [
  'homepage',
  'homepageMarkdown',
  'llmsTxt',
  'robotsTxt',
  'sitemap',
  'notFoundProbe',
  'samplePage',
  'samplePageMarkdown',
]

function abortError() {
  const error = new Error('This operation was aborted')
  error.name = 'AbortError'
  return error
}

function toResponse(reply: Reply) {
  const body = reply.bodyStream ? reply.bodyStream() : reply.body === undefined ? null : reply.body
  return new Response(body, { status: reply.status, headers: reply.headers ?? {} })
}

/**
 * A fetch stub keyed by pathname ('*' is the fallback). It honours the
 * request's abort signal: the worker's timeout is setTimeout + AbortController,
 * so a stub that ignored the signal would never time out under fake timers.
 * Every call is recorded with fake-clock start and end times.
 */
function installFetch(routes: Record<string, Route>) {
  const calls: Call[] = []
  const events: string[] = []
  const hits = new Map<string, number>()
  let inFlight = 0
  let maxInFlight = 0

  const fetchStub = vi.fn((input: string | URL | Request, init: RequestInit = {}) => {
    const urlString =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(urlString)
    const hit = hits.get(url.pathname) ?? 0
    hits.set(url.pathname, hit + 1)
    const route =
      routes[url.pathname] ?? routes['*'] ?? (() => ({ status: 404, body: NOT_FOUND_HTML }))
    const reply = route(url, hit)
    const call: Call = { url: urlString, path: url.pathname, init, startedAt: Date.now(), endedAt: null }
    calls.push(call)
    events.push(`start ${url.pathname}`)
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    const signal = init.signal as AbortSignal | null | undefined

    return new Promise<Response>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle = (done: () => void) => {
        inFlight -= 1
        call.endedAt = Date.now()
        events.push(`end ${url.pathname}`)
        done()
      }
      const onAbort = () => {
        if (timer !== undefined) clearTimeout(timer)
        settle(() => reject(abortError()))
      }
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      if (!reply.never) {
        timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort)
          settle(() => resolve(toResponse(reply)))
        }, reply.delayMs ?? 0)
      }
    })
  })

  vi.stubGlobal('fetch', fetchStub)
  return { calls, events, fetchStub, hits, maxInFlight: () => maxInFlight }
}

function healthySite(): Record<string, Route> {
  return {
    '/': () => ({
      status: 200,
      body: HOMEPAGE_HTML,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }),
    '/about/': () => ({
      status: 200,
      body: ABOUT_HTML,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }),
    '/robots.txt': () => ({ status: 200, body: ROBOTS_TXT, headers: { 'content-type': 'text/plain' } }),
    '/sitemap_index.xml': () => ({
      status: 200,
      body: '<?xml version="1.0"?><sitemapindex></sitemapindex>',
      headers: { 'content-type': 'application/xml' },
    }),
    '/llms.txt': () => ({
      status: 200,
      body: '# Example\n\n> A summary.\n',
      headers: { 'content-type': 'text/plain' },
    }),
    '/index.md': () => ({ status: 404, body: NOT_FOUND_HTML, headers: { 'content-type': 'text/html' } }),
    '/about.md': () => ({ status: 404, body: NOT_FOUND_HTML, headers: { 'content-type': 'text/html' } }),
    [PROBE_PATH]: () => ({ status: 404, body: NOT_FOUND_HTML, headers: { 'content-type': 'text/html' } }),
  }
}

function withDelay(routes: Record<string, Route>, delayMs: number, except: string[] = []) {
  const delayed: Record<string, Route> = {}
  for (const [path, route] of Object.entries(routes)) {
    delayed[path] = except.includes(path)
      ? route
      : (url, hit) => ({ ...route(url, hit), delayMs })
  }
  return delayed
}

function callFor(calls: Call[], path: string) {
  const call = calls.find((candidate) => candidate.path === path)
  if (!call) throw new Error(`no fetch() call for ${path}`)
  return call
}

/** Runs one check, advancing the fake clock in 1 s steps until it settles. */
async function runCheck(env: Record<string, unknown> = {}) {
  let settled = false
  const pending = worker.fetch(apiRequest(CHECK_URL, { ip: nextClientIp() }), env) as Promise<Response>
  void pending.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    }
  )
  for (let step = 0; step < 120 && !settled; step += 1) {
    await vi.advanceTimersByTimeAsync(1000)
  }
  const response = await pending
  return { response, payload: (await response.json()) as CheckPayload }
}

/**
 * crypto.subtle.digest resolves on a real event-loop turn, which the fake clock
 * cannot wait for: runCheck kept advancing 1 s steps meanwhile, so under load the
 * IP hash alone used up the 25 s budget before the first fetch. This copy resolves
 * on a microtask with the same SHA-256 bytes.
 */
function stubDigestOnMicrotasks() {
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_algorithm, data) => {
    const view = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data)
    const hash = createHash('sha256').update(view).digest()
    return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength) as ArrayBuffer
  })
}

const isCacheWrite = (sql: string) => sql.includes('INSERT OR REPLACE INTO checker_cache')
const isRetentionDelete = (sql: string) => sql.startsWith('DELETE FROM')

describe('worker check chain', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    stubDigestOnMicrotasks()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('fetches the homepage first, then runs the wave with four requests in flight', async () => {
    const { calls, events, maxInFlight, fetchStub } = installFetch(
      withDelay(healthySite(), 100, ['/'])
    )

    const { response, payload } = await runCheck()

    expect(response.status).toBe(200)
    expect(events.slice(0, 2)).toEqual(['start /', 'end /'])
    // Submission order: robots first (the sitemap chains off it), the two
    // small fetches, then the heavier ones; the sample page waits for a slot.
    expect(calls.map((call) => call.path)).toEqual([
      '/',
      '/robots.txt',
      PROBE_PATH,
      '/llms.txt',
      '/index.md',
      '/about/',
      '/sitemap_index.xml',
      '/about.md',
    ])
    expect(maxInFlight()).toBe(4)
    // Three fetch slots on the critical path (wave, chained sitemap or sample,
    // chained sample markdown) at 100 ms each, instead of eight sequential.
    expect(payload.fetchSummary).toEqual({
      analysisStatus: 'complete',
      unverified: [],
      elapsedMs: 300,
      fetches: 8,
      hops: 0,
      d1Statements: 0,
      samplePageUrl: 'https://example.com/about/',
    })
    expect(payload.fetchSummary.fetches).toBe(fetchStub.mock.calls.length)
    expect(payload.storage).toEqual({ persisted: false, reason: 'binding-not-configured' })
    for (const key of RESOURCE_KEYS) {
      expect(payload[key]).toMatchObject({ durationMs: expect.any(Number), hops: 0 })
      expect(payload[key]).not.toHaveProperty('skipped')
    }
  })

  it('starts the sitemap only after robots.txt answers and uses the URL it declares', async () => {
    const routes = healthySite()
    const robots = routes['/robots.txt']
    routes['/robots.txt'] = (url, hit) => ({ ...robots(url, hit), delayMs: 500 })
    const { calls, events } = installFetch(routes)

    const { payload } = await runCheck()

    const robotsCall = callFor(calls, '/robots.txt')
    const sitemapCall = callFor(calls, '/sitemap_index.xml')
    expect(robotsCall.endedAt).toBe(robotsCall.startedAt + 500)
    expect(sitemapCall.startedAt).toBeGreaterThanOrEqual(robotsCall.endedAt ?? Infinity)
    expect(events.indexOf('end /robots.txt')).toBeLessThan(events.indexOf('start /sitemap_index.xml'))
    expect(calls.some((call) => call.path === '/sitemap.xml')).toBe(false)
    expect(payload.sitemapUrl).toBe('https://example.com/sitemap_index.xml')
    expect(payload.sitemapSource).toBe('robots')
    expect(payload.sitemap?.outcome).toBe('ok')
  })

  it('uses a sitemap declared on the apex when the homepage settles on www (same registrable domain)', async () => {
    const routes = healthySite()
    const home = routes['/']
    routes['/'] = (url, hit) =>
      url.hostname === 'example.com'
        ? { status: 301, headers: { location: 'https://www.example.com/' } }
        : home(url, hit)
    const { calls } = installFetch(routes)

    const { payload } = await runCheck()

    expect(payload.homepage).toMatchObject({ finalUrl: 'https://www.example.com/', outcome: 'ok', hops: 1 })
    expect(callFor(calls, '/robots.txt').url).toBe('https://www.example.com/robots.txt')
    expect(payload.sitemapUrl).toBe('https://example.com/sitemap_index.xml')
    expect(payload.sitemapSource).toBe('robots')
    expect(callFor(calls, '/sitemap_index.xml').url).toBe('https://example.com/sitemap_index.xml')
    expect(calls.some((call) => call.path === '/sitemap.xml')).toBe(false)
    expect(payload.sitemap?.outcome).toBe('ok')
  })

  it('ignores a sitemap declared on another registrable domain and falls back to /sitemap.xml', async () => {
    const routes = healthySite()
    routes['/robots.txt'] = () => ({
      status: 200,
      body: 'User-agent: *\nAllow: /\nSitemap: https://cdn.other.net/sitemap.xml\n',
      headers: { 'content-type': 'text/plain' },
    })
    const { calls } = installFetch(routes)

    const { payload } = await runCheck()

    expect(payload.sitemapUrl).toBe('https://example.com/sitemap.xml')
    expect(payload.sitemapSource).toBe('default')
    expect(calls.some((call) => call.url.startsWith('https://cdn.other.net/'))).toBe(false)
  })

  it('skips a cross-origin markdown alternate and fetches the next same-origin one', async () => {
    const routes = healthySite()
    routes['/'] = () => ({
      status: 200,
      body: HOMEPAGE_HTML.replace(
        '</head>',
        '<link rel="alternate" type="text/markdown" href="https://cdn.other.net/index.md"><link rel="alternate" type="text/markdown" href="/home.md"></head>'
      ),
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
    routes['/home.md'] = () => ({
      status: 200,
      body: '# Example\n\nMarkdown twin.\n',
      headers: { 'content-type': 'text/markdown' },
    })
    const { calls } = installFetch(routes)

    const { payload } = await runCheck()

    expect(payload.homepageMarkdown).toMatchObject({ requestedUrl: 'https://example.com/home.md', outcome: 'ok' })
    expect(calls.some((call) => call.url.startsWith('https://cdn.other.net/'))).toBe(false)
    expect(calls.some((call) => call.path === '/index.md')).toBe(false)
  })

  it('finishes a check of a 5 MB hostile homepage of "<link x", "<a href=x", "<a class=x>" or "<a href=x>" units in linear time', async () => {
    // The discovery scans once rescanned the rest of the page for every opener that
    // no ">" follows: 16,000 "<link x" units took 2.8 s, and 5 MB is about 750,000.
    vi.useRealTimers()
    const prefix = '<!doctype html><html lang="en"><head><title>x</title></head><body>'
    for (const unit of ['<link x', '<a href=x', '<a class=x>', '<a href=x>']) {
      const body = prefix + unit.repeat(Math.floor((5 * 1024 * 1024 - 4096 - prefix.length) / unit.length))
      const routes = healthySite()
      routes['/'] = () => ({ status: 200, body, headers: { 'content-type': 'text/html; charset=utf-8' } })
      installFetch(routes)

      const started = performance.now()
      const response = (await worker.fetch(apiRequest(CHECK_URL, { ip: nextClientIp() }), {})) as Response
      const elapsed = performance.now() - started
      const payload = (await response.json()) as CheckPayload

      expect(response.status).toBe(200)
      expect(payload.homepage.outcome).toBe('ok')
      expect(payload.homepage.body?.length).toBe(body.length)
      expect(payload.fetchSummary.samplePageUrl).toBeNull()
      expect(elapsed, unit).toBeLessThan(5000)
    }
  })

  it('finishes a check whose robots.txt has 1 MB of blank lines and no Sitemap line in linear time', async () => {
    // The multiline sitemap regex rescanned the rest of the blank run from every line
    // start when no Sitemap line followed it: 80,000 blank lines took 10 s.
    vi.useRealTimers()
    const routes = healthySite()
    const robots = `User-agent: *\n${'\n'.repeat(1024 * 1024)}Disallow: /private/\n`
    routes['/robots.txt'] = () => ({ status: 200, body: robots, headers: { 'content-type': 'text/plain' } })
    const { calls } = installFetch(routes)

    const started = performance.now()
    const response = (await worker.fetch(apiRequest(CHECK_URL, { ip: nextClientIp() }), {})) as Response
    const elapsed = performance.now() - started
    const payload = (await response.json()) as CheckPayload

    expect(response.status).toBe(200)
    expect(payload.robotsTxt.outcome).toBe('ok')
    expect(payload.sitemapSource).toBe('default')
    expect(calls.some((call) => call.path === '/sitemap.xml')).toBe(true)
    expect(elapsed).toBeLessThan(5000)
  })

  it('C11: reads a markdown alternate whose attributes have spaces around = or no quotes', async () => {
    const routes = healthySite()
    routes['/'] = () => ({
      status: 200,
      body: HOMEPAGE_HTML.replace('</head>', '<link rel = alternate type = "text/markdown" href = /spaced.md></head>'),
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
    routes['/spaced.md'] = () => ({
      status: 200,
      body: '# Example\n\nMarkdown twin.\n',
      headers: { 'content-type': 'text/markdown' },
    })
    installFetch(routes)

    const { payload } = await runCheck()

    expect(payload.homepageMarkdown).toMatchObject({ requestedUrl: 'https://example.com/spaced.md', outcome: 'ok' })
  })

  it('reports a sitemap that never answers as unverified, marks the run partial and skips the cache write', async () => {
    const routes = healthySite()
    routes['/sitemap_index.xml'] = () => ({ status: 0, never: true })
    installFetch(routes)
    const db = storingD1()

    const { response, payload } = await runCheck({ CHECKS_DB: db })

    expect(response.status).toBe(200)
    expect(payload.sitemap).toMatchObject({
      status: 0,
      ok: false,
      body: null,
      error: 'Request timed out.',
      outcome: 'unverified',
      hops: 0,
    })
    expect(payload.sitemap).not.toHaveProperty('skipped')
    expect(payload.sitemap?.durationMs).toBeGreaterThanOrEqual(10_000)
    expect(payload.fetchSummary.analysisStatus).toBe('partial')
    expect(payload.fetchSummary.unverified).toEqual(['sitemap'])
    expect(payload.cache).toEqual({ hit: false, cachedAt: null, expiresAt: null })
    expect(payload.storage).toEqual({ persisted: true, binding: 'CHECKS_DB' })
    expect(db.statements.some((sql) => sql.includes('INSERT INTO checker_checks'))).toBe(true)
    expect(db.statements.filter(isCacheWrite)).toEqual([])
    expect(payload.fetchSummary.d1Statements).toBeGreaterThan(0)
  })

  it('caches a complete run, so the partial-run skip is a real difference', async () => {
    installFetch(healthySite())
    const db = storingD1()

    const { payload } = await runCheck({ CHECKS_DB: db })

    expect(payload.fetchSummary.analysisStatus).toBe('complete')
    expect(db.statements.filter(isCacheWrite)).toHaveLength(1)
    expect(payload.cache.cachedAt).not.toBeNull()
    expect(payload.cache.expiresAt).not.toBeNull()
  })

  it('stops at the request budget: the fourth fetch is refused, marked skipped and unverified', async () => {
    const { calls, fetchStub } = installFetch(healthySite())

    const { payload } = await runCheck({ CHECKER_MAX_FETCHES: '3' })

    expect(calls.map((call) => call.path)).toEqual(['/', '/robots.txt', PROBE_PATH])
    expect(payload.fetchSummary.fetches).toBe(3)
    expect(payload.fetchSummary.fetches).toBe(fetchStub.mock.calls.length)
    expect(payload.llmsTxt).toMatchObject({
      status: 0,
      error: 'Checker request budget exhausted.',
      skipped: true,
      outcome: 'unverified',
      hops: 0,
      headers: {},
    })
    for (const key of ['homepageMarkdown', 'samplePage', 'sitemap', 'samplePageMarkdown'] as const) {
      expect(payload[key]).toMatchObject({ error: 'Checker request budget exhausted.', skipped: true })
    }
    expect(payload.fetchSummary.analysisStatus).toBe('partial')
    expect(payload.fetchSummary.unverified).toEqual([
      'homepageMarkdown',
      'llmsTxt',
      'sitemap',
      'samplePage',
      'samplePageMarkdown',
    ])
  })

  it('sends the markdown-first Accept header on the probe only and never follows redirects itself', async () => {
    const { calls } = installFetch(healthySite())

    await runCheck()

    const accept = (call: Call) => new Headers(call.init.headers).get('accept')
    expect(accept(callFor(calls, PROBE_PATH))).toBe(PROBE_ACCEPT)
    expect(accept(callFor(calls, '/'))).toBe(HTML_ACCEPT)
    expect(accept(callFor(calls, '/about/'))).toBe(HTML_ACCEPT)
    expect(accept(callFor(calls, '/llms.txt'))).toBe(HTML_ACCEPT)
    for (const call of calls) {
      expect(call.init.redirect).toBe('manual')
      expect(new Headers(call.init.headers).get('user-agent')).toContain('agentmarkup-checker/')
    }
  })

  it('drops 404 and 410 bodies on every resource but keeps a 2xx probe body', async () => {
    const routes = healthySite()
    routes['/llms.txt'] = () => ({ status: 410, body: 'gone', headers: { 'content-type': 'text/plain' } })
    routes['/sitemap_index.xml'] = () => ({ status: 404, body: NOT_FOUND_HTML })
    routes[PROBE_PATH] = () => ({
      status: 200,
      body: HOMEPAGE_HTML,
      headers: { 'content-type': 'text/html' },
    })
    installFetch(routes)

    const { payload } = await runCheck()

    const notFoundBytes = new TextEncoder().encode(NOT_FOUND_HTML).byteLength
    for (const key of ['homepageMarkdown', 'samplePageMarkdown', 'sitemap'] as const) {
      expect(payload[key]).toMatchObject({
        status: 404,
        body: null,
        bodyDropped: true,
        bodyBytes: notFoundBytes,
        outcome: 'not-found',
      })
    }
    expect(payload.llmsTxt).toMatchObject({
      status: 410,
      body: null,
      bodyDropped: true,
      bodyBytes: 4,
      outcome: 'not-found',
    })
    expect(payload.notFoundProbe).toMatchObject({ status: 200, body: HOMEPAGE_HTML, outcome: 'ok' })
    expect(payload.notFoundProbe).not.toHaveProperty('bodyDropped')
    expect(payload.homepage.bodyBytes).toBe(new TextEncoder().encode(HOMEPAGE_HTML).byteLength)
    expect(JSON.stringify(payload)).not.toContain('Not found</h1>')
  })

  it('captures allowlisted discovery headers, caps them at 512 chars and never carries cookies', async () => {
    const routes = healthySite()
    routes['/'] = () => ({
      status: 200,
      body: HOMEPAGE_HTML,
      headers: {
        'content-type': 'text/html',
        link: '</sitemap.xml>; rel="sitemap"',
        vary: 'Accept',
        'set-cookie': 'session=secret-cookie; HttpOnly',
        'x-robots-tag': 'a'.repeat(600),
        'content-signal': 'ai-train=no',
      },
    })
    installFetch(routes)

    const { payload } = await runCheck()

    expect(payload.homepage.headers).toMatchObject({
      link: '</sitemap.xml>; rel="sitemap"',
      vary: 'Accept',
      'content-signal': 'ai-train=no',
    })
    expect(payload.homepage.headers?.['x-robots-tag']).toHaveLength(512)
    expect(Object.keys(payload.homepage.headers ?? {})).not.toContain('set-cookie')
    expect(JSON.stringify(payload)).not.toContain('secret-cookie')
    for (const key of RESOURCE_KEYS) {
      expect(payload[key]).not.toBeNull()
      expect(payload[key]).not.toHaveProperty('cookies')
      expect(payload[key]).toHaveProperty('headers')
    }
    expect(payload.robotsTxt.headers).toEqual({})
  })

  it('caps redirects per resource and never exceeds 26 fetch() calls on a redirect-heavy site', async () => {
    const redirectForever: Route = (url) => ({
      status: 302,
      headers: { location: `${url.pathname}?again` },
    })
    const { hits, fetchStub } = installFetch({
      '*': redirectForever,
      '/': (url, hit) =>
        hit < 5
          ? { status: 301, headers: { location: `/?hop=${hit + 1}` } }
          : { status: 200, body: HOMEPAGE_HTML, headers: { 'content-type': 'text/html' } },
    })

    const { payload } = await runCheck()

    // homepage 5 + 1, sample 3 + 1, five secondaries at 2 + 1, probe 1.
    expect(fetchStub.mock.calls.length).toBe(26)
    expect(Object.fromEntries(hits)).toEqual({
      '/': 6,
      '/about/': 4,
      '/robots.txt': 3,
      [PROBE_PATH]: 1,
      '/llms.txt': 3,
      '/index.md': 3,
      '/sitemap.xml': 3,
      '/about.md': 3,
    })
    expect(payload.homepage).toMatchObject({
      status: 200,
      hops: 5,
      finalUrl: 'https://example.com/?hop=5',
      outcome: 'ok',
    })
    expect(payload.robotsTxt).toMatchObject({
      status: 0,
      error: 'Too many redirects.',
      hops: 2,
      outcome: 'unverified',
    })
    expect(payload.samplePage).toMatchObject({
      status: 0,
      error: 'Too many redirects.',
      hops: 3,
      outcome: 'unverified',
    })
    // The probe follows nothing: the 3xx is its completed answer, Location kept.
    expect(payload.notFoundProbe).toMatchObject({
      status: 302,
      ok: false,
      body: null,
      hops: 0,
      outcome: 'http-error',
    })
    expect(payload.notFoundProbe).not.toHaveProperty('error')
    expect(payload.notFoundProbe?.headers?.location).toBe(`${PROBE_PATH}?again`)
    expect(payload.sitemapSource).toBe('default')
    expect(payload.fetchSummary).toMatchObject({ analysisStatus: 'partial', fetches: 26, hops: 18 })
  })

  it('classifies 429/5xx as unverified and challenge pages as challenge, never as findings', async () => {
    const routes = healthySite()
    routes['/llms.txt'] = () => ({
      status: 503,
      body: 'Service Unavailable',
      headers: { 'content-type': 'text/plain' },
    })
    routes['/sitemap_index.xml'] = () => ({ status: 429, body: 'Too Many Requests' })
    routes['/index.md'] = () => ({
      status: 403,
      body: '<html><head><title>Just a moment...</title></head></html>',
      headers: { 'content-type': 'text/html' },
    })
    routes['/about.md'] = () => ({
      status: 403,
      body: '<html>Forbidden</html>',
      headers: { 'content-type': 'text/html' },
    })
    routes[PROBE_PATH] = () => ({
      status: 503,
      body: 'checking your browser',
      headers: { 'cf-mitigated': 'challenge' },
    })
    installFetch(routes)

    const { payload } = await runCheck()

    expect(payload.llmsTxt.outcome).toBe('unverified')
    expect(payload.sitemap?.outcome).toBe('unverified')
    expect(payload.homepageMarkdown?.outcome).toBe('challenge')
    expect(payload.samplePageMarkdown?.outcome).toBe('http-error')
    expect(payload.notFoundProbe?.outcome).toBe('challenge')
    expect(payload.notFoundProbe?.headers?.['cf-mitigated']).toBe('challenge')
    expect(payload.fetchSummary.analysisStatus).toBe('partial')
    // C3: a 429/503 challenged probe counts too, as core marks nav.not-found
    // unverified for it; the 403 challenged mirror is a measured answer.
    expect(payload.fetchSummary.unverified).toEqual(['llmsTxt', 'sitemap', 'notFoundProbe'])
  })

  it('C3: a probe that answers a challenge page alone marks the run partial and skips the cache write', async () => {
    const routes = healthySite()
    routes[PROBE_PATH] = () => ({
      status: 503,
      body: 'checking your browser',
      headers: { 'cf-mitigated': 'challenge' },
    })
    installFetch(routes)
    const db = storingD1()

    const { payload } = await runCheck({ CHECKS_DB: db })

    expect(payload.notFoundProbe?.outcome).toBe('challenge')
    expect(payload.fetchSummary.analysisStatus).toBe('partial')
    expect(payload.fetchSummary.unverified).toEqual(['notFoundProbe'])
    expect(db.statements.filter(isCacheWrite)).toEqual([])
    expect(payload.cache.cachedAt).toBeNull()
  })

  it.each([
    {
      name: 'a 403 challenged not-found probe',
      path: PROBE_PATH,
      key: 'notFoundProbe' as const,
    },
    {
      name: 'a 403 challenged homepage mirror',
      path: '/index.md',
      key: 'homepageMarkdown' as const,
    },
  ])('$name is a measured answer: the run is complete, yet it is never cached', async ({ path, key }) => {
    const routes = healthySite()
    routes[path] = () => ({
      status: 403,
      body: '<html><head><title>Just a moment...</title></head></html>',
      headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
    })
    installFetch(routes)
    const db = storingD1()

    const { payload } = await runCheck({ CHECKS_DB: db })

    expect(payload[key]?.outcome).toBe('challenge')
    // Same status as core: nav.not-found scores a 401/403 challenge as a fail.
    expect(payload.fetchSummary.analysisStatus).toBe('complete')
    expect(payload.fetchSummary.unverified).toEqual([])
    // A challenge is often per-IP and transient, so the run is not pinned.
    expect(db.statements.filter(isCacheWrite)).toEqual([])
    expect(payload.cache).toEqual({ hit: false, cachedAt: null, expiresAt: null })
  })

  // Catalog 1.1.0 parity: the worker keeps its own copies of core's challenge rule.
  it('keeps the challenge statuses, headers and both marker lists equal to core, and captures every challenge header', () => {
    expect(workerConstant('CHALLENGE_STATUSES')).toEqual([...CHALLENGE_STATUSES])
    expect(workerConstant('CHALLENGE_MARKERS')).toEqual([...CHALLENGE_MARKERS])
    expect(workerConstant('CHALLENGE_MARKERS_NON_2XX')).toEqual([...CHALLENGE_MARKERS_NON_2XX])
    expect(workerConstant('CHALLENGE_HEADERS')).toEqual(
      CHALLENGE_HEADERS.map((header) => ({ name: header.name, values: [...header.values] }))
    )
    const allowlist = workerConstant('DISCOVERY_HEADER_NAMES') as string[]
    for (const header of CHALLENGE_HEADERS) {
      expect(allowlist, header.name).toContain(header.name)
    }
  })

  it('classifies AWS WAF answers exactly as core: 511/405 walls are challenges, the SDK on a 2xx is not, no marker keeps the old outcome', async () => {
    const routes = healthySite()
    routes['/'] = () => ({
      status: 200,
      body: AWS_SDK_HOMEPAGE,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
    routes['/llms.txt'] = () => ({ status: 511, body: AWS_CAPTCHA_PAGE, headers: { 'content-type': 'text/html' } })
    routes['/index.md'] = () => ({ status: 405, body: '', headers: { 'x-amzn-waf-action': 'captcha' } })
    routes['/about.md'] = () => ({ status: 405, body: 'Method Not Allowed', headers: { 'content-type': 'text/plain' } })
    routes['/sitemap_index.xml'] = () => ({ status: 511, body: '<html><body>Network Authentication Required</body></html>' })
    routes[PROBE_PATH] = () => ({ status: 511, body: AWS_CAPTCHA_PAGE, headers: { 'content-type': 'text/html' } })
    installFetch(routes)
    const db = storingD1()

    const { payload } = await runCheck({ CHECKS_DB: db })

    expect(payload.homepage.outcome).toBe('ok')
    expect(payload.llmsTxt.outcome).toBe('challenge')
    expect(payload.homepageMarkdown?.outcome).toBe('challenge')
    expect(payload.homepageMarkdown?.headers?.['x-amzn-waf-action']).toBe('captcha')
    expect(payload.samplePageMarkdown?.outcome).toBe('http-error')
    expect(payload.sitemap?.outcome).toBe('unverified')
    expect(payload.notFoundProbe?.outcome).toBe('challenge')
    for (const key of RESOURCE_KEYS) {
      const recorded = payload[key]
      if (recorded) {
        expect(recorded.outcome, key).toBe(classifyResource(recorded as unknown as SiteEvidence['homepage']))
      }
    }
    // Same run status as the engine: the unmarked 511 sitemap and the challenged
    // probe (nav.not-found unverified) both count.
    const engine = scoreChecks(evaluateSiteChecks(payload as unknown as SiteEvidence))
    expect(payload.fetchSummary.analysisStatus).toBe(engine.analysisStatus)
    expect(payload.fetchSummary.unverified).toEqual(['sitemap', 'notFoundProbe'])
    expect(engine.checks.find((check) => check.id === 'reach.bot-detection')?.status).toBe('pass')
    expect(db.statements.filter(isCacheWrite)).toEqual([])
  })

  it('a 511 AWS WAF captcha homepage (emag.ro) is a challenge, not a blocked run, and is never cached', async () => {
    const routes = healthySite()
    routes['/'] = () => ({ status: 511, body: AWS_CAPTCHA_PAGE, headers: { 'content-type': 'text/html' } })
    installFetch(routes)
    const db = storingD1()

    const { payload } = await runCheck({ CHECKS_DB: db })

    expect(payload.homepage).toMatchObject({ status: 511, outcome: 'challenge' })
    const engine = scoreChecks(evaluateSiteChecks(payload as unknown as SiteEvidence))
    expect(engine.blockedKind).toBeNull()
    expect(payload.fetchSummary.analysisStatus).not.toBe('blocked')
    expect(payload.fetchSummary.analysisStatus).toBe(engine.analysisStatus)
    expect(engine.checks.find((check) => check.id === 'reach.bot-detection')).toMatchObject({
      status: 'fail',
      evidence: 'HTTP 511, challenge marker "awswaf.com"',
    })
    expect(engine.naChecks.some((entry) => entry.reason === 'homepage-blocked')).toBe(true)
    expect(db.statements.filter(isCacheWrite)).toEqual([])
  })

  it('a 202 homepage with x-amzn-waf-action: challenge is gated like the engine gates it and never cached', async () => {
    const routes = healthySite()
    routes['/'] = () => ({ status: 202, body: '', headers: { 'x-amzn-waf-action': 'challenge' } })
    installFetch(routes)
    const db = storingD1()

    const { payload } = await runCheck({ CHECKS_DB: db })

    expect(payload.homepage).toMatchObject({ status: 202, outcome: 'challenge', headers: { 'x-amzn-waf-action': 'challenge' } })
    const engine = scoreChecks(evaluateSiteChecks(payload as unknown as SiteEvidence))
    expect(engine.analysisStatus).toBe('complete')
    expect(payload.fetchSummary.analysisStatus).toBe(engine.analysisStatus)
    expect(engine.checks.find((check) => check.id === 'reach.bot-detection')?.evidence).toBe(
      'HTTP 202, challenge marker "x-amzn-waf-action: challenge"'
    )
    expect(engine.naChecks.some((entry) => entry.reason === 'homepage-blocked')).toBe(true)
    // A challenge is per-IP and transient: the gated run is not pinned for three minutes.
    expect(db.statements.filter(isCacheWrite)).toEqual([])
    expect(payload.cache).toEqual({ hit: false, cachedAt: null, expiresAt: null })
  })

  it('a 202 with x-amzn-waf-action: challenge on a secondary file keeps the run out of the cache', async () => {
    const routes = healthySite()
    routes['/llms.txt'] = () => ({ status: 202, body: '', headers: { 'x-amzn-waf-action': 'challenge' } })
    installFetch(routes)
    const db = storingD1()

    const { payload } = await runCheck({ CHECKS_DB: db })

    expect(payload.homepage).toMatchObject({ status: 200, outcome: 'ok' })
    expect(payload.llmsTxt).toMatchObject({ status: 202, outcome: 'challenge', headers: { 'x-amzn-waf-action': 'challenge' } })
    expect(db.statements.filter(isCacheWrite)).toEqual([])
    expect(payload.cache).toEqual({ hit: false, cachedAt: null, expiresAt: null })
  })

  it('a clean homepage with a 202-challenged llms.txt and not-found probe: same outcomes and run status as core, probe unverified, never cached', async () => {
    const routes = healthySite()
    const awsChallenge = (body: string) => () => ({
      status: 202,
      body,
      headers: { 'content-type': 'text/html; charset=utf-8', 'x-amzn-waf-action': 'challenge' },
    })
    routes['/llms.txt'] = awsChallenge('<html><body>Verifying that you are human</body></html>')
    routes[PROBE_PATH] = awsChallenge('')
    installFetch(routes)
    const db = storingD1()

    const { payload } = await runCheck({ CHECKS_DB: db })

    expect(payload.homepage).toMatchObject({ status: 200, outcome: 'ok' })
    expect(payload.llmsTxt).toMatchObject({ status: 202, outcome: 'challenge' })
    expect(payload.notFoundProbe).toMatchObject({ status: 202, outcome: 'challenge' })
    for (const key of RESOURCE_KEYS) {
      const recorded = payload[key]
      if (recorded) {
        expect(recorded.outcome, key).toBe(classifyResource(recorded as unknown as SiteEvidence['homepage']))
      }
    }
    const engine = scoreChecks(evaluateSiteChecks(payload as unknown as SiteEvidence))
    expect(engine.analysisStatus).toBe('partial')
    expect(payload.fetchSummary.analysisStatus).toBe(engine.analysisStatus)
    expect(payload.fetchSummary.unverified).toEqual(['notFoundProbe'])
    expect(engine.unverifiedChecks).toEqual(['nav.not-found'])
    expect(engine.checks.find((check) => check.id === 'nav.not-found')).toMatchObject({
      status: 'unverified',
      reason: 'probe-challenged',
    })
    // llms.txt reads like a 403 Cloudflare challenge does: a challenge, never "absent".
    const llms = engine.checks.find((check) => check.id === 'llms.exists')
    expect(llms).toMatchObject({
      status: 'fail',
      evidence: 'llms.txt answered HTTP 202 with a bot challenge (x-amzn-waf-action: challenge)',
      challenge: { resource: 'llmsTxt', status: 202, marker: 'x-amzn-waf-action: challenge' },
    })
    expect(engine.checks.find((check) => check.id === 'reach.bot-detection')?.status).toBe('pass')
    expect(db.statements.filter(isCacheWrite)).toEqual([])
    expect(payload.cache).toEqual({ hit: false, cachedAt: null, expiresAt: null })
  })

  // The worker's classifyResource, findChallengeHeader and findChallengeMarker are
  // structurally identical to core's: run straight from the worker source over shared
  // inputs, edge cases included, each answer checked against core and against the
  // expected outcome.
  it.each(CLASSIFY_PARITY_CASES)('classifies $name exactly as core ($outcome)', ({ resource, outcome, marker }) => {
    expect(classifyResource(resource as unknown as SiteEvidence['homepage'])).toBe(outcome)
    expect(WORKER_CLASSIFIER.classifyResource(resource)).toBe(outcome)
    expect(WORKER_CLASSIFIER.findChallengeMarker(resource)).toBe(findChallengeMarker(resource as unknown as SiteEvidence['homepage']))
    expect(WORKER_CLASSIFIER.findChallengeMarker(resource)).toBe(marker)
    expect(WORKER_CLASSIFIER.findChallengeHeader(resource)).toBe(findChallengeHeader(resource as unknown as SiteEvidence['homepage']))
  })

  it('C18: d1Statements counts the cache write, in the live response and in the cached copy', async () => {
    installFetch(healthySite())
    const db = storingD1()
    const cachedValues: string[] = []
    const prepare = db.prepare
    db.prepare = (sql: string) => {
      const statement = prepare(sql)
      if (!isCacheWrite(sql.replace(/\s+/g, ' ').trim())) return statement
      return {
        ...statement,
        bind: (...values: unknown[]) => {
          cachedValues.push(...values.filter((value): value is string => typeof value === 'string' && value.startsWith('{')))
          return statement.bind(...values)
        },
      }
    }

    const { payload } = await runCheck({ CHECKS_DB: db })

    expect(db.statements.filter(isCacheWrite)).toHaveLength(1)
    expect(payload.fetchSummary.d1Statements).toBe(db.statements.length)
    expect(cachedValues).toHaveLength(1)
    expect((JSON.parse(cachedValues[0]) as CheckPayload).fetchSummary.d1Statements).toBe(payload.fetchSummary.d1Statements)
  })

  it('cancels the body of a followed 3xx without a Location header', async () => {
    let cancelled = false
    const routes = healthySite()
    routes['/llms.txt'] = () => ({
      status: 302,
      bodyStream: () =>
        new ReadableStream<Uint8Array>({
          pull: (controller) => controller.enqueue(new TextEncoder().encode('moved')),
          cancel: () => {
            cancelled = true
          },
        }),
    })
    installFetch(routes)

    const { payload } = await runCheck()

    expect(payload.llmsTxt).toMatchObject({ status: 302, error: 'Redirect response had no Location header.' })
    expect(cancelled).toBe(true)
  })

  it('cancels the body of a followed 3xx whose Location is unsafe or cannot be parsed', async () => {
    for (const [location, error] of [
      ['https://127.0.0.1/llms.txt', 'Request was blocked by checker safety rules.'],
      ['http://[::1', 'Request failed.'],
    ]) {
      let cancelled = false
      const routes = healthySite()
      routes['/llms.txt'] = () => ({
        status: 302,
        headers: { location },
        bodyStream: () =>
          new ReadableStream<Uint8Array>({
            pull: (controller) => controller.enqueue(new TextEncoder().encode('moved')),
            cancel: () => {
              cancelled = true
            },
          }),
      })
      installFetch(routes)

      const { payload } = await runCheck()

      expect(payload.llmsTxt, location).toMatchObject({ status: 0, error })
      expect(cancelled, location).toBe(true)
    }
  })

  it('C19: a probe 3xx without a Location header is a completed answer, never an error', async () => {
    const routes = healthySite()
    routes[PROBE_PATH] = () => ({ status: 302, body: '', headers: { 'content-type': 'text/html' } })
    installFetch(routes)

    const { payload } = await runCheck()

    expect(payload.notFoundProbe).toMatchObject({ status: 302, ok: false, body: null, outcome: 'http-error' })
    expect(payload.notFoundProbe?.error ?? null).toBeNull()
    expect(payload.fetchSummary.unverified).toEqual([])
  })

  it('reports a run whose homepage never completes as blocked and still records the other resources', async () => {
    const routes = healthySite()
    routes['/'] = () => ({ status: 0, never: true })
    installFetch(routes)

    const { payload } = await runCheck()

    expect(payload.homepage).toMatchObject({
      status: 0,
      error: 'Request timed out.',
      outcome: 'unverified',
      durationMs: 10_000,
    })
    expect(payload.fetchSummary.analysisStatus).toBe('blocked')
    expect(payload.fetchSummary.unverified).toEqual(['homepage'])
    expect(payload.fetchSummary.samplePageUrl).toBeNull()
    expect(payload.samplePage).toBeNull()
    expect(payload.samplePageMarkdown).toBeNull()
    expect(payload.robotsTxt.outcome).toBe('ok')
    // homepage, robots, probe, llms, index.md, sitemap
    expect(payload.fetchSummary.fetches).toBe(6)
  })

  it('answers 400 invalid_request only for a rejected URL and 500 checker_error for an internal failure', async () => {
    installFetch(healthySite())

    const bad = await worker.fetch(
      new Request('https://agentmarkup.dev/api/check?url=http%3A%2F%2Flocalhost%2F'),
      {}
    )
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({
      error: 'Enter a public http:// or https:// website URL.',
      code: 'invalid_request',
    })

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Only the cache read fails: a failing rate-limit statement answers 503 (SEC-04).
    const db = storingD1({
      failOn: (sql) => (sql.includes('SELECT response_json') ? 'D1_ERROR: database is locked' : null),
    })
    const broken = await worker.fetch(apiRequest(CHECK_URL, { ip: nextClientIp() }), { CHECKS_DB: db })
    expect(broken.status).toBe(500)
    expect(broken.headers.get('content-type')).toContain('application/json')
    const body = (await broken.json()) as { error: string; code: string }
    expect(body.code).toBe('checker_error')
    expect(body.error).not.toContain('D1_ERROR')
    expect(errorSpy).toHaveBeenCalledWith('checker request failed', expect.any(Error))
  })

  it('runs the retention cleanup at most once per five minutes per isolate', async () => {
    installFetch(healthySite())
    // Make a cleanup due regardless of what earlier tests in this file did.
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS + 1)

    const first = storingD1()
    await runCheck({ CHECKS_DB: first })
    expect(first.statements.filter(isRetentionDelete)).toHaveLength(3)

    const second = storingD1()
    await runCheck({ CHECKS_DB: second })
    expect(second.statements.filter(isRetentionDelete)).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS)
    const third = storingD1()
    await runCheck({ CHECKS_DB: third })
    expect(third.statements.filter(isRetentionDelete)).toHaveLength(3)
  })
})

describe('SEC-01: the submitted URL stays with its caller', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('SEC-01: a second caller never receives the first caller\'s submitted URL, and D1 never stores it', async () => {
    const freshWorker = await loadWorker()
    const db = storingD1()
    installSite()
    const inputs = [
      'https://example.com/?token=SECRET_Q',
      'https://example.com/reset/SECRET_P#SECRET_F',
      '  EXAMPLE.com/SECRET_WS?x=1  ',
    ]
    const requests = [
      apiRequest('/api/check', { ip: '198.51.100.1', body: { url: inputs[0] } }),
      apiRequest('/api/check', { ip: '198.51.100.2', body: new URLSearchParams({ url: inputs[1] }) }),
      apiRequest(`/api/check?${new URLSearchParams({ url: inputs[2] })}`, { ip: '198.51.100.3' }),
    ]

    const seen: Array<{ status: number; hit: boolean; normalizedFrom: string | null }> = []
    for (const request of requests) {
      const response = await freshWorker.fetch(request, { CHECKS_DB: db })
      const body = (await response.json()) as CheckPayload & { normalizedFrom: string | null }
      seen.push({ status: response.status, hit: body.cache.hit, normalizedFrom: body.normalizedFrom })
    }
    const other = await freshWorker.fetch(
      apiRequest('/api/check?url=example.com', { ip: '203.0.113.2' }),
      { CHECKS_DB: db }
    )
    const otherText = await other.text()
    const otherBody = JSON.parse(otherText) as CheckPayload & { normalizedFrom: string | null }

    // Soft: one run shows every place the input reaches.
    expect.soft(otherText).not.toMatch(/SECRET/)
    expect.soft(db.dump()).not.toMatch(/SECRET/)
    expect(otherBody.cache.hit).toBe(true)
    expect(otherBody.normalizedFrom).toBe('example.com')
    // Each caller still gets their own input back, from a live run and from the cache.
    expect(seen).toEqual([
      { status: 200, hit: false, normalizedFrom: inputs[0] },
      { status: 200, hit: true, normalizedFrom: inputs[1] },
      { status: 200, hit: true, normalizedFrom: inputs[2].trim() },
    ])
    expect(db.rows('checker_checks').map((row) => row.requested_input)).toEqual(['https://example.com/'])
  })

  it('SEC-01: a cache row written before the fix is served without its stored normalizedFrom', async () => {
    const freshWorker = await loadWorker()
    const db = storingD1()
    const calls = installSite()
    db.raw
      .prepare('INSERT INTO checker_cache (normalized_url, response_json, cached_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(
        'https://example.com/',
        JSON.stringify({
          targetUrl: 'https://example.com/',
          normalizedFrom: 'https://example.com/?token=SECRET_OLD',
          cache: { hit: false },
        }),
        new Date().toISOString(),
        new Date(Date.now() + 60_000).toISOString()
      )

    const response = await freshWorker.fetch(
      apiRequest('/api/check?url=https%3A%2F%2Fexample.com%2F', { ip: '203.0.113.2' }),
      { CHECKS_DB: db }
    )
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(calls).toEqual([])
    expect(text).not.toMatch(/SECRET/)
    expect((JSON.parse(text) as { normalizedFrom: string | null }).normalizedFrom).toBeNull()
  })

  it('SEC-01: readCachedResponse itself drops a stored normalizedFrom', async () => {
    // Both handlers set the field again, so only a direct call shows this second lock.
    const readCachedResponse = runInNewContext(
      `${WORKER_SOURCE.replace(/^export default /m, 'const worker = ')}\n;readCachedResponse`,
      { URL, TextEncoder, TextDecoder, console }
    ) as (env: unknown, key: string, protection: unknown, budget: unknown) => Promise<Record<string, unknown> | null>
    const db = storingD1()
    db.raw
      .prepare('INSERT INTO checker_cache (normalized_url, response_json, cached_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(
        'https://example.com/',
        JSON.stringify({ targetUrl: 'https://example.com/', normalizedFrom: 'https://example.com/?token=SECRET_OLD' }),
        new Date().toISOString(),
        new Date(Date.now() + 60_000).toISOString()
      )

    const cached = await readCachedResponse({ CHECKS_DB: db }, 'https://example.com/', {}, { d1: 0 })

    expect(cached).toMatchObject({ targetUrl: 'https://example.com/', cache: { hit: true } })
    expect(cached).not.toHaveProperty('normalizedFrom')
  })

  it('SEC-01: a check that redirects to another host stores the submitted root and caches no input under either key', async () => {
    const freshWorker = await loadWorker()
    const db = storingD1()
    installSite((url) =>
      url.hostname === 'example.com' && url.pathname === '/'
        ? new Response(null, { status: 301, headers: { location: 'https://www.example.com/' } })
        : undefined
    )

    const response = await freshWorker.fetch(
      apiRequest('/api/check', { ip: '198.51.100.1', body: { url: 'http://example.com/a/SECRET?b' } }),
      { CHECKS_DB: db }
    )
    const body = (await response.json()) as { targetUrl: string; normalizedFrom: string | null }

    expect(body).toMatchObject({
      targetUrl: 'https://www.example.com/',
      normalizedFrom: 'http://example.com/a/SECRET?b',
    })
    const cacheRows = db.rows('checker_cache')
    expect(cacheRows.map((row) => row.normalized_url).sort()).toEqual([
      'http://example.com/',
      'https://www.example.com/',
    ])
    for (const row of cacheRows) {
      expect.soft(row.response_json).not.toMatch(/SECRET/)
      expect.soft(JSON.parse(String(row.response_json))).not.toHaveProperty('normalizedFrom')
    }
    expect(db.rows('checker_checks')).toMatchObject([
      { requested_input: 'http://example.com/', normalized_url: 'https://www.example.com/' },
    ])
  })
})

describe('NEW-12: the cache row of the target root', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const ROOT_HTML = '<html><head><title>Real root</title></head><body><h1>Real root</h1></body></html>'
  const ALTERNATE_HTML = '<html><head><title>Alternate</title></head><body><h1>Alternate view</h1></body></html>'

  /** Runs checks against one database; `redirects` maps a URL to the Location it answers with. */
  const setup = async (redirects: Record<string, string>) => {
    const calls = installSite((url) => {
      const location = redirects[url.toString()]
      if (location) return new Response(null, { status: 302, headers: { location } })
      if (url.pathname === '/' && url.search) {
        return new Response(ALTERNATE_HTML, { headers: { 'content-type': 'text/html' } })
      }
      if (url.pathname === '/') return new Response(ROOT_HTML, { headers: { 'content-type': 'text/html' } })
      if (url.pathname === '/u/mallory') {
        return new Response('<html><body><h1>Deep page</h1></body></html>', { headers: { 'content-type': 'text/html' } })
      }
      return undefined
    })
    const freshWorker = await loadWorker()
    const db = storingD1()
    const check = async (url: string) => {
      const response = await freshWorker.fetch(apiRequest('/api/check', { ip: nextClientIp(), body: { url } }), {
        CHECKS_DB: db,
      })
      expect(response.status).toBe(200)
      return (await response.json()) as CheckPayload & { targetUrl: string }
    }
    const keys = () => db.rows('checker_cache').map((row) => row.normalized_url).sort()
    return { calls, check, keys, db }
  }

  it.each([
    ['a deep page', 'https://victim.example.org/u/mallory'],
    ['the root', 'https://victim.example.org/'],
  ])('NEW-12: a redirect to %s of another host leaves one row and never answers for that host', async (_name, location) => {
    const { calls, check, keys } = await setup({ 'https://a1.example.com/': location })

    const redirected = await check('https://a1.example.com/')
    expect(redirected.targetUrl).toBe('https://victim.example.org/')
    expect(redirected.cache.cachedAt).not.toBeNull()
    expect.soft(keys()).toEqual(['https://a1.example.com/'])
    calls.length = 0

    const direct = await check('https://victim.example.org/')
    expect(direct.cache.hit).toBe(false)
    expect(calls).toContain('https://victim.example.org/')
    expect(direct.homepage).toMatchObject({
      requestedUrl: 'https://victim.example.org/',
      finalUrl: 'https://victim.example.org/',
      body: ROOT_HTML,
    })
  })

  it('NEW-12: a redirect to a deep page of the same host leaves one row', async () => {
    const { check, keys } = await setup({ 'https://example.com/': 'https://www.example.com/u/mallory' })

    const redirected = await check('https://example.com/')
    expect(redirected.cache.cachedAt).not.toBeNull()
    expect(keys()).toEqual(['https://example.com/'])
    expect((await check('https://www.example.com/')).cache.hit).toBe(false)
  })

  it.each([
    ['https://example.com/', 'https://www.example.com/'],
    ['http://example.com/', 'https://example.com/'],
  ])('NEW-12: a root redirect on the same host (%s to %s) answers both roots from the cache', async (from, to) => {
    const { calls, check, keys } = await setup({ [from]: to })

    const live = await check(from)
    expect(live.homepage).toMatchObject({ requestedUrl: from, finalUrl: to })
    expect(keys()).toEqual([from, to].sort())
    calls.length = 0

    const target = await check(to)
    const submitted = await check(from)
    expect(calls).toEqual([])
    expect([target, submitted].map(({ cache }) => cache.hit)).toEqual([true, true])
    // Each row names the root it is stored for, not the first caller's.
    expect(target.homepage).toEqual({ ...live.homepage, requestedUrl: to })
    expect(submitted.homepage).toEqual(live.homepage)
  })

  it.each([
    ['a query', 'https://example.com/?view=alternate'],
    ['an empty query', 'https://example.com/?'],
    ['a fragment', 'https://example.com/#alternate'],
    ['a query on www', 'https://www.example.com/?view=alternate'],
  ])('W-ALIAS: a redirect to the root path with %s leaves one row and never answers for the root', async (_name, location) => {
    const root = new URL('/', location).toString()
    const { calls, check, keys } = await setup({ 'http://example.com/': location })

    const redirected = await check('http://example.com/')
    expect(redirected.targetUrl).toBe(root)
    expect(redirected.homepage).toMatchObject({
      requestedUrl: 'http://example.com/',
      finalUrl: location,
      body: location.includes('?view') ? ALTERNATE_HTML : ROOT_HTML,
    })
    expect(redirected.cache.cachedAt).not.toBeNull()
    expect.soft(keys()).toEqual(['http://example.com/'])
    calls.length = 0

    const direct = await check(root)
    expect(direct.cache.hit).toBe(false)
    expect(calls).toContain(root)
    expect(direct.homepage).toMatchObject({ requestedUrl: root, finalUrl: root, body: ROOT_HTML })
  })

  it('R-ALIAS-USERINFO: a redirect to the root with credentials is refused, as credentials in the input are', async () => {
    const location = 'https://user:secret@example.com/'
    const { calls, check, keys, db } = await setup({ 'http://example.com/': location })

    const redirected = await check('http://example.com/')

    // The hop is not requested, so no row is stored under a key no direct check can ask for.
    expect(calls.filter((url) => url.includes('@'))).toEqual([])
    expect(redirected.targetUrl).toBe('http://example.com/')
    expect(redirected.homepage).toMatchObject({ error: 'Request was blocked by checker safety rules.' })
    expect(keys().filter((key) => String(key).includes('@'))).toEqual([])
    expect(JSON.stringify(redirected)).not.toContain('secret')
    expect(db.dump()).not.toContain('secret')
  })
})

describe('WRK-ERRTEXT: a storage error stays on the server', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('WRK-ERRTEXT: a failed history write reports a fixed reason to the caller and nothing of it to the next caller from the cache', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    installSite()
    const freshWorker = await loadWorker()
    const d1Text = 'D1_ERROR: MARKER_B no such column'
    const db = storingD1({ failOn: (sql) => (sql.includes('INSERT INTO checker_checks') ? d1Text : null) })
    const responses: Array<{ status: number; text: string }> = []
    for (const ip of ['198.51.100.1', '203.0.113.2']) {
      const response = await freshWorker.fetch(apiRequest('/api/check?url=example.com', { ip }), { CHECKS_DB: db })
      responses.push({ status: response.status, text: await response.text() })
    }
    const [first, second] = responses.map(({ text }) => JSON.parse(text) as CheckPayload)

    // Soft: one run shows every place the text reaches.
    for (const { status, text } of responses) {
      expect.soft(status).toBe(200)
      expect.soft(text).not.toMatch(/MARKER|D1_ERROR/)
    }
    expect.soft(db.dump()).not.toMatch(/MARKER|D1_ERROR/)
    expect(first.storage).toEqual({ persisted: false, reason: 'database-write-failed' })
    expect(second.cache.hit).toBe(true)
    expect(second.storage).toEqual({ persisted: false, reason: 'served-from-cache' })
    expect(errorSpy).toHaveBeenCalledWith(
      'checker history write failed',
      expect.objectContaining({ message: d1Text })
    )
  })
})

describe('TEST-01: a successful check', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  type Body = CheckPayload & {
    targetUrl: string
    fetchedAt: string
    protection: { remainingChecks: number }
  }
  type Db = ReturnType<typeof storingD1>

  /** Status and outcome of every resource in a payload. */
  const outcomes = (body: Body) => RESOURCE_KEYS.map((key) => [key, body[key]?.status, body[key]?.outcome])

  const insertCacheRow = (db: Db, key: string, json: string, expiresInMs: number) =>
    db.raw
      .prepare('INSERT INTO checker_cache (normalized_url, response_json, cached_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(key, json, new Date(Date.now() - 600_000).toISOString(), new Date(Date.now() + expiresInMs).toISOString())

  it('TEST-01: POST JSON, POST form and the /api/v1 alias run the same successful check', async () => {
    const calls = installSite()
    const freshWorker = await loadWorker()
    const requests = [
      apiRequest('/api/check?url=example.com', { ip: nextClientIp() }),
      apiRequest('/api/check', { ip: nextClientIp(), body: { url: 'example.com' } }),
      apiRequest('/api/check', { ip: nextClientIp(), body: new URLSearchParams({ url: 'example.com' }) }),
      apiRequest('/api/v1/check', { ip: nextClientIp(), body: { url: 'example.com' } }),
    ]
    const runs: unknown[] = []
    for (const request of requests) {
      calls.length = 0
      // A database per request, so every run is a live one.
      const response = await freshWorker.fetch(request, { CHECKS_DB: storingD1() })
      const body = (await response.json()) as Body
      runs.push({
        status: response.status,
        hit: body.cache.hit,
        targetUrl: body.targetUrl,
        resources: outcomes(body),
        calls: [...calls].sort(),
      })
    }

    expect(runs[0]).toMatchObject({ status: 200, hit: false, targetUrl: 'https://example.com/' })
    expect((runs[0] as { calls: string[] }).calls).toContain('https://example.com/robots.txt')
    expect(runs.slice(1)).toEqual([runs[0], runs[0], runs[0]])
  })

  it("TEST-01: a successful check reports the caller's quota in the body and the headers", async () => {
    installSite()
    const freshWorker = await loadWorker()
    const db = storingD1()
    const ip = nextClientIp()
    for (const [index, remaining] of [9, 8, 7].entries()) {
      const response = await freshWorker.fetch(apiRequest(`/api/check?url=site${index}.example.com`, { ip }), {
        CHECKS_DB: db,
      })
      const body = (await response.json()) as Body
      expect(response.status).toBe(200)
      expect(body.protection.remainingChecks).toBe(remaining)
      expect(response.headers.get('ratelimit-remaining')).toBe(String(remaining))
      expect(response.headers.get('ratelimit-limit')).toBe('10')
      expect(response.headers.get('ratelimit-policy')).toContain('q=10;w=600')
    }
  })

  it("TEST-01: a cache hit makes no outbound request, costs one slot and carries the second caller's protection data", async () => {
    const calls = installSite()
    const freshWorker = await loadWorker()
    const db = storingD1()
    const first = nextClientIp()
    const run = async (ip: string, target: string) => {
      const response = await freshWorker.fetch(apiRequest(`/api/check?url=${target}`, { ip }), { CHECKS_DB: db })
      expect(response.status).toBe(200)
      return { headers: response.headers, body: (await response.json()) as Body }
    }
    const live = await run(first, 'example.com')
    expect(live.body.cache.hit).toBe(false)
    // An answer is reused for three minutes, as the Privacy page says.
    expect(Date.parse(live.body.cache.expiresAt ?? '') - Date.parse(live.body.fetchedAt)).toBe(180_000)
    calls.length = 0

    const other = await run(nextClientIp(), 'example.com')
    const again = await run(first, 'example.com')

    expect(calls).toEqual([])
    const [row] = db.rows('checker_cache')
    expect(other.body.cache).toEqual({ hit: true, cachedAt: row.cached_at, expiresAt: row.expires_at })
    expect(outcomes(other.body)).toEqual(outcomes(live.body))
    // Each caller sees their own quota, and the hit used one slot of it.
    expect([other, again].map(({ body }) => body.protection.remainingChecks)).toEqual([9, 8])
    expect([other, again].map(({ headers }) => headers.get('ratelimit-remaining'))).toEqual(['9', '8'])
    expect(db.rows('checker_request_events')).toHaveLength(3)
    expect(db.rows('checker_checks')).toHaveLength(1)
    expect(row.cached_at).toBe(live.body.fetchedAt)
    expect(row.expires_at).toBe(live.body.cache.expiresAt)
  })

  it('W10: a cache hit reports that nothing was stored for its caller, and the cached copy holds no storage field', async () => {
    installSite()
    const freshWorker = await loadWorker()
    const db = storingD1()
    const run = async () => {
      const response = await freshWorker.fetch(apiRequest('/api/check?url=example.com', { ip: nextClientIp() }), {
        CHECKS_DB: db,
      })
      return (await response.json()) as Body
    }

    const live = await run()
    expect(live).toMatchObject({ cache: { hit: false }, storage: { persisted: true, binding: 'CHECKS_DB' } })
    const cached = await run()

    expect(db.rows('checker_checks')).toHaveLength(1)
    expect(cached.cache.hit).toBe(true)
    expect.soft(cached.storage).toEqual({ persisted: false, reason: 'served-from-cache' })
    expect.soft(JSON.parse(String(db.rows('checker_cache')[0].response_json))).not.toHaveProperty('storage')
  })

  it('W10: a cache row written before the fix is served without its stored storage field', async () => {
    const calls = installSite()
    const freshWorker = await loadWorker()
    const db = storingD1()
    insertCacheRow(
      db,
      'https://example.com/',
      JSON.stringify({ targetUrl: 'https://example.com/', storage: { persisted: true, binding: 'CHECKS_DB' } }),
      60_000
    )

    const response = await freshWorker.fetch(apiRequest('/api/check?url=example.com', { ip: nextClientIp() }), {
      CHECKS_DB: db,
    })

    expect(calls).toEqual([])
    expect(((await response.json()) as Body).storage).toEqual({ persisted: false, reason: 'served-from-cache' })
  })

  it('TEST-01: the cleanup deletes request events after 24 hours, history after 30 days and expired cache rows', async () => {
    installSite()
    const freshWorker = await loadWorker()
    const db = storingD1()
    const MINUTE = 60_000
    const DAY = 24 * 60 * MINUTE
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
    const addEvent = db.raw.prepare(
      'INSERT INTO checker_request_events (ip_hash, normalized_url, requested_at) VALUES (?, ?, ?)'
    )
    const addCheck = db.raw.prepare(
      'INSERT INTO checker_checks (requested_input, normalized_url, origin, checked_at, homepage_status, llms_status, robots_status) VALUES (?, ?, ?, ?, 200, 200, 200)'
    )
    for (const [name, offset] of [['kept', -MINUTE], ['aged', MINUTE]] as const) {
      addEvent.run(name, 'https://old.example/', ago(DAY + offset))
      addCheck.run(name, 'https://old.example/', 'https://old.example', ago(30 * DAY + offset))
      insertCacheRow(db, name, '{}', -offset)
    }

    const response = await freshWorker.fetch(apiRequest('/api/check?url=example.com', { ip: nextClientIp() }), {
      CHECKS_DB: db,
    })

    expect(response.status).toBe(200)
    expect(db.rows('checker_request_events').map((row) => row.ip_hash)).toEqual(['kept', expect.stringMatching(/^[0-9a-f]{64}$/)])
    expect(db.rows('checker_checks').map((row) => row.requested_input)).toEqual(['kept', 'https://example.com/'])
    expect(db.rows('checker_cache').map((row) => row.normalized_url).sort()).toEqual(['https://example.com/', 'kept'])
  })

  it('TEST-01: the history row holds the roots and the four status codes', async () => {
    // A different status per resource, so a swapped column shows.
    installSite((url) => {
      if (url.protocol === 'http:') {
        return new Response(null, { status: 301, headers: { location: 'https://example.com/' } })
      }
      const status = { '/llms.txt': 404, '/robots.txt': 410, '/sitemap.xml': 500 }[url.pathname]
      return status ? new Response('no', { status, headers: { 'content-type': 'text/plain' } }) : undefined
    })
    const freshWorker = await loadWorker()
    const db = storingD1()
    const response = await freshWorker.fetch(
      apiRequest('/api/check', { ip: nextClientIp(), body: { url: 'http://example.com/a/b?c=d' } }),
      { CHECKS_DB: db }
    )
    const body = (await response.json()) as Body

    expect(response.status).toBe(200)
    expect(body.storage).toEqual({ persisted: true, binding: 'CHECKS_DB' })
    expect(db.rows('checker_checks')).toEqual([
      {
        id: 1,
        requested_input: 'http://example.com/',
        normalized_url: 'https://example.com/',
        origin: 'https://example.com',
        checked_at: body.fetchedAt,
        homepage_status: 200,
        llms_status: 404,
        robots_status: 410,
        sitemap_status: 500,
        created_at: expect.any(String),
      },
    ])
  })

  it('TEST-01: an expired cache row is not served and a corrupt one is deleted', async () => {
    const calls = installSite((url) =>
      // An incomplete run writes no cache row, so only the delete can remove the corrupt one.
      url.hostname === 'corrupt.example.com' && url.pathname === '/robots.txt'
        ? new Response('no', { status: 500 })
        : undefined
    )
    const freshWorker = await loadWorker()
    const db = storingD1()
    const run = async (target: string) => {
      const response = await freshWorker.fetch(apiRequest(`/api/check?url=${target}`, { ip: nextClientIp() }), {
        CHECKS_DB: db,
      })
      return { status: response.status, body: (await response.json()) as Body }
    }
    // The first request runs the storage cleanup, which would remove the expired row itself.
    await run('warmup.example.com')
    db.raw.exec('DELETE FROM checker_cache')
    insertCacheRow(db, 'https://example.com/', JSON.stringify({ targetUrl: 'https://stale.example/' }), -1000)
    insertCacheRow(db, 'https://corrupt.example.com/', '{"targetUrl":', 60_000)
    calls.length = 0

    const expired = await run('example.com')
    expect(expired).toMatchObject({
      status: 200,
      body: { targetUrl: 'https://example.com/', cache: { hit: false }, homepage: { status: 200 } },
    })
    expect(calls[0]).toBe('https://example.com/')
    const replaced = db.rows('checker_cache').find((row) => row.normalized_url === 'https://example.com/')
    expect(replaced?.expires_at).toBe(expired.body.cache.expiresAt)
    calls.length = 0

    const corrupt = await run('corrupt.example.com')
    expect(corrupt).toMatchObject({
      status: 200,
      body: { targetUrl: 'https://corrupt.example.com/', cache: { hit: false }, homepage: { status: 200 } },
    })
    expect(calls[0]).toBe('https://corrupt.example.com/')
    expect(db.rows('checker_cache').map((row) => row.normalized_url)).toEqual(['https://example.com/'])
  })
})
