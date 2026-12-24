import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { runInNewContext } from 'node:vm'
import { vi } from 'vitest'

export const WORKER_SOURCE = readFileSync(new URL('../../public/_worker.js', import.meta.url), 'utf8')

/** A top-level `const NAME = [...];` literal of the worker, evaluated in an empty context. */
export function workerConstant(name: string): unknown {
  const match = WORKER_SOURCE.match(new RegExp(`^const ${name} = (\\[[\\s\\S]*?\\]);$`, 'm'))
  if (!match) throw new Error(`no top-level array const ${name} in public/_worker.js`)
  return runInNewContext(`(${match[1]})`)
}

export type Row = Record<string, unknown>

export interface D1Result {
  success: boolean
  results: Row[]
  meta?: { changes: number; last_row_id: number }
}

export interface D1Statement {
  sql: string
  args: unknown[]
  bind: (...values: unknown[]) => D1Statement
  first: () => Promise<Row | null>
  run: () => Promise<D1Result>
  all: () => Promise<D1Result>
}

export interface StoringD1Options {
  /**
   * 'microtask' works under fake timers, which fake setImmediate. 'macrotask' waits
   * for a real event-loop turn before each execution: use it (with real timers) for
   * concurrency tests, where a microtask-only fake lets every request finish its
   * read and write before the next one starts and so hides a race.
   */
  latency?: 'microtask' | 'macrotask'
  /** Return an error text to make this statement throw when it executes. */
  failOn?: (sql: string) => string | null
  /** Return an error text to make this batch throw before any statement runs. */
  failBatchWhen?: (list: D1Statement[]) => string | null
}

const TABLES = ['checker_checks', 'checker_request_events', 'checker_cache'] as const

/**
 * A D1 stand-in on in-memory SQLite: rows are really stored and read back, and
 * every prepared statement is recorded. It creates the worker's tables itself,
 * because the worker runs its schema batch once per module instance and a second
 * database in the same test file would never receive it.
 */
export function storingD1({ latency = 'microtask', failOn, failBatchWhen }: StoringD1Options = {}) {
  const raw = new DatabaseSync(':memory:')
  for (const sql of workerConstant('CHECKS_SCHEMA_STATEMENTS') as string[]) raw.exec(sql)
  const statements: string[] = []

  const tick = () =>
    latency === 'macrotask' ? new Promise<void>((resolve) => setImmediate(resolve)) : Promise.resolve()

  const execute = (sql: string, args: unknown[]): D1Result => {
    const failure = failOn?.(sql)
    if (failure) throw new Error(failure)
    const prepared = raw.prepare(sql)
    const values = args as SQLInputValue[]
    if (/^\s*SELECT\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
      return { success: true, results: prepared.all(...values) as Row[] }
    }
    const info = prepared.run(...values)
    return {
      success: true,
      results: [],
      meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
    }
  }

  const statement = (sql: string, args: unknown[] = []): D1Statement => ({
    sql,
    args,
    bind: (...values) => statement(sql, values),
    first: async () => {
      await tick()
      return execute(sql, args).results[0] ?? null
    },
    run: async () => {
      await tick()
      return execute(sql, args)
    },
    all: async () => {
      await tick()
      return execute(sql, args)
    },
  })

  const rows = (table: (typeof TABLES)[number]) => raw.prepare(`SELECT * FROM ${table}`).all() as Row[]

  return {
    raw,
    statements,
    prepare: (sql: string) => {
      statements.push(sql.replace(/\s+/g, ' ').trim())
      return statement(sql)
    },
    batch: async (list: D1Statement[]) => {
      await tick()
      const failure = failBatchWhen?.(list)
      if (failure) throw new Error(failure)
      raw.exec('BEGIN')
      try {
        const results = list.map(({ sql, args }) => execute(sql, args))
        raw.exec('COMMIT')
        return results
      } catch (error) {
        raw.exec('ROLLBACK')
        throw error
      }
    },
    rows,
    /** Every column of every row the worker stored, as one string. */
    dump: () => JSON.stringify(TABLES.map(rows)),
  }
}

export interface WorkerModule {
  fetch: (request: Request, env: Record<string, unknown>) => Promise<Response>
}

/** A fresh copy of the worker, with its own module state (schema promise, cleanup clock). */
export async function loadWorker(): Promise<WorkerModule> {
  vi.resetModules()
  // @ts-expect-error - the deployed Pages worker is plain JS with no type declarations
  return ((await import('../../public/_worker.js')) as { default: WorkerModule }).default
}

const HOMEPAGE_HTML =
  '<!doctype html><html lang="en"><head><title>Example</title></head><body><main><h1>Example</h1><a href="/about/">About</a></main></body></html>'

const SITE_FILES: Record<string, [contentType: string, body: string]> = {
  '/': ['text/html', HOMEPAGE_HTML],
  '/about/': ['text/html', '<html><body><main><h1>About</h1></main></body></html>'],
  '/robots.txt': ['text/plain', 'User-agent: *\nAllow: /\n'],
  '/llms.txt': ['text/plain', '# Example\n'],
  '/sitemap.xml': ['application/xml', '<?xml version="1.0"?><urlset></urlset>'],
  '/.well-known/security.txt': [
    'text/plain',
    'Contact: mailto:security@example.com\nExpires: 2099-01-01T00:00:00Z\n',
  ],
}

/**
 * A fetch stub for real timers: a healthy site on every host, plus the DNS-over-HTTPS
 * resolver. `extra` may answer a request first. Returns the list of requested URLs.
 */
export function installSite(
  extra?: (url: URL, init?: RequestInit) => Response | undefined | Promise<Response | undefined>
): string[] {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    calls.push(url.toString())
    const custom = await extra?.(url, init)
    if (custom) return custom
    if (url.hostname === 'cloudflare-dns.com') {
      return Response.json({ Status: 0, AD: true, Answer: [{ type: 16, data: '"v=spf1 -all"' }] })
    }
    const file = SITE_FILES[url.pathname]
    return file
      ? new Response(file[1], { status: 200, headers: { 'content-type': file[0] } })
      : new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } })
  })
  return calls
}

export interface ApiRequestOptions {
  ip?: string
  method?: string
  /** URLSearchParams and strings are sent as they are, anything else as JSON. */
  body?: unknown
  headers?: Record<string, string>
}

export function apiRequest(path: string, { ip, method, body, headers }: ApiRequestOptions = {}): Request {
  const requestHeaders = new Headers(headers)
  if (ip) requestHeaders.set('cf-connecting-ip', ip)
  let payload: string | URLSearchParams | undefined
  if (typeof body === 'string' || body instanceof URLSearchParams) {
    payload = body
  } else if (body !== undefined) {
    payload = JSON.stringify(body)
    if (!requestHeaders.has('content-type')) requestHeaders.set('content-type', 'application/json')
  }
  return new Request(new URL(path, 'https://agentmarkup.dev'), {
    method: method ?? (payload === undefined ? 'GET' : 'POST'),
    headers: requestHeaders,
    body: payload,
  })
}

/** Counts responses by status: `{ 200: 10, 429: 10 }`. */
export function tally(responses: Response[]): Record<number, number> {
  const counts: Record<number, number> = {}
  for (const { status } of responses) counts[status] = (counts[status] ?? 0) + 1
  return counts
}

let clientSequence = 0

/** A new client address per call, each in its own IPv6 /64. */
export function nextClientIp(): string {
  clientSequence += 1
  return `2001:db8:${clientSequence.toString(16)}::1`
}
