// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiRequest, installSite, loadWorker, nextClientIp, storingD1 } from './helpers/worker-harness'

const ENDPOINTS = ['/api/check', '/api/security-scan']
const BODY_CAP = 16 * 1024
const STREAM_BYTES = 16 * 1024 * 1024
const CHUNK = new Uint8Array(64 * 1024).fill(0x61)

/** A POST whose 16 MB body is produced one shared chunk per pull, counting the bytes taken. */
function streamedPost(path: string, headers: Record<string, string>) {
  const counter = { pulled: 0, cancelled: false }
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (counter.pulled >= STREAM_BYTES) {
          controller.close()
          return
        }
        counter.pulled += CHUNK.byteLength
        controller.enqueue(CHUNK)
      },
      cancel() {
        counter.cancelled = true
      },
    },
    { highWaterMark: 0 }
  )
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    body,
    duplex: 'half',
    headers: { 'cf-connecting-ip': nextClientIp(), ...headers },
  }
  return { counter, request: new Request(new URL(path, 'https://agentmarkup.dev'), init) }
}

const paddedJson = (bytes: number) => JSON.stringify({ url: 'https://example.com/' }).padEnd(bytes, ' ')

const BOUNDARY = 'XyZ-MixedCase-Boundary'
const multipart = (fields: Record<string, string>) =>
  Object.entries(fields)
    .map(([name, value]) => `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
    .join('') + `--${BOUNDARY}--\r\n`
const MULTIPART_HEADERS = { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` }

describe('WRK-BODYCAP: the request body is capped before it is parsed', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const variants: [label: string, headers: Record<string, string>, maxPulled: number][] = [
    ['a declared 16 MB JSON body', { 'content-type': 'application/json', 'content-length': '16777216' }, 0],
    ['a JSON body without a length', { 'content-type': 'application/json' }, 2 * CHUNK.byteLength],
    ['a form body without a length', { 'content-type': 'application/x-www-form-urlencoded' }, 2 * CHUNK.byteLength],
    ['a multipart body without a length', MULTIPART_HEADERS, 2 * CHUNK.byteLength],
    ['content-length: 20', { 'content-type': 'application/json', 'content-length': '20' }, 2 * CHUNK.byteLength],
    ['content-length: 1e1', { 'content-type': 'application/json', 'content-length': '1e1' }, 2 * CHUNK.byteLength],
  ]

  for (const path of ENDPOINTS) {
    it.each(variants)(
      `WRK-BODYCAP: ${path} refuses an oversized body with 413 and reads at most two chunks (%s)`,
      async (_label, headers, maxPulled) => {
        const calls = installSite()
        const worker = await loadWorker()
        const db = storingD1()
        const { counter, request } = streamedPost(path, headers)

        const response = await worker.fetch(request, { CHECKS_DB: db })

        expect({ status: response.status, withinCap: counter.pulled <= maxPulled }).toEqual({
          status: 413,
          withinCap: true,
        })
        expect(await response.json()).toMatchObject({
          code: 'payload_too_large',
          error: 'Request body is too large.',
        })
        if (counter.pulled > 0) expect(counter.cancelled).toBe(true)
        expect(calls).toEqual([])
        expect(db.statements).toEqual([])
      }
    )

    it(`WRK-BODYCAP: ${path} accepts a body of exactly the cap and refuses one byte more`, async () => {
      installSite()
      const worker = await loadWorker()
      const env = { CHECKS_DB: storingD1() }
      const post = (bytes: number) =>
        worker.fetch(
          apiRequest(path, {
            ip: nextClientIp(),
            body: paddedJson(bytes),
            headers: { 'content-type': 'application/json' },
          }),
          env
        )

      expect((await post(BODY_CAP)).status).toBe(200)
      expect((await post(BODY_CAP + 1)).status).toBe(413)
    })

    it(`WRK-BODYCAP: ${path} refuses a url longer than 2048 characters on GET and POST`, async () => {
      const calls = installSite()
      const worker = await loadWorker()
      const db = storingD1()
      const url = 'https://example.com/'.padEnd(2049, 'a')
      // The scan takes POST only.
      const requests = [
        ...(path === '/api/check' ? [apiRequest(`${path}?${new URLSearchParams({ url })}`, { ip: nextClientIp() })] : []),
        apiRequest(path, { ip: nextClientIp(), body: { url } }),
        apiRequest(path, { ip: nextClientIp(), method: 'POST', body: new URLSearchParams({ url }) }),
      ]

      for (const request of requests) {
        const response = await worker.fetch(request, { CHECKS_DB: db })
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({
          code: 'invalid_request',
          error: 'The URL is longer than 2048 characters.',
        })
      }
      expect(calls).toEqual([])
      expect(db.statements).toEqual([])

      const longest = await worker.fetch(
        apiRequest(path, { ip: nextClientIp(), body: { url: url.slice(0, 2048) } }),
        { CHECKS_DB: db }
      )
      expect(longest.status).toBe(200)

      // The cap is on the address itself, not on the spaces around it.
      const padded = await worker.fetch(
        apiRequest(path, { ip: nextClientIp(), body: { url: `${' '.repeat(2040)}https://example.com/ ` } }),
        { CHECKS_DB: db }
      )
      expect(padded.status).toBe(200)
      expect(await padded.json()).toMatchObject({ normalizedFrom: null, targetUrl: 'https://example.com/' })
    })

    it(`WRK-BODYCAP: ${path} refuses a Turnstile token longer than 4096 characters before any storage or fetch`, async () => {
      const calls = installSite()
      const worker = await loadWorker()
      const db = storingD1()
      const send = (turnstileToken: string) => {
        const fields = { url: 'https://example.com/', turnstileToken }
        return [
          // The scan takes POST only.
          ...(path === '/api/check' ? [apiRequest(`${path}?${new URLSearchParams(fields)}`, { ip: nextClientIp() })] : []),
          apiRequest(path, { ip: nextClientIp(), body: fields }),
          apiRequest(path, { ip: nextClientIp(), method: 'POST', body: new URLSearchParams(fields) }),
        ]
      }

      for (const request of send('t'.repeat(4097))) {
        const response = await worker.fetch(request, { CHECKS_DB: db })
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({
          code: 'invalid_request',
          error: 'The verification token is longer than 4096 characters.',
        })
      }
      expect(calls).toEqual([])
      expect(db.statements).toEqual([])

      for (const request of send('t'.repeat(4096))) {
        expect((await worker.fetch(request, { CHECKS_DB: db })).status).toBe(200)
      }
    })

    it(`WRK-BODYCAP: ${path} still answers malformed, empty and unsupported bodies with 400`, async () => {
      installSite()
      const worker = await loadWorker()
      const env = { CHECKS_DB: storingD1() }
      const json = { 'content-type': 'application/json' }
      const plain = streamedPost(path, { 'content-type': 'text/plain' })
      const requests = [
        apiRequest(path, { method: 'POST', body: '{not json', headers: json }),
        apiRequest(path, { method: 'POST', headers: json }),
        apiRequest(path, { method: 'POST' }),
        apiRequest(path, { method: 'POST', body: 'not multipart', headers: MULTIPART_HEADERS }),
        plain.request,
      ]

      for (const request of requests) {
        const response = await worker.fetch(request, env)
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({
          code: 'invalid_request',
          error: 'Enter a public http:// or https:// website URL.',
        })
      }
      expect(plain.counter.pulled).toBe(0)
    })
  }

  it('WRK-BODYCAP: JSON, urlencoded and multipart bodies with a mixed-case boundary are still read', async () => {
    const verified: string[] = []
    installSite(async (url, init) => {
      if (url.hostname !== 'challenges.cloudflare.com') return undefined
      verified.push(String(new URLSearchParams(String(init?.body)).get('response')))
      return Response.json({ success: true })
    })
    const worker = await loadWorker()
    const env = {
      CHECKS_DB: storingD1(),
      CHECKER_TURNSTILE_SITE_KEY: 'site-key',
      CHECKER_TURNSTILE_SECRET_KEY: 'secret-key',
      CHECKER_TURNSTILE_THRESHOLD: '1',
    }
    const fields = (turnstileToken: string) => ({ url: 'https://example.com/', turnstileToken })
    const bodies: [token: string, options: Parameters<typeof apiRequest>[1]][] = [
      ['token-json', { body: fields('token-json') }],
      ['token-form', { method: 'POST', body: new URLSearchParams(fields('token-form')) }],
      ['token-multipart', { method: 'POST', body: multipart(fields('token-multipart')), headers: MULTIPART_HEADERS }],
    ]

    for (const [token, options] of bodies) {
      const ip = nextClientIp()
      // The first check uses up the threshold, the second must bring a token.
      for (let i = 0; i < 2; i += 1) {
        const response = await worker.fetch(apiRequest('/api/check', { ...options, ip }), env)
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ targetUrl: 'https://example.com/' })
      }
      expect(verified.at(-1)).toBe(token)
    }
  })
})
