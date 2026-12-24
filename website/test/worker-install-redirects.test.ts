// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// @ts-expect-error - the deployed Pages worker is plain JS with no type declarations
import worker from '../public/_worker.js'

const websiteRoot = fileURLToPath(new URL('../', import.meta.url))

const ANCHORS: Record<string, string> = {
  vite: '#vite',
  astro: '#astro',
  next: '#nextjs',
  nextjs: '#nextjs',
  nuxt: '#nuxt',
  cli: '#cli',
  static: '#static',
  core: '#core',
  'getting-started': '',
  quickstart: '',
  installation: '',
}

function makeEnv(status: number) {
  const requested: string[] = []
  return {
    requested,
    ASSETS: {
      fetch: async (input: Request | string) => {
        requested.push(new URL(typeof input === 'string' ? input : input.url).pathname)
        return new Response('asset body', {
          status,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      },
    },
  }
}

function get(path: string, env = makeEnv(404), init: RequestInit = {}) {
  return worker.fetch(new Request(`https://agentmarkup.dev${path}`, init), env) as Promise<Response>
}

describe('worker install redirects', () => {
  for (const [name, anchor] of Object.entries(ANCHORS)) {
    it(`redirects /docs/${name} to the install page`, async () => {
      for (const path of [`/docs/${name}`, `/docs/${name}/`]) {
        const response = await get(path)
        expect(response.status).toBe(301)
        expect(response.headers.get('location')).toBe(
          `https://agentmarkup.dev/docs/install/${anchor}`
        )
      }

      const markdown = await get(`/docs/${name}.md`)
      expect(markdown.status).toBe(301)
      expect(markdown.headers.get('location')).toBe('https://agentmarkup.dev/docs/install.md')
    })

    it(`does not shadow a real page at /docs/${name}/`, () => {
      expect(existsSync(`${websiteRoot}/docs/${name}/index.html`)).toBe(false)
    })
  }

  it('points every anchor at an id on the install page', () => {
    const source = readFileSync(`${websiteRoot}/src/pages/Install.tsx`, 'utf8')
    for (const anchor of Object.values(ANCHORS).filter(Boolean)) {
      expect(source).toContain(`<h2 id="${anchor.slice(1)}">`)
    }
  })

  it('carries the security headers', async () => {
    const response = await get('/docs/vite')

    expect(response.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('keeps a real 404 for every other unknown docs path', async () => {
    for (const path of [
      '/docs/',
      '/docs/svelte',
      '/docs/svelte.md',
      '/docs/vite/config',
      '/docs/vite.md/',
      '/docs/vite.html',
      '/docs/constructor',
      '/vite',
      '/blog/vite/',
    ]) {
      const response = await get(path)
      expect(response.status).toBe(404)
      expect(response.headers.get('location')).toBeNull()
    }
  })

  it('leaves the existing docs routes to the static assets', async () => {
    for (const path of ['/docs/install/', '/docs/install.md', '/docs/llms-txt/', '/docs/audit/']) {
      const env = makeEnv(200)
      const response = await get(path, env)
      expect(response.status).toBe(200)
      expect(env.requested).toEqual([path])
    }
  })
})
