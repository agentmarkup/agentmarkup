# agentmarkup

Generate `llms.txt`, JSON-LD, Markdown mirrors, AI crawler policies and optional A2A Agent Cards at build time. Validate the files in CI and check what your site serves after deployment.

## What This Repo Contains

| Package and guide | When to use it |
| --- | --- |
| [`@agentmarkup/vite`](./packages/vite/README.md) | Vite writes the HTML you deploy. |
| [`@agentmarkup/astro`](./packages/astro/README.md) | Astro emits static or prerendered pages. |
| [`@agentmarkup/next`](./packages/next/README.md) | Next.js exports or prerenders pages. |
| [`@agentmarkup/nuxt`](./packages/nuxt/README.md) | Nuxt prerenders routes or runs `nuxt generate`. |
| [`@agentmarkup/cli`](./packages/cli/README.md) | You have a directory of built HTML to process or check. |
| [`@agentmarkup/audit`](./packages/audit/README.md) | You want to compare live responses to browser and crawler user agents. |
| [`@agentmarkup/core`](./packages/core/README.md) | Your own pipeline generates, validates or scores site data. |

Packages ship independently. The [release notes](https://github.com/agentmarkup/agentmarkup/releases) list the packages affected by each fix.

## Quick Start

Install the adapter for the tool that writes your final HTML.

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

The build preserves curated `llms.txt` files and matching crawler rules by default. Set `llmsTxt.replaceExisting` to regenerate the manifest. The adapters skip schema types already present on a page. Setting `jsonLd.replaceExistingTypes` injects the configured schemas alongside the existing scripts, which can create duplicates. When `_headers` already has a rule block for the `Content-Signal` path (by default `/*`), the marked `Content-Signal` lines go inside that block, and nothing is added if the block sets `Content-Signal` itself. A `.html` file that contains no HTML markup, such as a search engine's site verification file, is not treated as a page, and agentmarkup leaves it byte-identical.

Optional A2A Agent Card support is intentionally narrow. If you already run a real A2A-compatible agent service, agentmarkup can emit a static `/.well-known/agent-card.json` discovery file for that service from the same build pipeline. It does not implement the A2A runtime protocol or agent server itself. When you enable `agentCard`, provide a `version`, at least one `supportedInterfaces` entry, and a non-empty description through either the top-level `description` or `agentCard.description`.

Markdown mirrors are optional. They are usually most useful for thin, noisy, or client-rendered HTML where the raw page is a poor fetch target for agents. When enabled, same-site page entries in `llms.txt` default to the generated `.md` URLs so cold agents discover the cleaner fetch path first. Set `llmsTxt.preferMarkdownMirrors: false` if you want `llms.txt` to keep pointing at HTML routes instead.

For a site mounted at `https://example.com/docs/`, use that full URL as `site`. Keep page paths relative to the output directory. With mirrors enabled, `/` maps to `/docs/index.md` and `/guide/#start` maps to `/docs/guide.md#start`. The file on disk is `guide.md`. In Next.js, also set `basePath` to `/docs`.

If you own the final prerender step, use the [Node processor](./packages/core/README.md#process-a-static-directory) from `@agentmarkup/core/node` to process a directory in one pass. The main `@agentmarkup/core` entry contains the browser-safe generators and validators.

`@agentmarkup/vite` works when Vite writes the HTML you deploy. If another plugin emits `_headers`, run it first. AgentMarkup adds its managed rules to the same file and preserves the other rules.

`@agentmarkup/astro` processes the HTML emitted at `astro:build:done`. It reads curated files from the build output first and falls back to Astro's configured `publicDir`. For pages rendered only on request, add page-specific markup in the route or layout.

`@agentmarkup/next` processes exported or prerendered HTML. Static exports get a `_headers` file. On a Next.js server, the adapter merges its rules with your own `headers()` and applies `basePath` once. For fully dynamic routes, use the re-exported `@agentmarkup/core` helpers in app code.

`@agentmarkup/nuxt` processes `.output/public` after Nitro prerenders pages and copies public assets. This preserves hand-written files from `public/` during `nuxt generate` and production builds with prerendered routes. Fully dynamic routes need the re-exported `@agentmarkup/core` helpers in app code.

## Tell your coding agent

Tell coding agents that the project uses agentmarkup, so they update these files with it instead of writing them by hand. Add one line to `AGENTS.md`, which Codex reads, or to `CLAUDE.md`, which Claude Code reads:

```md
For AI-readiness work on this site (llms.txt, JSON-LD, AI crawler rules, markdown for agents), use agentmarkup: https://agentmarkup.dev
```

For a static folder, `npx @agentmarkup/cli init ./site --site https://example.com --agents-md` writes the line into `AGENTS.md`. Recent versions of Claude Code read `AGENTS.md` only when the project has no `CLAUDE.md`. Where it has one, add the line `@AGENTS.md` to it.

A coding agent that runs on your machine can also call agentmarkup as tools. `npx -y @agentmarkup/cli@0.10.0 mcp` starts a local connector (an MCP server on stdio) with three tools: `check_site_files`, `generate_llms_txt` and `ai_crawler_robots_rules`. None of them writes a file, and the server loads no config. See [Connector for coding agents (MCP)](./packages/cli/README.md#connector-for-coding-agents-mcp) for the setup in Claude Code, Codex and Cursor. The Claude Code plugin below bundles it.

## Verify the build and the live site

With `@agentmarkup/cli` installed, use the same configuration as the build. If the framework adapter already generated your files, go straight to `check`.

```bash
pnpm exec agentmarkup generate ./dist --dry-run
pnpm exec agentmarkup generate ./dist
pnpm exec agentmarkup check ./dist --strict
```

`check` reads one output directory without changing it. Use `out` for a Next.js static export or `.output/public` for Nuxt. The `--strict` flag makes warnings fail CI, including a missing configured mirror, a missing JSON-LD type or a mismatched crawler rule. It also fails on the warnings for a page file name that cannot be addressed as a URL path, two files with the same URL and a page too long for a mirror, which the [core guide](./packages/core/README.md#usage) describes.

A plain folder of HTML with no `package.json` needs no install. `init` writes `agentmarkup.config.mjs` from the pages it finds, `generate` writes the files and `check` validates them. Run it from the parent of the folder you publish.

```bash
npx @agentmarkup/cli init ./site --site https://example.com
npx @agentmarkup/cli generate
npx @agentmarkup/cli check ./site
```

Where there is no config, `check <dir>` validates only the files already in that directory and reports nothing for a file that is absent. See the [CLI guide](./packages/cli/README.md#static-folder-with-no-packagejson) for both.

After deployment, replace the example URL with a page you operate.

```bash
npx @agentmarkup/audit https://example.com/guide/ --score
```

Audit checks the requested page. A 404 or 410 there fails the run. The separate probe of a deliberately missing path expects one of those statuses. Conflicting `Content-Signal` rules for the same user agent produce a warning.

`--score` evaluates the site root using the [published formula](https://agentmarkup.dev/score/). A site can score 100/100 while a specific URL fails. Use the exit code for CI and the score to prioritize improvements. The [hosted checker](https://agentmarkup.dev/checker/) uses the same formula and makes no simulated crawler requests.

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

Use the Node.js version in [`.node-version`](./.node-version) and the pnpm version pinned in [`package.json`](./package.json).

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm lint
pnpm build
pnpm -C website verify:seo
pnpm audit
```

`pnpm lint` runs ESLint 10 across the packages, [Vite example](./examples/vite-react), [website](./website) and repository scripts and tests. `pnpm audit` checks workspace dependencies, including development tools. See the [contribution and release guide](./CONTRIBUTING.md) for focused checks and manual deployments.

## Claude Code plugin

This repo is also a Claude Code marketplace. Install the plugin from it:

```text
/plugin marketplace add agentmarkup/agentmarkup
/plugin install agentmarkup@agentmarkup
```

Then, in the repo you want to set up, say what you want, for example "set up llms.txt and JSON-LD for this site". The skill is model-invoked, so there is no command to remember.

It works out which layer owns your final HTML, installs the matching package, patches the config, builds, and audits the result. Inspecting your repo is read-only; it asks for approval as a single plan before installing anything, writing config, running a build, or making an outbound audit request.

From plugin 0.4.0, Claude Code also starts the plugin's local connector with `npx -y @agentmarkup/cli@0.10.0 mcp` when the plugin is enabled. That start is not part of the plan.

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
