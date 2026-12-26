// @vitest-environment node
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  apiRequest,
  installSite,
  loadWorker,
  nextClientIp,
  storingD1,
  tally,
  type D1Statement,
  type Row,
  type WorkerModule,
} from './helpers/worker-harness'

type Env = Record<string, unknown>

const SITEVERIFY = 'challenges.cloudflare.com'

/** One GET check. Every caller names its own target, so the shared cache never answers. */
const check = (worker: WorkerModule, env: Env, ip: string, target: string, token?: string) =>
  worker.fetch(
    apiRequest(`/api/check?${new URLSearchParams({ url: target, ...(token ? { turnstileToken: token } : {}) })}`, {
      ip,
    }),
    env
  )

const times = <T>(count: number, run: (index: number) => T): T[] => Array.from({ length: count }, (_, i) => run(i))

async function sequentially<T>(count: number, run: (index: number) => Promise<T>): Promise<T[]> {
  const results: T[] = []
  for (let i = 0; i < count; i += 1) results.push(await run(i))
  return results
}

const turnstileEnv = (extra: Env): Env => ({
  CHECKER_TURNSTILE_SITE_KEY: 'site-key',
  CHECKER_TURNSTILE_SECRET_KEY: 'secret-key',
  ...extra,
})

const eventRows = (db: ReturnType<typeof storingD1>) => db.rows('checker_request_events')

/**
 * Lets a test answer the count that a request without a token reads before it reserves.
 * Only that read calls first(); the same SELECT inside the reservation batch does not.
 * `answer` returns undefined to let the database answer.
 */
function interceptCountRead(db: ReturnType<typeof storingD1>, answer: () => Promise<Row | null> | undefined) {
  const prepare = db.prepare
  const wrap = (inner: D1Statement): D1Statement => ({
    ...inner,
    bind: (...values) => wrap(inner.bind(...values)),
    first: () => answer() ?? inner.first(),
  })
  db.prepare = (sql) => (/^\s*SELECT\s+COUNT/.test(sql) ? wrap(prepare(sql)) : prepare(sql))
}

describe('SEC-04: the rate limit is atomic', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('SEC-04: 20 concurrent checks from one client allow exactly 10 and write exactly 10 event rows', async () => {
    const calls = installSite()
    await check(await loadWorker(), { CHECKS_DB: storingD1() }, '192.0.2.1', 'reference.example.com')
    const fetchesPerCheck = calls.length
    expect(fetchesPerCheck).toBeGreaterThan(0)
    calls.length = 0

    const worker = await loadWorker()
    const db = storingD1({ latency: 'macrotask' })
    const responses = await Promise.all(
      times(20, (i) => check(worker, { CHECKS_DB: db }, '192.0.2.1', `site${i}.example.com`))
    )

    expect(tally(responses)).toEqual({ 200: 10, 429: 10 })
    expect(eventRows(db)).toHaveLength(10)
    const remaining = responses
      .filter(({ status }) => status === 200)
      .map(({ headers }) => Number(headers.get('ratelimit-remaining')))
    expect(remaining.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    const refused = responses.find(({ status }) => status === 429)
    expect(Number(refused?.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(calls).toHaveLength(10 * fetchesPerCheck)
  })

  it('SEC-04: 20 concurrent security scans and checks mixed share the same 10 slots', async () => {
    installSite()
    const worker = await loadWorker()
    const db = storingD1({ latency: 'macrotask' })
    const responses = await Promise.all(
      times(20, (i) =>
        i % 2
          ? check(worker, { CHECKS_DB: db }, '192.0.2.2', `site${i}.example.com`)
          : worker.fetch(
              apiRequest('/api/security-scan', { ip: '192.0.2.2', body: { url: `site${i}.example.com` } }),
              { CHECKS_DB: db }
            )
      )
    )

    expect(tally(responses)).toEqual({ 200: 10, 429: 10 })
    expect(eventRows(db)).toHaveLength(10)
  })

  it('SEC-04: the Turnstile threshold is applied to the reserved position under concurrency', async () => {
    const calls = installSite()
    const worker = await loadWorker()
    const db = storingD1({ latency: 'macrotask' })
    const env = turnstileEnv({ CHECKS_DB: db })
    const responses = await Promise.all(times(20, (i) => check(worker, env, '192.0.2.3', `site${i}.example.com`)))

    const counts = tally(responses)
    expect(counts[200]).toBe(5)
    expect((counts[403] ?? 0) + (counts[429] ?? 0)).toBe(15)
    expect(counts[403]).toBeGreaterThanOrEqual(5)
    expect(eventRows(db)).toHaveLength(5)

    // The refused requests carried no token, so they gave their slots back.
    const later = await check(worker, env, '192.0.2.3', 'later.example.com')
    expect(later.status).toBe(403)
    expect(await later.json()).toMatchObject({ code: 'verification_required', turnstileRequired: true })
    expect(calls.filter((url) => url.includes(SITEVERIFY))).toHaveLength(0)
  })

  it('SEC-04: the 11th sequential request is refused with retry-after and writes no row', async () => {
    installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const responses = await sequentially(13, (i) =>
      check(worker, { CHECKS_DB: db }, '192.0.2.4', `site${i}.example.com`)
    )

    expect(responses.map(({ status }) => status)).toEqual([...times(10, () => 200), 429, 429, 429])
    expect(eventRows(db)).toHaveLength(10)
    const body = (await responses[10].json()) as { code: string; retryAfterSeconds: number }
    expect(body.code).toBe('rate_limited')
    expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(1)
    expect(body.retryAfterSeconds).toBeLessThanOrEqual(600)
    expect(responses[10].headers.get('retry-after')).toBe(String(body.retryAfterSeconds))
    expect(responses[10].headers.get('ratelimit-remaining')).toBe('0')
  })

  it('SEC-04: a check stops counting 10 minutes after it was made, and not before', async () => {
    installSite()
    const worker = await loadWorker()
    const env = { CHECKS_DB: storingD1() }
    const start = Date.now()
    const checkAt = (minutes: number, target: string) => {
      vi.setSystemTime(start + minutes * 60_000)
      return check(worker, env, '192.0.2.6', target)
    }
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    await sequentially(9, (i) => checkAt(0, `site${i}.example.com`))
    expect((await checkAt(2, 'tenth.example.com')).status).toBe(200)
    expect((await checkAt(9.9, 'early.example.com')).status).toBe(429)

    // The nine checks of minute 0 have aged out, the one of minute 2 still counts.
    const later = await checkAt(10.1, 'later.example.com')
    expect(later.status).toBe(200)
    expect(later.headers.get('ratelimit-remaining')).toBe('8')
  })

  it('SEC-04: a 403 verification_required answer states the quota that is left', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    installSite((url) => (url.hostname === SITEVERIFY ? Response.json({ success: false }) : undefined))
    const worker = await loadWorker()
    let failDelete = false
    const db = storingD1({
      failOn: (sql) => (failDelete && sql.includes('WHERE id = ?') ? 'D1_ERROR: delete failed' : null),
    })
    let staleRead = false
    interceptCountRead(db, () => (staleRead ? Promise.resolve({ request_count: 0 }) : undefined))
    const env = turnstileEnv({ CHECKS_DB: db })
    await sequentially(5, (i) => check(worker, env, '192.0.2.7', `site${i}.example.com`))
    const refuse = async (token?: string) => {
      const response = await check(worker, env, '192.0.2.7', 'example.com', token)
      return [response.status, response.headers.get('ratelimit-remaining'), eventRows(db).length]
    }

    // No token, or a blank one, takes no slot; a rejected token uses one up.
    expect(await refuse()).toEqual([403, '5', 5])
    expect(await refuse('  ')).toEqual([403, '5', 5])
    expect(await refuse('rejected')).toEqual([403, '4', 6])
    expect(await refuse()).toEqual([403, '4', 6])
    // A read that was behind a concurrent request lets the reservation run, and
    // the slot is given back.
    staleRead = true
    expect(await refuse()).toEqual([403, '4', 6])
    // A slot that storage fails to give back is not advertised as free.
    failDelete = true
    expect(await refuse()).toEqual([403, '3', 7])
    failDelete = false
    staleRead = false
    expect(await refuse('rejected')).toEqual([403, '2', 8])
    expect(await refuse('rejected')).toEqual([403, '1', 9])
    expect(await refuse('rejected')).toEqual([403, '0', 10])
    expect(await refuse('rejected')).toEqual([429, '0', 10])
  })

  it('SEC-04: a failed Turnstile verification keeps its slot, a request without a token gives it back', async () => {
    installSite((url, init) => {
      if (url.hostname !== SITEVERIFY) return undefined
      const token = (init?.body as URLSearchParams).get('response')
      if (token === 'unreachable') throw new Error('siteverify is down')
      return Response.json({ success: token === 'good' })
    })
    const worker = await loadWorker()
    const db = storingD1()
    const env = turnstileEnv({ CHECKS_DB: db })
    const tokens = [undefined, undefined, undefined, undefined, undefined, undefined, 'good', 'rejected', 'unreachable']
    const responses = await sequentially(tokens.length, (i) =>
      check(worker, env, '192.0.2.5', `site${i}.example.com`, tokens[i])
    )

    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200, 403, 200, 403, 403])
    expect(eventRows(db).map((row) => row.challenge_passed)).toEqual([0, 0, 0, 0, 0, 1, 0, 0])
  })

  const isWrite = (sql: string) => /^(INSERT|DELETE|UPDATE)\b/i.test(sql)

  it('W-TOKEN: 300 requests without a token past the threshold are answered from one read each and write nothing', async () => {
    const calls = installSite((url) => (url.hostname === SITEVERIFY ? Response.json({ success: true }) : undefined))
    const worker = await loadWorker()
    const db = storingD1()
    const env = turnstileEnv({ CHECKS_DB: db })
    await sequentially(5, (i) => check(worker, env, '192.0.2.8', `site${i}.example.com`))
    const rowsBefore = JSON.stringify(eventRows(db))
    db.statements.length = 0
    calls.length = 0

    // Two of five send no token, three a token of white space only, which is no token either:
    // counted as one, each of those would cost an insert and a delete.
    const send = (path: string, body: unknown) => worker.fetch(apiRequest(path, { ip: '192.0.2.8', body }), env)
    const refused = await sequentially(300, (i) => {
      const url = `refused${i}.example.com`
      return [
        () => send('/api/security-scan', { url }),
        () => check(worker, env, '192.0.2.8', url),
        () => check(worker, env, '192.0.2.8', url, '  '),
        () => send('/api/check', { url, turnstileToken: '\t' }),
        () => send('/api/security-scan', new URLSearchParams({ url, turnstileToken: ' ' })),
      ][i % 5]()
    })

    expect(tally(refused)).toEqual({ 403: 300 })
    expect(db.statements.filter(isWrite)).toEqual([])
    expect(db.statements).toHaveLength(300)
    expect(JSON.stringify(eventRows(db))).toBe(rowsBefore)
    expect(calls).toEqual([])
    // The answer is the one a reserved and released slot gave.
    expect(refused[0].headers.get('ratelimit-remaining')).toBe('5')
    // The scan route gives the same answer (openapi.json documents it for both).
    expect(await refused[0].json()).toMatchObject({ code: 'verification_required', turnstileRequired: true })
    expect(await refused[1].json()).toEqual({
      error: 'Additional verification is required before running more checks from this IP.',
      code: 'verification_required',
      turnstileRequired: true,
      turnstileSiteKey: 'site-key',
      retryAfterSeconds: null,
    })

    // A request that can proceed still counts and inserts in one statement.
    db.statements.length = 0
    const verified = await check(worker, env, '192.0.2.8', 'verified.example.com', 'good')
    expect(verified.status).toBe(200)
    expect(db.statements[0]).toMatch(/^INSERT INTO checker_request_events .* WHERE \( SELECT COUNT\(\*\) .* \) < \? RETURNING id$/)
    expect(eventRows(db).map((row) => row.challenge_passed)).toEqual([0, 0, 0, 0, 0, 1])
  })

  it('W-TOKEN: requests with a token past the threshold are still reserved atomically', async () => {
    installSite((url) => (url.hostname === SITEVERIFY ? Response.json({ success: true }) : undefined))
    const worker = await loadWorker()
    const db = storingD1({ latency: 'macrotask' })
    const env = turnstileEnv({ CHECKS_DB: db })
    await sequentially(5, (i) => check(worker, env, '192.0.2.9', `site${i}.example.com`))

    const responses = await Promise.all(
      times(20, (i) => check(worker, env, '192.0.2.9', `more${i}.example.com`, 'good'))
    )

    expect(tally(responses)).toEqual({ 200: 5, 429: 15 })
    expect(eventRows(db)).toHaveLength(10)
  })

  it('W-TOKEN: a full window answers a request without a token 429 with retry-after, from the read alone', async () => {
    installSite((url) => (url.hostname === SITEVERIFY ? Response.json({ success: true }) : undefined))
    const worker = await loadWorker()
    const db = storingD1()
    const env = turnstileEnv({ CHECKS_DB: db })
    await sequentially(10, (i) => check(worker, env, '192.0.2.10', `site${i}.example.com`, i < 5 ? undefined : 'good'))
    expect(eventRows(db)).toHaveLength(10)
    // The oldest row is nine minutes old, so the wait is the last minute of the window, not all of it.
    const nineMinutesAgo = new Date(Date.now() - 9 * 60_000).toISOString()
    db.raw.prepare('UPDATE checker_request_events SET requested_at = ?').run(nineMinutesAgo)
    db.statements.length = 0

    const refused = await check(worker, env, '192.0.2.10', 'full.example.com')

    expect(refused.status).toBe(429)
    expect(db.statements.filter(isWrite)).toEqual([])
    expect(eventRows(db)).toHaveLength(10)
    const body = (await refused.json()) as { code: string; retryAfterSeconds: number }
    expect(body.code).toBe('rate_limited')
    expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(55)
    expect(body.retryAfterSeconds).toBeLessThanOrEqual(61)
    expect(refused.headers.get('retry-after')).toBe(String(body.retryAfterSeconds))
    expect(refused.headers.get('ratelimit-remaining')).toBe('0')
  })

  it('W-TOKEN: a count that cannot be read is not an answer, the reservation decides', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const calls = installSite()
    const worker = await loadWorker()
    let answer: 'unreadable' | 'throws' = 'unreadable'
    const db = storingD1()
    interceptCountRead(db, () =>
      answer === 'throws'
        ? Promise.reject(new Error('D1_ERROR: MARKER_COUNT'))
        : Promise.resolve({ request_count: 'x' })
    )
    const env = turnstileEnv({ CHECKS_DB: db })
    await sequentially(5, (i) => check(worker, env, '192.0.2.20', `site${i}.example.com`))
    expect(eventRows(db)).toHaveLength(5)
    calls.length = 0

    // Unreadable: the request is reserved, found past the threshold and released.
    const challenged = await check(worker, env, '192.0.2.20', 'example.com')
    expect(challenged.status).toBe(403)
    expect(challenged.headers.get('ratelimit-remaining')).toBe('5')
    expect(eventRows(db)).toHaveLength(5)

    // A failing read refuses the request like any other storage failure.
    answer = 'throws'
    const failed = await check(worker, env, '192.0.2.20', 'example.com')
    expect(failed.status).toBe(503)
    expect(await failed.text()).not.toContain('MARKER')
    expect(calls).toEqual([])
  })
})

describe('SEC-04: the rate limit fails closed', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('SEC-04: without a CHECKS_DB binding one client gets 3 checks per window, sequentially and concurrently', async () => {
    installSite()
    const worker = await loadWorker()
    const responses = await sequentially(25, (i) => check(worker, {}, '192.0.2.11', `site${i}.example.com`))
    expect(tally(responses)).toEqual({ 200: 3, 429: 22 })
    expect(responses.slice(0, 4).map(({ headers }) => headers.get('ratelimit-remaining'))).toEqual(['2', '1', '0', '0'])
    expect(responses[0].headers.get('ratelimit-limit')).toBe('3')
    expect(await responses[0].json()).toMatchObject({
      storage: { reason: 'binding-not-configured' },
      protection: { maxChecksPerWindow: 3 },
    })

    const concurrent = await Promise.all(
      times(20, (i) => check(worker, {}, '192.0.2.12', `other${i}.example.com`))
    )
    expect(tally(concurrent)).toEqual({ 200: 3, 429: 17 })

    // The window slides: the first client is served again once its checks have aged out.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10 * 60 * 1000 + 1000 })
    expect((await check(worker, {}, '192.0.2.11', 'later.example.com')).status).toBe(200)
  })

  it('SEC-04: the fallback limiter applies the Turnstile threshold and releases tokenless requests', async () => {
    installSite((url) => (url.hostname === SITEVERIFY ? Response.json({ success: true }) : undefined))
    const worker = await loadWorker()
    const env = turnstileEnv({ CHECKER_TURNSTILE_THRESHOLD: '1' })
    const tokens = [undefined, undefined, undefined, undefined, 'good', 'good', 'good']
    const responses = await sequentially(tokens.length, (i) =>
      check(worker, env, '192.0.2.13', `site${i}.example.com`, tokens[i])
    )
    expect(responses.map(({ status }) => status)).toEqual([200, 403, 403, 403, 200, 200, 429])
    // Every answer of the limiter states the limit it enforces.
    expect(responses.map(({ headers }) => headers.get('ratelimit-limit'))).toEqual(times(7, () => '3'))
    expect(responses.map(({ headers }) => headers.get('ratelimit-remaining'))).toEqual(['2', '2', '2', '2', '1', '0', '0'])
  })

  it('SEC-04: the fallback limiter keeps the slot of a rejected token, which caps the siteverify calls', async () => {
    const calls = installSite((url) => (url.hostname === SITEVERIFY ? Response.json({ success: false }) : undefined))
    const worker = await loadWorker()
    const env = turnstileEnv({ CHECKER_TURNSTILE_THRESHOLD: '1' })
    const tokens = [undefined, 'rejected', 'rejected', 'rejected', 'rejected']
    const responses = await sequentially(tokens.length, (i) =>
      check(worker, env, '192.0.2.19', `site${i}.example.com`, tokens[i])
    )

    expect(responses.map(({ status }) => status)).toEqual([200, 403, 403, 429, 429])
    expect(responses.map(({ headers }) => headers.get('ratelimit-remaining'))).toEqual(['2', '1', '0', '0', '0'])
    expect(calls.filter((url) => url.includes(SITEVERIFY))).toHaveLength(2)
  })

  it('SEC-04: the fallback limiter refuses new clients once 1000 are tracked and never grows past that', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    installSite(() => new Response('', { status: 404 }))
    const worker = await loadWorker()
    const address = (i: number) => `2001:db8:4:${i.toString(16)}::1`
    const known = await sequentially(1000, (i) => check(worker, {}, address(i), 'example.com'))
    expect(tally(known)).toEqual({ 200: 1000 })

    const refused = await check(worker, {}, address(1000), 'example.com')
    expect(refused.status).toBe(503)
    expect(await refused.json()).toMatchObject({ code: 'checker_unavailable' })
    expect(errorSpy).toHaveBeenCalledWith('checker fallback rate limiter is full')

    const again = await sequentially(3, () => check(worker, {}, address(0), 'example.com'))
    expect(again.map(({ status }) => status)).toEqual([200, 200, 429])

    // Expired clients are dropped, so a full table is not a permanent refusal.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10 * 60 * 1000 + 1000 })
    expect((await check(worker, {}, address(1000), 'example.com')).status).toBe(200)
  })

  it('SEC-04: a failing schema batch refuses every request with 503 and recovers after the cooldown', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const calls = installSite()
    const worker = await loadWorker()
    let broken = true
    let schemaBatches = 0
    const db = storingD1({
      failBatchWhen: (list) => {
        if (!list.some(({ sql }) => sql.includes('CREATE TABLE'))) return null
        schemaBatches += 1
        return broken ? 'D1_ERROR: MARKER_SCHEMA quota' : null
      },
    })
    const responses = await sequentially(25, (i) =>
      check(worker, { CHECKS_DB: db }, '192.0.2.14', `site${i}.example.com`)
    )

    expect(tally(responses)).toEqual({ 503: 25 })
    expect(calls).toHaveLength(0)
    expect(schemaBatches).toBe(1)
    expect(responses[0].headers.get('retry-after')).toBe('60')
    expect(responses[0].headers.get('ratelimit-remaining')).toBe('0')
    const text = await responses[0].text()
    expect(JSON.parse(text)).toMatchObject({ code: 'checker_unavailable', retryAfterSeconds: 60 })
    expect(text).not.toContain('MARKER')

    broken = false
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 })
    expect((await check(worker, { CHECKS_DB: db }, '192.0.2.14', 'example.com')).status).toBe(200)
  })

  it.each(['/api/check', '/api/security-scan'])(
    'SEC-04: a failing reservation batch refuses with 503 and starts no fetch on %s',
    async (path) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const calls = installSite()
      const worker = await loadWorker()
      const db = storingD1({
        failOn: (sql) =>
          sql.includes('checker_request_events') && !/CREATE|DELETE/.test(sql) ? 'D1_ERROR: MARKER_EVENTS' : null,
      })
      const response = await worker.fetch(apiRequest(path, { ip: '192.0.2.15', body: { url: 'example.com' } }), {
        CHECKS_DB: db,
      })

      expect(response.status).toBe(503)
      expect(calls).toHaveLength(0)
      expect(await response.text()).not.toContain('MARKER')
    }
  )

  it('SEC-04: a D1 that returns no RETURNING row is treated as not reserved', async () => {
    const calls = installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const batch = db.batch
    db.batch = async (list) => (await batch(list)).map(({ success }) => ({ success, results: [] }))
    const response = await check(worker, { CHECKS_DB: db }, '192.0.2.16', 'example.com')

    expect(response.status).toBe(429)
    expect(calls).toHaveLength(0)
  })

  it.each<{ name: string; results: Record<string, unknown>[] }>([
    { name: 'no row', results: [] },
    { name: 'not a number', results: [{ request_count: 'x' }] },
    { name: 'zero', results: [{ request_count: 0 }] },
  ])('SEC-04: a reserved slot with an unreadable count is the last slot, never a free one ($name)', async ({ results }) => {
    const calls = installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const batch = db.batch
    db.batch = async (list) => {
      const answers = await batch(list)
      return list[0].sql.includes('RETURNING id') ? [answers[0], { success: true, results }] : answers
    }

    const open = await check(worker, { CHECKS_DB: db }, '192.0.2.17', 'example.com')
    expect(open.status).toBe(200)
    expect(open.headers.get('ratelimit-remaining')).toBe('0')
    expect(await open.json()).toMatchObject({ protection: { remainingChecks: 0 } })
    calls.length = 0

    const env = turnstileEnv({ CHECKS_DB: db, CHECKER_TURNSTILE_THRESHOLD: '1' })
    const challenged = await check(worker, env, '192.0.2.18', 'example.com')
    expect(challenged.status).toBe(403)
    expect(await challenged.json()).toMatchObject({ code: 'verification_required', turnstileRequired: true })
    expect(calls).toEqual([])
  })
})

describe('SEC-03: cross-site browser requests cannot spend the visitor quota', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const checkPaths = ['/api/check', '/api/v1/check', '/api/check/', '/API/V1/CHECK']

  it('SEC-03: cross-site and same-site browser requests to the check route are refused before any quota or fetch', async () => {
    const calls = installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const contexts: Record<string, string>[] = [
      { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' },
      { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-user': '?1' },
    ]
    const accepted: string[] = []
    for (const path of checkPaths) {
      for (const site of ['cross-site', 'same-site', 'Cross-Site', ' cross-site ', 'bogus', '']) {
        for (const context of contexts) {
          for (const method of ['GET', 'POST']) {
            const options = { ip: nextClientIp(), headers: { ...context, 'sec-fetch-site': site } }
            const response = await worker.fetch(
              method === 'GET'
                ? apiRequest(`${path}?url=example.com`, options)
                : apiRequest(path, { ...options, body: { url: 'example.com' } }),
              { CHECKS_DB: db }
            )
            const { code } = (await response.json()) as { code?: string }
            if (response.status !== 403 || code !== 'cross_site_forbidden') {
              accepted.push(`${method} ${path} "${site}" ${context['sec-fetch-mode']}: ${response.status}`)
            }
          }
        }
      }
    }

    expect(accepted).toEqual([])
    expect(eventRows(db)).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })

  it('SEC-03: requests without Sec-Fetch-Site, same-origin and none still run', async () => {
    installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const allowed: Record<string, string>[] = [
      {},
      { 'sec-fetch-site': 'same-origin' },
      { 'sec-fetch-site': 'none' },
      { origin: 'https://other.example' },
    ]
    const responses: Response[] = []
    for (const headers of allowed) {
      const ip = nextClientIp()
      responses.push(
        await worker.fetch(apiRequest('/api/v1/check?url=example.com', { ip, headers }), { CHECKS_DB: db }),
        await worker.fetch(apiRequest('/api/v1/check', { ip, headers, body: { url: 'example.com' } }), {
          CHECKS_DB: db,
        })
      )
    }

    expect(tally(responses)).toEqual({ 200: 8 })
  })

  it('SEC-03: a cross-site POST with a large body is refused with 403 and the body is not read', async () => {
    const calls = installSite()
    const worker = await loadWorker()
    const chunk = new Uint8Array(64 * 1024).fill(97)
    let pulled = 0
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulled >= 1024 * 1024) {
            controller.close()
            return
          }
          pulled += chunk.byteLength
          controller.enqueue(chunk)
        },
      },
      { highWaterMark: 0 }
    )
    const init: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
      body,
      duplex: 'half',
    }
    const response = await worker.fetch(new Request('https://agentmarkup.dev/api/check', init), {
      CHECKS_DB: storingD1(),
    })

    expect({ status: response.status, pulled }).toEqual({ status: 403, pulled: 0 })
    expect(calls).toHaveLength(0)
  })

  const scanPaths = ['/api/security-scan', '/api/v1/security-scan', '/api/security-scan/', '/API/V1/SECURITY-SCAN']

  it('W-SCAN: the scan route refuses every browser request the check route refuses, before any quota or fetch', async () => {
    const calls = installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const accepted: string[] = []
    for (const path of scanPaths) {
      // The first two are the values the route refused before it shared the check route's rule.
      for (const site of ['cross-site', 'same-site', 'Cross-Site', 'SAME-SITE', ' cross-site ', 'bogus', '']) {
        const response = await worker.fetch(
          apiRequest(path, { ip: nextClientIp(), headers: { 'sec-fetch-site': site }, body: { url: 'example.com' } }),
          { CHECKS_DB: db }
        )
        const { code } = (await response.json()) as { code?: string }
        if (response.status !== 403 || code !== 'cross_site_forbidden') {
          accepted.push(`POST ${path} "${site}": ${response.status}`)
        }
      }
    }

    expect(accepted).toEqual([])
    expect(eventRows(db)).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })

  it("W-SCAN: the scan page's own same-origin POST, a typed address and clients without Sec-Fetch-Site still run", async () => {
    installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const allowed: Record<string, string>[] = [
      {},
      // What a browser sends for fetch('/api/security-scan') from the scan page.
      { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
      { 'sec-fetch-site': 'Same-Origin' },
      { 'sec-fetch-site': 'none' },
      { origin: 'https://other.example' },
    ]
    const responses: Response[] = []
    for (const headers of allowed) {
      for (const path of scanPaths.slice(0, 2)) {
        responses.push(
          await worker.fetch(apiRequest(path, { ip: nextClientIp(), headers, body: { url: 'example.com' } }), {
            CHECKS_DB: db,
          })
        )
      }
    }

    expect(tally(responses)).toEqual({ 200: 10 })
  })
})

describe('WRK-IPV6: an IPv6 client is limited by its /64', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
  const hashes = (db: ReturnType<typeof storingD1>) => eventRows(db).map((row) => row.ip_hash)

  /** A new address per index, all inside 2001:db8:aaaa:bbbb::/64, in three spellings. */
  const rotating = (i: number) => {
    const host = (i + 1).toString(16)
    return [
      `2001:db8:aaaa:bbbb::${host}`,
      `2001:DB8:AAAA:BBBB:0:0:${host}:1`,
      `2001:0db8:aaaa:bbbb:${host.padStart(4, '0')}:0000:0000:0001`,
    ][i % 3]
  }

  it('WRK-IPV6: addresses rotating inside one /64 share one rate-limit bucket', async () => {
    installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const responses = await sequentially(13, (i) =>
      check(worker, { CHECKS_DB: db }, rotating(i), `site${i}.example.com`)
    )

    expect(tally(responses)).toEqual({ 200: 10, 429: 3 })
    expect(new Set(hashes(db)).size).toBe(1)

    const neighbour = await check(worker, { CHECKS_DB: db }, '2001:db8:aaaa:bbbc::1', 'neighbour.example.com')
    expect(neighbour.status).toBe(200)
    expect(new Set(hashes(db)).size).toBe(2)
  })

  it('WRK-IPV6: compressed and full spellings of a prefix with zero groups share one bucket', async () => {
    installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const spellings = ['2001:db8::1', '2001:db8:0:0::2', '2001:db8:0:0:3:4:5:6', '[2001:db8::7]', '2001:db8::8%eth0']
    await sequentially(spellings.length, (i) =>
      check(worker, { CHECKS_DB: db }, spellings[i], `site${i}.example.com`)
    )

    expect(hashes(db)).toHaveLength(spellings.length)
    expect(new Set(hashes(db)).size).toBe(1)
  })

  it("WRK-IPV6: '::' directly before a dotted quad gives the /64 of the hex spelling", async () => {
    installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const pairs = [
      ['2a01:4f8:1:2::1.2.3.4', '2a01:4f8:1:2::102:304', '2a01:4f8:1:2::/64'],
      ['::1.2.3.4', '::102:304', '0:0:0:0::/64'],
      ['64:ff9b::1.2.3.4', '64:ff9b::102:304', '64:ff9b:0:0::/64'],
    ]
    const addresses = pairs.flatMap(([mixed, hex]) => [mixed, hex])
    await sequentially(addresses.length, (i) =>
      check(worker, { CHECKS_DB: db }, addresses[i], `site${i}.example.com`)
    )

    expect(hashes(db)).toEqual(pairs.flatMap(([, , key]) => [sha256(key), sha256(key)]))
  })

  it('WRK-IPV6: the Turnstile threshold cannot be avoided by rotating inside a /64', async () => {
    installSite()
    const worker = await loadWorker()
    const env = turnstileEnv({ CHECKS_DB: storingD1() })
    const responses = await sequentially(8, (i) => check(worker, env, rotating(i), `site${i}.example.com`))

    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200, 403, 403, 403])
  })

  it('WRK-IPV6: an IPv4 client keeps the hash it has today, and the mapped form shares it', async () => {
    installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const addresses = ['198.51.100.7', '::ffff:198.51.100.7', '::FFFF:c633:6407']
    await sequentially(addresses.length, (i) =>
      check(worker, { CHECKS_DB: db }, addresses[i], `site${i}.example.com`)
    )

    expect(hashes(db)).toEqual(addresses.map(() => sha256('198.51.100.7')))
  })

  it('WRK-IPV6: a missing or unparseable client address falls into the single unknown bucket', async () => {
    installSite()
    const worker = await loadWorker()
    const db = storingD1()
    const addresses = ['', 'garbage', '1.2.3', 'zz::1']
    await sequentially(addresses.length, (i) =>
      check(worker, { CHECKS_DB: db }, addresses[i], `site${i}.example.com`)
    )

    expect(hashes(db)).toEqual(addresses.map(() => sha256('unknown')))
  })

  it('WRK-IPV6: Turnstile still receives the full client address', async () => {
    const remoteIps: (string | null)[] = []
    installSite((url, init) => {
      if (url.hostname !== SITEVERIFY) return undefined
      remoteIps.push(new URLSearchParams(String(init?.body)).get('remoteip'))
      return Response.json({ success: true })
    })
    const worker = await loadWorker()
    const env = turnstileEnv({ CHECKS_DB: storingD1(), CHECKER_TURNSTILE_THRESHOLD: '1' })
    const responses = await sequentially(2, (i) =>
      check(worker, env, '2001:db8:aaaa:bbbb::77', `site${i}.example.com`, 'good')
    )

    expect(tally(responses)).toEqual({ 200: 2 })
    expect(remoteIps).toEqual(['2001:db8:aaaa:bbbb::77'])
  })
})

describe('TEST-01: Turnstile above the threshold', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  interface SiteverifyCall {
    url: string
    method: string | undefined
    fields: Record<string, string>
  }

  /** A healthy site plus a siteverify stub, with the siteverify requests recorded. */
  function installTurnstile(answer: () => Response) {
    const verifications: SiteverifyCall[] = []
    const calls = installSite((url, init) => {
      if (url.hostname !== SITEVERIFY) return undefined
      verifications.push({
        url: url.toString(),
        method: init?.method,
        fields: Object.fromEntries(new URLSearchParams(String(init?.body))),
      })
      return answer()
    })
    return { calls, verifications }
  }

  interface ProtectedBody {
    protection: { turnstileThreshold: number | null; turnstileVerified: boolean }
  }

  it('TEST-01: Turnstile is demanded at the threshold and a passing siteverify lets the request through', async () => {
    const { calls, verifications } = installTurnstile(() => Response.json({ success: true }))
    const worker = await loadWorker()
    const env = turnstileEnv({ CHECKS_DB: storingD1() })
    const ip = '192.0.2.40'

    const below = await sequentially(5, (i) => check(worker, env, ip, `site${i}.example.com`))
    expect(below.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200])
    for (const response of below) {
      expect(((await response.json()) as ProtectedBody).protection).toMatchObject({
        turnstileThreshold: 5,
        turnstileVerified: false,
      })
    }

    calls.length = 0
    const demanded = await check(worker, env, ip, 'site6.example.com')
    expect(demanded.status).toBe(403)
    expect(await demanded.json()).toEqual({
      error: 'Additional verification is required before running more checks from this IP.',
      code: 'verification_required',
      turnstileRequired: true,
      turnstileSiteKey: 'site-key',
      retryAfterSeconds: null,
    })
    expect(calls).toEqual([])

    const verified = await worker.fetch(
      apiRequest('/api/check', { ip, body: { url: 'site6.example.com', turnstileToken: ' good-token ' } }),
      env
    )
    expect(verified.status).toBe(200)
    expect(((await verified.json()) as ProtectedBody).protection).toMatchObject({
      turnstileThreshold: 5,
      turnstileVerified: true,
    })
    // The token is sent without the spaces around it.
    expect(verifications).toEqual([
      {
        url: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        method: 'POST',
        fields: { secret: 'secret-key', response: 'good-token', remoteip: ip },
      },
    ])
    // The token is verified before the target is contacted.
    expect(calls[0]).toBe(verifications[0].url)
    expect(calls[1]).toBe('https://site6.example.com/')
  })

  it('TEST-01: a failing siteverify refuses with the fixed messages', async () => {
    const rejected = 'Verification failed. Please complete the challenge and try again.'
    const unavailable = 'Verification could not be completed right now. Please try again in a moment.'
    const cases: [answer: () => Response, error: string][] = [
      [() => Response.json({ success: false, 'error-codes': ['invalid-input-response'] }), rejected],
      // Only the boolean true passes.
      [() => Response.json({ success: 'true' }), rejected],
      [
        () => {
          throw new Error('siteverify is down')
        },
        unavailable,
      ],
      [() => new Response('<html>502 Bad Gateway</html>', { status: 502 }), unavailable],
    ]
    let answer = cases[0][0]
    const { calls, verifications } = installTurnstile(() => answer())
    const worker = await loadWorker()
    const env = turnstileEnv({ CHECKS_DB: storingD1(), CHECKER_TURNSTILE_THRESHOLD: '1' })
    expect((await check(worker, env, '192.0.2.41', 'first.example.com')).status).toBe(200)
    calls.length = 0

    for (const [next, error] of cases) {
      answer = next
      const response = await check(worker, env, '192.0.2.41', 'target.example.com', 'some-token')
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error, code: 'verification_required', turnstileRequired: true })
    }
    // Siteverify was asked each time, and the target never.
    expect(calls).toEqual(verifications.map(({ url }) => url))
    expect(verifications).toHaveLength(cases.length)
  })

  it.each([
    { configured: '0', firstRefused: 2 },
    { configured: '1', firstRefused: 2 },
    { configured: '99', firstRefused: 10 },
    { configured: 'abc', firstRefused: 6 },
  ])(
    'TEST-01: CHECKER_TURNSTILE_THRESHOLD is clamped to 1..9 and a GET carries the token in the query ($configured)',
    async ({ configured, firstRefused }) => {
      const { verifications } = installTurnstile(() => Response.json({ success: true }))
      const worker = await loadWorker()
      const env = turnstileEnv({ CHECKS_DB: storingD1(), CHECKER_TURNSTILE_THRESHOLD: configured })
      const responses = await sequentially(firstRefused, (i) =>
        check(worker, env, '192.0.2.42', `site${i}.example.com`)
      )
      expect(responses.map(({ status }) => status)).toEqual([...times(firstRefused - 1, () => 200), 403])

      const retried = await check(worker, env, '192.0.2.42', 'retried.example.com', 'query-token')
      expect(retried.status).toBe(200)
      expect(((await retried.json()) as ProtectedBody).protection).toMatchObject({
        turnstileThreshold: firstRefused - 1,
        turnstileVerified: true,
      })
      expect(verifications.map(({ fields }) => fields.response)).toEqual(['query-token'])
    }
  )

  it.each(['CHECKER_TURNSTILE_SITE_KEY', 'CHECKER_TURNSTILE_SECRET_KEY'])(
    'TEST-01: only one of the two Turnstile keys set leaves Turnstile off (%s)',
    async (key) => {
      const { verifications } = installTurnstile(() => Response.json({ success: false }))
      const worker = await loadWorker()
      const env = { CHECKS_DB: storingD1(), [key]: 'only-key' }
      const responses = await sequentially(10, (i) => check(worker, env, '192.0.2.43', `site${i}.example.com`))

      expect(tally(responses)).toEqual({ 200: 10 })
      for (const response of responses) {
        expect(((await response.json()) as ProtectedBody).protection.turnstileThreshold).toBeNull()
      }
      expect(verifications).toEqual([])
    }
  )
})
