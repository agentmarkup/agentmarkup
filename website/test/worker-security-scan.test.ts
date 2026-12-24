// @vitest-environment node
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
