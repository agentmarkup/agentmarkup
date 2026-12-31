// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiRequest, installSite, loadWorker, nextClientIp, storingD1 } from './helpers/worker-harness'

describe('WRK-ERRTEXT: the security scan never returns internal error text', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const D1_TEXT = 'D1_ERROR: MARKER_A no such column ip_hash (db 5f3c)'

  it.each([
    {
      name: 'the rate-limit statement',
      fails: (sql: string) => sql.includes('checker_request_events') && !/CREATE|DELETE/.test(sql),
      status: 503,
      code: 'checker_unavailable',
      logged: 'checker rate limit storage failed',
    },
    {
      name: 'the cache read',
      fails: (sql: string) => sql.includes('SELECT response_json'),
      status: 500,
      code: 'checker_error',
      logged: 'security scan request failed',
    },
  ])(
    'WRK-ERRTEXT: a storage failure during a security scan is a server error with a fixed message ($name)',
    async ({ fails, status, code, logged }) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      installSite()
      const worker = await loadWorker()
      const db = storingD1({ failOn: (sql) => (fails(sql) ? D1_TEXT : null) })
      const response = await worker.fetch(
        apiRequest('/api/security-scan', { ip: nextClientIp(), body: { url: 'example.com' } }),
        { CHECKS_DB: db }
      )
      const text = await response.text()

      expect.soft(text).not.toMatch(/MARKER|D1_ERROR|ip_hash/)
      expect({ status: response.status, code: (JSON.parse(text) as { code: string }).code }).toEqual({ status, code })
      // The detail stays available in the server log.
      expect(errorSpy).toHaveBeenCalledWith(logged, expect.objectContaining({ message: D1_TEXT }))
    }
  )

  it('WRK-ERRTEXT: a rejected URL on the scan endpoint is still 400 invalid_request', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const calls = installSite()
    const worker = await loadWorker()
    const bodies = [{ url: 'http://localhost/' }, { url: '' }, '{not json']
    for (const body of bodies) {
      const response = await worker.fetch(
        apiRequest('/api/security-scan', {
          ip: nextClientIp(),
          body,
          headers: { 'content-type': 'application/json' },
        }),
        { CHECKS_DB: storingD1() }
      )
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({
        error: 'Enter a public http:// or https:// website URL.',
        code: 'invalid_request',
      })
    }
    expect(calls).toEqual([])
    expect(errorSpy).not.toHaveBeenCalled()
  })
})

it('the checker user-agent carries the @agentmarkup/audit version', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
  const { version } = JSON.parse(read('../../packages/audit/package.json')) as { version: string }
  expect(read('../public/_worker.js')).toContain(`'agentmarkup-checker/${version} (+https://agentmarkup.dev)'`)
})

describe('TEST-01: a successful security scan', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  interface ScanBody {
    targetUrl: string
    fetchedAt: string
    normalizedFrom: string | null
    homepage: { status: number; headers: Record<string, string | null>; cookies: unknown }
    httpProbe: { status: number; location: string | null } | null
    securityTxt: { status: number; body: string | null; error?: string }
    securityTxtFallback: { requestedUrl: string; status: number } | null
    crossOriginRedirect: boolean
    dns: Record<'spf' | 'dmarc' | 'dnssec', { status: number; ad: boolean; answers: string[] } | null>
    cache: { hit: boolean; cachedAt: string; expiresAt: string }
    protection: { remainingChecks: number }
  }

  const USER_AGENT = 'agentmarkup-checker/0.4.1 (+https://agentmarkup.dev)'
  const DNS_ANSWERS: Record<string, { type: number; data: string }[]> = {
    // The CNAME is not a TXT record and must not be reported as one.
    'TXT example.com': [
      { type: 5, data: 'alias.example.net.' },
      { type: 16, data: '"v=spf1 -all"' },
    ],
    'TXT _dmarc.example.com': [{ type: 16, data: '"v=DMARC1; p=reject"' }],
    'DS example.com': [{ type: 43, data: '2371 13 2 ABCDEF' }],
  }

  /** example.com with security headers, a cookie, an HTTP to HTTPS redirect and mail and DNSSEC records. */
  function installScanSite(userAgents: (string | null)[] = []): string[] {
    return installSite((url, init) => {
      userAgents.push(new Headers(init?.headers).get('user-agent'))
      if (url.hostname === 'cloudflare-dns.com') {
        const query = `${url.searchParams.get('type')} ${url.searchParams.get('name')}`
        return Response.json({ Status: 0, AD: true, Answer: DNS_ANSWERS[query] })
      }
      if (url.protocol === 'http:') {
        return new Response(null, { status: 301, headers: { location: 'https://example.com/' } })
      }
      if (url.pathname === '/') {
        return new Response('<!doctype html><title>Example</title>', {
          headers: {
            'content-type': 'text/html',
            'strict-transport-security': 'max-age=31536000',
            'x-frame-options': 'DENY',
            'set-cookie': 'sid=SECRET_COOKIE; Secure; HttpOnly; SameSite=Lax',
          },
        })
      }
      return undefined
    })
  }

  const SCAN_CALLS = [
    'https://example.com/',
    'http://example.com/',
    'https://example.com/.well-known/security.txt',
    'https://cloudflare-dns.com/dns-query?type=TXT&name=example.com',
    'https://cloudflare-dns.com/dns-query?type=TXT&name=_dmarc.example.com',
    'https://cloudflare-dns.com/dns-query?type=DS&name=example.com',
  ]

  it('TEST-01: a complete security scan returns every section, writes one prefixed cache row and no history', async () => {
    const userAgents: (string | null)[] = []
    const calls = installScanSite(userAgents)
    const worker = await loadWorker()
    const db = storingD1()
    const submitted = 'https://example.com/?token=SECRET_S'
    const response = await worker.fetch(
      apiRequest('/api/security-scan', { ip: nextClientIp(), body: { url: submitted } }),
      { CHECKS_DB: db }
    )
    const text = await response.text()
    const body = JSON.parse(text) as ScanBody

    expect(response.status).toBe(200)
    expect(response.headers.get('ratelimit-remaining')).toBe('9')
    expect(body).toMatchObject({
      targetUrl: 'https://example.com/',
      origin: 'https://example.com',
      normalizedFrom: submitted,
      homepage: {
        status: 200,
        headers: {
          'strict-transport-security': 'max-age=31536000',
          'x-frame-options': 'DENY',
          'content-security-policy': null,
        },
        cookies: [{ name: 'sid', secure: true, httpOnly: true, sameSite: 'Lax' }],
      },
      httpProbe: { requestedUrl: 'http://example.com/', status: 301, location: 'https://example.com/' },
      securityTxt: { status: 200, body: expect.stringContaining('Contact: mailto:security@example.com') },
      securityTxtFallback: null,
      crossOriginRedirect: false,
      cache: { hit: false },
      protection: { remainingChecks: 9 },
    })
    expect(body.dns).toEqual({
      spf: { status: 0, ad: true, answers: ['"v=spf1 -all"'] },
      dmarc: { status: 0, ad: true, answers: ['"v=DMARC1; p=reject"'] },
      dnssec: { status: 0, ad: true, answers: ['2371 13 2 ABCDEF'] },
    })
    expect(text).not.toContain('SECRET_COOKIE')

    expect(calls).toEqual(SCAN_CALLS)
    expect(userAgents).toEqual(SCAN_CALLS.map(() => USER_AGENT))

    expect(db.rows('checker_cache')).toMatchObject([
      {
        normalized_url: 'security-scan:https://example.com/',
        cached_at: body.cache.cachedAt,
        expires_at: body.cache.expiresAt,
      },
    ])
    // A scan is reused for three minutes, as the Privacy page says.
    expect(Date.parse(body.cache.expiresAt) - Date.parse(body.cache.cachedAt)).toBe(180_000)
    expect(body.cache.cachedAt).toBe(body.fetchedAt)
    expect(db.rows('checker_checks')).toEqual([])
    expect(db.dump()).not.toContain('SECRET')
  })

  it('TEST-01: a scan submitted as http:// is run on https, with http used by the downgrade probe only', async () => {
    const calls = installScanSite()
    const db = storingD1()
    const response = await (await loadWorker()).fetch(
      apiRequest('/api/security-scan', { ip: nextClientIp(), body: { url: 'http://example.com' } }),
      { CHECKS_DB: db }
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      targetUrl: 'https://example.com/',
      normalizedFrom: 'http://example.com',
      homepage: { requestedUrl: 'https://example.com/', status: 200 },
      httpProbe: { requestedUrl: 'http://example.com/', status: 301 },
    })
    expect(calls).toEqual(SCAN_CALLS)
    expect(db.rows('checker_cache').map((row) => row.normalized_url)).toEqual(['security-scan:https://example.com/'])
  })

  it("TEST-01: a second caller's scan is served from the cache with its own normalizedFrom and its own quota", async () => {
    const calls = installScanSite()
    const worker = await loadWorker()
    const db = storingD1()
    const scan = async (ip: string, url: string) => {
      const response = await worker.fetch(apiRequest('/api/security-scan', { ip, body: { url } }), { CHECKS_DB: db })
      expect(response.status).toBe(200)
      return response.text()
    }
    const first = nextClientIp()
    await scan(first, 'unrelated.example.org')
    const live = JSON.parse(await scan(first, 'https://example.com/?token=SECRET_S')) as ScanBody
    expect(live.protection.remainingChecks).toBe(8)
    calls.length = 0

    const text = await scan(nextClientIp(), 'example.com/other')
    const cached = JSON.parse(text) as ScanBody

    expect(calls).toEqual([])
    expect(text).not.toContain('SECRET')
    // Everything except the caller's own fields is the first caller's answer.
    expect(cached).toEqual({
      ...live,
      normalizedFrom: 'example.com/other',
      cache: { ...live.cache, hit: true },
      protection: { ...live.protection, remainingChecks: 9 },
    })
    expect(db.rows('checker_request_events')).toHaveLength(3)
  })

  it("W9: a cached scan sends the caller's own quota in the rate-limit headers", async () => {
    installScanSite()
    const worker = await loadWorker()
    const db = storingD1()
    const ip = nextClientIp()
    for (const [hit, remaining] of [[false, 9], [true, 8], [true, 7]] as const) {
      const response = await worker.fetch(apiRequest('/api/security-scan', { ip, body: { url: 'example.com' } }), {
        CHECKS_DB: db,
      })
      const body = (await response.json()) as ScanBody
      expect(response.status).toBe(200)
      expect(body.cache.hit).toBe(hit)
      expect(body.protection.remainingChecks).toBe(remaining)
      expect(response.headers.get('ratelimit-remaining')).toBe(String(remaining))
    }
  })

  it('TEST-01: a scan whose homepage redirects to another host skips the same-host probes', async () => {
    const calls = installSite((url) =>
      url.hostname === 'example.com'
        ? new Response(null, { status: 302, headers: { location: 'https://other.example.org/' } })
        : undefined
    )
    const worker = await loadWorker()
    const response = await worker.fetch(
      apiRequest('/api/security-scan', { ip: nextClientIp(), body: { url: 'example.com' } }),
      { CHECKS_DB: storingD1() }
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      targetUrl: 'https://other.example.org/',
      homepage: { status: 200 },
      crossOriginRedirect: true,
      httpProbe: null,
      securityTxt: { status: 0, error: 'Skipped after a cross-origin redirect.' },
      securityTxtFallback: null,
      dns: { spf: null, dmarc: null, dnssec: null },
    })
    expect(calls).toEqual(['https://example.com/', 'https://other.example.org/'])
  })

  it('TEST-01: security.txt that answers HTML falls back to /security.txt', async () => {
    const calls = installSite((url) => {
      if (url.pathname === '/.well-known/security.txt') {
        return new Response('<!doctype html><title>App</title>', { headers: { 'content-type': 'text/html' } })
      }
      return url.pathname === '/security.txt'
        ? new Response('Contact: mailto:legacy@example.com\n', { headers: { 'content-type': 'text/plain' } })
        : undefined
    })
    const worker = await loadWorker()
    const response = await worker.fetch(
      apiRequest('/api/security-scan', { ip: nextClientIp(), body: { url: 'example.com' } }),
      { CHECKS_DB: storingD1() }
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      securityTxt: { status: 200, contentType: 'text/html' },
      securityTxtFallback: {
        requestedUrl: 'https://example.com/security.txt',
        status: 200,
        body: 'Contact: mailto:legacy@example.com\n',
      },
    })
    expect(calls).toEqual([...SCAN_CALLS.slice(0, 3), 'https://example.com/security.txt', ...SCAN_CALLS.slice(3)])
  })
})
