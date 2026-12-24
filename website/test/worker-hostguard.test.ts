// @vitest-environment node
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiRequest, installSite, loadWorker, nextClientIp, storingD1, WORKER_SOURCE } from './helpers/worker-harness'

const BLOCKED_ERROR = 'Request was blocked by checker safety rules.'
const INTERNAL_BODY = 'INTERNAL_BODY'

/** Redirect targets that must never be requested. */
const BLOCKED_HOSTS = [
  // local names, with and without the root dot
  'localhost',
  'localhost.',
  'localhost..',
  'app.localhost.',
  'printer.local',
  'printer.local.',
  // single-label and private-suffix names
  'intranet',
  'intranet.',
  'metadata',
  'metadata.google.internal',
  'metadata.google.internal.',
  'kubernetes.default.svc',
  'router.lan',
  'nas.home.arpa',
  // IPv6 forms that carry or translate to an IPv4 address
  '[64:ff9b::7f00:1]',
  '[64:ff9b::a9fe:a9fe]',
  '[64:ff9b:1::a00:1]',
  '[2002:7f00:1::]',
  '[2002:a9fe:a9fe::1]',
  '[::ffff:0:7f00:1]',
  '[::ffff:127.0.0.1]',
  '[::ffff:8.8.8.8]',
  // reserved IPv6
  '[::]',
  '[::1]',
  '[fe80::1]',
  '[fd00:ec2::254]',
  '[ff02::1]',
  '[100::1]',
  '[2001::1]',
  '[2001:db8::1]',
  '[3fff::1]',
  '[4000::1]',
  // reserved IPv4
  '127.0.0.1',
  '169.254.169.254',
  '100.100.100.200',
  '2130706433',
  '0x7f.1',
  '192.0.0.8',
  '192.0.2.1',
  '192.88.99.1',
  '198.18.0.1',
  '198.19.255.255',
  '198.51.100.1',
  '203.0.113.1',
  '224.0.0.1',
  '240.0.0.1',
  '255.255.255.255',
]

/** Public hosts next to the blocked ranges and names: the guard against blocking too much. */
const PUBLIC_HOSTS = [
  'example.org.',
  '8.8.8.8',
  '100.63.255.255',
  '192.0.1.1',
  '198.17.255.255',
  '198.20.0.1',
  '223.255.255.255',
  '[2606:4700:4700::1111]',
  '[2001:200::1]',
  'xn--e1afmkfd.xn--p1ai',
  'internal.example.com',
  'my-local.example.com',
  'local.example.org',
]

const redirectTo = (location: string) => new Response(null, { status: 302, headers: { location } })

const isHomepageOf = (url: URL, host: string) =>
  url.protocol === 'https:' && url.hostname === host && url.pathname === '/'

interface CheckResult {
  targetUrl: string
  homepage: { error?: string | null }
}

describe('WRK-HOSTGUARD: the checker never requests a local, internal or reserved host', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('WRK-HOSTGUARD: no redirect hop to a local, internal or reserved host is fetched', async () => {
    const worker = await loadWorker()
    const db = storingD1()
    const failures: string[] = []
    for (const [index, host] of BLOCKED_HOSTS.entries()) {
      const target = `http://${host}/x`
      const entry = `entry${index}.example.com`
      const calls = installSite((url) =>
        isHomepageOf(url, entry) ? redirectTo(target) : new Response(`<html>${INTERNAL_BODY}</html>`)
      )
      const response = await worker.fetch(
        apiRequest('/api/check', { ip: nextClientIp(), body: { url: `https://${entry}/` } }),
        { CHECKS_DB: db }
      )
      const text = await response.text()
      const result = JSON.parse(text) as CheckResult
      const hopHost = new URL(target).host
      if (
        response.status !== 200 ||
        calls.some((url) => new URL(url).host === hopHost) ||
        result.homepage.error !== BLOCKED_ERROR ||
        result.targetUrl !== `https://${entry}/` ||
        JSON.stringify(result.homepage).includes(INTERNAL_BODY)
      ) {
        failures.push(target)
      }
    }

    expect(failures).toEqual([])
  })

  it('WRK-HOSTGUARD: public hosts stay reachable on a hop', async () => {
    const worker = await loadWorker()
    const db = storingD1()
    const refused: string[] = []
    for (const [index, host] of PUBLIC_HOSTS.entries()) {
      const target = `https://${host}/x`
      const entry = `entry${index}.example.com`
      const calls = installSite((url) => (isHomepageOf(url, entry) ? redirectTo(target) : undefined))
      await worker.fetch(apiRequest('/api/check', { ip: nextClientIp(), body: { url: `https://${entry}/` } }), {
        CHECKS_DB: db,
      })
      if (!calls.includes(target)) refused.push(target)
    }

    expect(refused).toEqual([])
  })

  it('WRK-HOSTGUARD: reserved literals and internal names are refused as direct input with no fetch', async () => {
    const worker = await loadWorker()
    const db = storingD1()
    const calls = installSite()
    const accepted: string[] = []
    for (const url of [
      'http://[64:ff9b::7f00:1]/',
      'http://[2002:7f00:1::]/',
      'http://198.18.0.1/',
      'http://240.0.0.1/',
      'http://metadata.google.internal/',
      'http://localhost./',
      'http://intranet/',
    ]) {
      calls.length = 0
      const response = await worker.fetch(apiRequest('/api/check', { ip: nextClientIp(), body: { url } }), {
        CHECKS_DB: db,
      })
      const { code } = (await response.json()) as { code?: string }
      if (response.status !== 400 || code !== 'invalid_request' || calls.length > 0) {
        accepted.push(`${url}: ${response.status}, ${calls.length} fetches`)
      }
    }

    expect(accepted).toEqual([])
  })

  it.each(['localhost.', '[64:ff9b::7f00:1]', '198.18.0.1'])(
    'WRK-HOSTGUARD: a security scan never follows its homepage to a blocked host (%s)',
    async (host) => {
      const target = `https://${host}/`
      const calls = installSite((url) => (isHomepageOf(url, 'hop.example.com') ? redirectTo(target) : undefined))
      const response = await (await loadWorker()).fetch(
        apiRequest('/api/security-scan', { ip: nextClientIp(), body: { url: 'https://hop.example.com/' } }),
        { CHECKS_DB: storingD1() }
      )
      const result = (await response.json()) as CheckResult

      expect(calls.filter((url) => new URL(url).host === new URL(target).host)).toEqual([])
      expect(result.homepage.error).toBe(BLOCKED_ERROR)
      expect(result.targetUrl).toBe('https://hop.example.com/')
    }
  )

  it('WRK-HOSTGUARD: a Sitemap host of 100,000 dots does not stall the check', async () => {
    const sitemap = `https://a${'.'.repeat(100_000)}b/sitemap.xml`
    installSite((url) =>
      url.pathname === '/robots.txt' ? new Response(`User-agent: *\nAllow: /\nSitemap: ${sitemap}\n`) : undefined
    )
    const worker = await loadWorker()
    const startedAt = performance.now()
    const response = await worker.fetch(
      apiRequest('/api/check', { ip: nextClientIp(), body: { url: 'https://example.com/' } }),
      { CHECKS_DB: storingD1() }
    )

    expect(response.status).toBe(200)
    // A backtracking trailing-dot match takes about 14 seconds on this host name.
    expect(performance.now() - startedAt).toBeLessThan(2000)
  })

  it('WRK-HOSTGUARD: isBlockedHostname truth table', () => {
    const isBlockedHostname = runInNewContext(
      `${WORKER_SOURCE.replace(/^export default /m, 'const worker = ')}\n;isBlockedHostname`,
      { URL, TextEncoder, TextDecoder }
    ) as (hostname: unknown) => boolean
    // Values the URL parser never yields are here too: the function must refuse what it cannot parse.
    const blocked = [
      ...BLOCKED_HOSTS.filter((host) => !['2130706433', '0x7f.1'].includes(host)),
      ...['', '.', '..', 'LOCALHOST', 'LocalHost.', 'local', 'a.b.localhost...'],
      ...['corp', 'mail.corp', 'nas.home', 'home.arpa', 'pc.localdomain', 'wiki.intranet', 'db.internal'],
      ...['2130706433', '0x7f.1', 'foo.0x7f', 'foo.0x', '1.2.3', '1.2.3.4.5', '256.1.1.1', '127.0.0.1.'],
      ...['[::1', '::1', '1:2', ':', '[]', '[zz::1]', 'fe80::1%eth0', '[1::2::3]', 'example.com:80'],
      ...[`${'a'.repeat(300)}.example.com`, `localhost${'.'.repeat(300)}`],
      ...['0.0.0.0', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.0', '100.127.255.255'],
      ...['192.0.0.0', '192.0.0.255', '192.0.2.255', '192.88.99.255', '198.18.0.0', '198.51.100.255', '224.0.0.0'],
      ...['[fc00::1]', '[fdff::1]', '[febf::1]', '[fec0::1]', '[ffff::1]', '[1fff::1]', '[::7f00:1]'],
      ...['[2001:1ff::1]', '[2001:db8:ffff::1]', '[2002::]', '[::1.2.3.4]', '[64:ff9b::1.2.3.4]', '[2002:808:808::1]', '[3fff:fff::1]'],
    ]
    const open = [
      ...PUBLIC_HOSTS,
      ...['EXAMPLE.com', 'thelocal', 'mylocal', 'homecorp', 'thesvc'].map((name) => `${name}.com`),
      ...['example.thelocal', 'example.plan', 'home.arpa.example', 'a_b.example.com', '1.example.com', '0x7f.example'],
      ...['1.1.1.1', '9.255.255.255', '11.0.0.1', '126.255.255.255', '128.0.0.1', '169.253.0.1', '169.255.0.1'],
      ...['172.15.0.1', '172.32.0.1', '192.0.3.1', '192.88.98.1', '192.88.100.1', '192.167.0.1', '192.169.0.1'],
      ...['198.51.99.1', '198.51.101.1', '203.0.112.1', '203.0.114.1', '100.128.0.1'],
      ...['[2000::1]', '[2001:db7::1]', '[2001:db9::1]', '[2003::1]', '[3ffe::1]', '[3fff:1000::1]', '[2a01:4f8:1:2::1.2.3.4]'],
    ]

    expect(blocked.filter((host) => !isBlockedHostname(host))).toEqual([])
    expect(open.filter((host) => isBlockedHostname(host))).toEqual([])
    expect([undefined, null].map((host) => isBlockedHostname(host))).toEqual([true, true])
  })
})
