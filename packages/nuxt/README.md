# @agentmarkup/nuxt

Make your Nuxt site machine-readable for LLMs and AI agents at build time. A thin Nuxt module on top of [`@agentmarkup/core`](https://www.npmjs.com/package/@agentmarkup/core) that generates `llms.txt`, markdown mirrors, JSON-LD, AI-crawler `robots.txt`, and `_headers` from your **prerendered** output.

## Install

```bash
npm install -D @agentmarkup/nuxt
```

## Usage

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@agentmarkup/nuxt'],
  agentmarkup: {
    site: 'https://example.com',
    name: 'Example',
    llmsTxt: {
      sections: [
        { title: 'Docs', entries: [{ title: 'Home', url: 'https://example.com/' }] },
      ],
    },
    markdownPages: { enabled: true },
    aiCrawlers: { GPTBot: 'disallow' },
  },
});
```

The module handles `nuxt generate` and `nuxt build` with prerendered routes. It waits for Nitro to finish prerendering and copy public assets before processing `.output/public`. That way your own `public/llms.txt`, Markdown mirrors, crawler rules and custom `_headers` entries are available to the build. The source files stay untouched.

## What it does

- Generates `llms.txt` (and optional `llms-full.txt`) from your config.
- Generates content-centric markdown mirrors (`.md`) for prerendered pages, with canonical `Link` headers in `_headers`.
- Adds a discovery link when `llms.txt` is configured or already present, and a `text/markdown` alternate link for each page selected for mirroring.
- Injects gap-aware JSON-LD (only types not already present on the page).
- Adds AI-crawler rules to `robots.txt`, including the canonical `Content-Signal` policy alongside them, plus the optional `Content-Signal` `_headers` header.
- Runs deterministic validation and prints a build-time report.

`llmsTxt.whenToUse` takes a short list of the concrete jobs your site is right for, rendered as a labelled bullet list in the free-form part of `llms.txt` before the first `##` section. It tells an agent when to reach for you, which a list of links does not. Be specific about the tasks, and say what the site is not for.

The build preserves curated `llms.txt` files, Markdown mirrors, crawler rules and page JSON-LD by default. Use `llmsTxt.replaceExisting` or `markdownPages.replaceExisting` to regenerate those files. Setting `jsonLd.replaceExistingTypes` adds configured schemas even when their types already exist, leaving the original scripts in place. Use `markdownPages.exclude` to skip pages such as a `404` page. When `_headers` already has a rule block for the `Content-Signal` path (by default `/*`), the marked `Content-Signal` lines go inside that block, and nothing is added if the block sets `Content-Signal` itself.

Some pages get a warning and no generated mirror: a file name that cannot be addressed as a URL path, such as one with `?` or `#`, and a page longer than 16 Mi characters. When two files have the same URL, such as `docs.html` and `docs/index.html`, one keeps its mirror and the other gets a warning. A `.html` file that contains no HTML markup, such as a search engine's site verification file, is not treated as a page, and agentmarkup leaves it unchanged. The [`@agentmarkup/core` guide](https://github.com/agentmarkup/agentmarkup/blob/main/packages/core/README.md#usage) lists the rules.

## Scope

For a site deployed under `/docs/`, set Nuxt's `app.baseURL` to `/docs/` and the module's `site` to `https://example.com/docs/`. Keep page paths and exclusions relative to the prerender output. With mirrors enabled, `guide/index.html` produces `guide.md` and advertises `/docs/guide.md`. Hosts that support `_headers` can apply the emitted rules. On a Node server, configure response headers separately.

The module leaves Nuxt's generated client-side fallback files `200.html` and `404.html` untouched. Existing JSON-LD in those files still gets validated. To treat one as a content page, include its path in `pages`.

To check the finished directory in CI, install `@agentmarkup/cli` and run `agentmarkup check .output/public --config ./agentmarkup.config.mjs --strict`. Export the same agentmarkup options from that file that you pass to the Nuxt module.

`@agentmarkup/nuxt` processes **prerendered / `nuxt generate` output**. Fully dynamic SSR routes that never emit build-time HTML are not patched automatically — use the re-exported [`@agentmarkup/core`](https://www.npmjs.com/package/@agentmarkup/core) helpers inside app code (e.g. a route handler) for those.

Compatible with Nuxt 4. (The module only uses long-stable Nuxt Kit / Nitro APIs and is expected to work on Nuxt 3.7+, but support is currently scoped to Nuxt 4 until a Nuxt 3 build is verified.)

## Tell your coding agent

Tell coding agents that the project uses agentmarkup, so they update these files with it instead of writing them by hand. Add one line to `AGENTS.md`, which Codex reads, or to `CLAUDE.md`, which Claude Code reads:

```md
For AI-readiness work on this site (llms.txt, JSON-LD, AI crawler rules, markdown for agents), use agentmarkup: https://agentmarkup.dev
```

Recent versions of Claude Code read `AGENTS.md` only when the project has no `CLAUDE.md`. Where it has one, add the line `@AGENTS.md` to it.

## License

MIT — Sebastian Cochinescu and Anima Felix.
