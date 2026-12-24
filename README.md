# agentmarkup

Build-time `llms.txt`, optional `llms-full.txt`, optional A2A Agent Cards, JSON-LD, markdown mirrors, AI crawler controls, and validation for Vite, Astro, Next.js, and Nuxt websites, plus a framework-agnostic CLI for any static output.

## What This Repo Contains

- `packages/core` — the framework-agnostic engine used by adapters and manual pipelines
- `packages/vite` — the publishable `@agentmarkup/vite` adapter
- `packages/astro` — the publishable `@agentmarkup/astro` adapter
- `packages/next` — the publishable `@agentmarkup/next` adapter
- `packages/cli` — the publishable `@agentmarkup/cli`, a framework-agnostic command that runs agentmarkup over any built static output directory (with a CI-friendly `check` command)
- `packages/nuxt` — the publishable `@agentmarkup/nuxt` module for prerendered / `nuxt generate` output
- `packages/audit` — the publishable `@agentmarkup/audit`, a runtime CLI that fetches a live URL as each major AI crawler, diffs against a browser, and reports machine-readability findings (CI-friendly)
- `website` — the dogfooding landing page built against the workspace package boundary
- `examples/vite-react` — a minimal example app for local verification and onboarding

## Quick Start

Choose the adapter that owns your final output:

- `@agentmarkup/vite` for Vite
- `@agentmarkup/astro` for Astro
- `@agentmarkup/next` for Next.js
- `@agentmarkup/nuxt` for Nuxt (prerendered / `nuxt generate` output)
- `@agentmarkup/cli` for any other built static site, or as a CI check

```bash
pnpm add -D @agentmarkup/vite
# or: pnpm add -D @agentmarkup/astro
# or: pnpm add -D @agentmarkup/next
# or: pnpm add -D @agentmarkup/nuxt
# or: pnpm add -D @agentmarkup/cli
```

Vite example:

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { agentmarkup } from '@agentmarkup/vite';

export default defineConfig({
  plugins: [
    react(),
    agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      description: 'Structured, machine-readable metadata for your site.',
      llmsTxt: {
        sections: [
          {
            title: 'Pages',
            entries: [
              {
                title: 'Docs',
                url: '/docs',
                description: 'Documentation and guides',
              },
            ],
          },
        ],
      },
      markdownPages: {
        enabled: true,
      },
      contentSignalHeaders: {
        enabled: true,
      },
      globalSchemas: [
        {
          preset: 'webSite',
          name: 'Example',
          url: 'https://example.com',
        },
      ],
      aiCrawlers: {
        GPTBot: 'allow',
        ClaudeBot: 'allow',
      },
    }),
  ],
});
```

On build, the adapters can:

- emit optional `/.well-known/agent-card.json` for existing A2A services
- emit `llms.txt`
- emit optional `llms-full.txt` with inlined same-site markdown context
- add an `llms.txt` discovery link to emitted HTML when the manifest is configured or already present
- inject JSON-LD into generated HTML
- validate JSON-LD already present in page HTML
- emit page-level `.md` mirrors from final HTML output when a cleaner agent-facing fetch path is useful
- patch or create `robots.txt` with AI crawler directives, including the canonical `Content-Signal` policy alongside the crawler rules
- patch or create `_headers`, or merge server header rules, with the `Content-Signal` header and canonical `Link` headers for markdown mirrors
- report deterministic validation warnings and errors in the terminal, including markdown alternate-link and mirror-coverage issues

The build preserves curated `llms.txt` files and matching crawler rules by default. Set `llmsTxt.replaceExisting` to regenerate the manifest. The adapters skip schema types already present on a page. Setting `jsonLd.replaceExistingTypes` injects the configured schemas alongside the existing scripts, which can create duplicates.

Optional A2A Agent Card support is intentionally narrow. If you already run a real A2A-compatible agent service, agentmarkup can emit a static `/.well-known/agent-card.json` discovery file for that service from the same build pipeline. It does not implement the A2A runtime protocol or agent server itself. When you enable `agentCard`, provide a `version`, at least one `supportedInterfaces` entry, and a non-empty description through either the top-level `description` or `agentCard.description`.

Markdown mirrors are optional. They are usually most useful for thin, noisy, or client-rendered HTML where the raw page is a poor fetch target for agents. When enabled, same-site page entries in `llms.txt` default to the generated `.md` URLs so cold agents discover the cleaner fetch path first. Set `llmsTxt.preferMarkdownMirrors: false` if you want `llms.txt` to keep pointing at HTML routes instead.

For a site mounted at `https://example.com/docs/`, use that full URL as `site`. Keep page paths relative to the output directory. With mirrors enabled, `/` maps to `/docs/index.md` and `/guide/#start` maps to `/docs/guide.md#start`. The file on disk is `guide.md`. In Next.js, also set `basePath` to `/docs`.

If you own the final prerender step, use the [Node processor](./packages/core/README.md#process-a-static-directory) from `@agentmarkup/core/node` to process a directory in one pass. The main `@agentmarkup/core` entry contains the browser-safe generators and validators.

`@agentmarkup/vite` is best when Vite owns the final HTML files. Meta-frameworks that render or prerender final HTML after Vite's build phases may still benefit from `llms.txt` and `robots.txt`, but they usually need either `@agentmarkup/core` in the final output step or a dedicated adapter to guarantee JSON-LD reaches the deployed HTML.

`@agentmarkup/next` processes exported or prerendered HTML. Static exports get a `_headers` file. On a Next.js server, the adapter merges its rules with your own `headers()` and applies `basePath` once. For fully dynamic routes, use the re-exported `@agentmarkup/core` helpers in app code.

`@agentmarkup/nuxt` processes `.output/public` after Nitro prerenders pages and copies public assets. This preserves hand-written files from `public/` during `nuxt generate` and production builds with prerendered routes. Fully dynamic routes need the re-exported `@agentmarkup/core` helpers in app code.

`@agentmarkup/cli` runs the pipeline over an existing directory with `agentmarkup generate ./dist`. Run `agentmarkup check ./dist` after the build to validate the files without changing them. Add `--strict` to fail on warnings such as a missing configured JSON-LD type, a missing mirror or a mismatched crawler policy.

After deployment, run [`npx @agentmarkup/audit https://example.com/guide/ --score`](./packages/audit/README.md) to check a live page and score the site. Run it once per URL. A missing page (HTTP 404 or 410) fails the audit. Conflicting Content-Signal rules for the same user agent produce a warning.

## Current Features

- Vite, Astro, Next.js, and Nuxt adapters, plus a framework-agnostic CLI
- optional A2A Agent Card generation plus config and output validation
- `llms.txt` generation
- optional `llms-full.txt` generation
- optional `llmsTxt.whenToUse` guidance so agents learn when to reach for the site
- automatic `llms.txt` discovery-link injection
- JSON-LD injection
- existing JSON-LD validation
- markdown page generation, with `markdownPages.exclude` for pages that should not be mirrored
- markdown alternate-link and mirror-coverage validation
- schema presets for website and ecommerce basics
- AI crawler `robots.txt` management
- `Content-Signal` policy generation in `robots.txt` and the `_headers` header
- deterministic validation checks
- a deterministic 0-100 agent-readiness score from a published formula (`@agentmarkup/core/score`, `npx @agentmarkup/audit <url> --score`, and the website checker)
- reusable generation and validation helpers for custom prerender pipelines

## Local Development

```bash
pnpm install
pnpm lint
pnpm test
pnpm typecheck
pnpm build
pnpm -C website verify:seo
```

Package details live in [packages/vite/README.md](./packages/vite/README.md), [packages/astro/README.md](./packages/astro/README.md), [packages/next/README.md](./packages/next/README.md), [packages/cli/README.md](./packages/cli/README.md), [packages/nuxt/README.md](./packages/nuxt/README.md), [packages/audit/README.md](./packages/audit/README.md), and [packages/core/README.md](./packages/core/README.md).
Contribution guidelines live in [CONTRIBUTING.md](./CONTRIBUTING.md).

Website deploys are manual via `./deploy/website-deploy.sh`.

## Claude Code plugin

This repo is also a Claude Code marketplace. Install the plugin from it:

```text
/plugin marketplace add agentmarkup/agentmarkup
/plugin install agentmarkup@agentmarkup
```

Then, in the repo you want to set up, say what you want, for example "set up llms.txt and JSON-LD for this site". The skill is model-invoked, so there is no command to remember.

It works out which layer owns your final HTML, installs the matching package, patches the config, builds, and audits the result. Inspecting your repo is read-only; it asks for approval as a single plan before installing anything, writing config, running a build, or making an outbound audit request.

Plugin source lives in [plugins/agentmarkup](./plugins/agentmarkup).

## Public Agent Skill

This repo ships a public Agent Skills / skills.sh-compatible skill at `skills/agentmarkup`.

Use it to install AgentMarkup in another JavaScript web repo, configure it from user preferences, audit generated output, and implement fixes for `llms.txt`, `llms-full.txt`, JSON-LD, markdown mirrors, AI crawler rules, and headers.

Install with the skills CLI:

```bash
npx skills add agentmarkup/agentmarkup --skill agentmarkup
```

Preview with GitHub CLI:

```bash
gh skill preview agentmarkup/agentmarkup agentmarkup
```

Invoke it without installing:

```bash
npx skills use agentmarkup/agentmarkup --skill agentmarkup
```

After installing it, ask your coding agent to use `$agentmarkup` inside the target website repo.

Example prompts:

```text
Use $agentmarkup to install AgentMarkup in this repo, configure it for my public site, run an audit, and implement the fixes.
```

```text
Use $agentmarkup to add llms.txt, JSON-LD, markdown mirrors, AI crawler rules, and Content-Signal headers to this Vite/Astro/Next.js site.
```

```text
Use $agentmarkup to inspect this custom post-build pipeline, choose @agentmarkup/core if appropriate, and wire the generated assets into the final deploy output.
```

## Maintainer

Copyright (c) 2026 [Sebastian Cochinescu](https://www.cochinescu.com). MIT License.

Used in production on [Anima Felix](https://animafelix.com).
