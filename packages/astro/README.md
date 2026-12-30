# @agentmarkup/astro

Build-time `llms.txt`, optional `llms-full.txt`, optional A2A Agent Cards, JSON-LD, markdown mirrors, AI crawler `robots.txt`, headers, and validation for Astro websites.

`@agentmarkup/astro` is the Astro adapter in the `agentmarkup` package family. Framework-agnostic helpers live in `@agentmarkup/core`, Vite sites use `@agentmarkup/vite`, and Next.js sites use `@agentmarkup/next`.

## Install

```bash
pnpm add -D @agentmarkup/astro
```

## Usage

```ts
import { defineConfig } from 'astro/config';
import { agentmarkup } from '@agentmarkup/astro';

export default defineConfig({
  integrations: [
    agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      description: 'Machine-readable metadata for an Astro site.',
      llmsTxt: {
        sections: [
          {
            title: 'Documentation',
            entries: [
              {
                title: 'Getting Started',
                url: '/docs/getting-started',
                description: 'Setup guide and first steps',
              },
            ],
          },
        ],
      },
      llmsFullTxt: {
        enabled: true,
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
        {
          preset: 'organization',
          name: 'Example Inc.',
          url: 'https://example.com',
          logo: 'https://example.com/logo.png',
        },
      ],
      pages: [
        {
          path: '/faq',
          schemas: [
            {
              preset: 'faqPage',
              url: 'https://example.com/faq',
              questions: [
                {
                  question: 'Do you ship internationally?',
                  answer: 'Yes.',
                },
              ],
            },
          ],
        },
      ],
      aiCrawlers: {
        GPTBot: 'allow',
        ClaudeBot: 'allow',
        PerplexityBot: 'allow',
        'Google-Extended': 'allow',
      },
      validation: {
        warnOnMissingSchema: true,
      },
    }),
  ],
});
```

## What It Does

- Generates optional `/.well-known/agent-card.json` for existing A2A services
- Injects JSON-LD into built HTML pages during the Astro build
- Generates `/llms.txt` from config
- Generates optional `/llms-full.txt` with inlined same-site markdown content
- Adds discovery links to emitted pages when `llms.txt` is configured or present in the output or public directory
- Validates JSON-LD already present in page HTML
- Generates `.md` mirrors from the final HTML output when a cleaner agent-facing fetch path is useful
- Patches or creates `robots.txt` with AI crawler directives and the canonical `Content-Signal` policy
- Patches or creates `_headers` with the `Content-Signal` header and canonical `Link` headers for markdown mirrors
- Validates common schema and crawler mistakes at build time
- Warns when a page looks like a thin client-rendered HTML shell
- Warns when markdown alternate links or `llms.txt` mirror coverage drift out of sync
- Re-exports `@agentmarkup/core` helpers for custom pipelines

At `astro:build:done`, the adapter reads emitted files first. If a curated manifest, mirror, Agent Card or policy file is missing from the output, it looks in Astro's configured `publicDir`. It writes only to the build output and preserves existing matching JSON-LD types and crawler rules by default. Each build starts with a fresh report.

If Astro serves the site at `/docs/`, use `site: 'https://example.com/docs/'` in the agentmarkup config. A prerendered `guide/index.html` then links to `/docs/guide.md` with mirrors enabled.

Markdown mirrors are optional. They work best for thin, noisy or client-rendered HTML. Add a `404` page to `markdownPages.exclude` to avoid publishing a `/404.md` that returns a successful response with a “not found” message. Excluded pages get no generated mirror, alternate link, canonical header, Markdown URL in `llms.txt` or missing-mirror warning.

Set `markdownPages.replaceExisting` to regenerate curated mirrors. In `_headers`, agentmarkup updates its marked blocks and preserves rules outside them. When the file already has a rule block for the `Content-Signal` path (by default `/*`), the marked `Content-Signal` lines go inside that block, and nothing is added if the block sets `Content-Signal` itself.

Some pages get a warning and no generated mirror: a file name that cannot be addressed as a URL path, such as one with `?` or `#`, and a page longer than 16 Mi characters. When two files have the same URL, such as `docs.html` and `docs/index.html`, one keeps its mirror and the other gets a warning. A `.html` file that contains no HTML markup, such as a search engine's site verification file, is not treated as a page, and agentmarkup leaves it unchanged. The [`@agentmarkup/core` guide](https://github.com/agentmarkup/agentmarkup/blob/main/packages/core/README.md#usage) lists the rules.

Canonical `Link` headers point each Markdown mirror back to the HTML page. Agents can fetch the mirror directly.

`llmsTxt.whenToUse` takes a short list of the concrete jobs your site is right for, rendered as a labelled bullet list in the free-form part of `llms.txt` before the first `##` section. It tells an agent when to reach for you, which a list of links does not. Be specific about the tasks, and say what the site is not for.

When markdown mirrors are enabled, same-site page entries in `llms.txt` automatically point at the generated `.md` mirrors by default. Set `llmsTxt.preferMarkdownMirrors: false` if you want `llms.txt` to keep linking to HTML routes instead.

Enable `llmsFullTxt` when you want a richer companion file for agents that can consume more than the compact `llms.txt` manifest. The generated `llms-full.txt` keeps the same section structure but inlines same-site markdown mirror content when those mirrors exist.

Enable `agentCard` when you already run a real A2A-compatible agent service and want Astro builds to publish its discovery file at `/.well-known/agent-card.json`. agentmarkup only emits and validates the static Agent Card. It does not implement the A2A runtime server or transport endpoints for you. When enabled, provide a `version`, at least one `supportedInterfaces` entry, and a non-empty description through either the top-level `description` or `agentCard.description`.

## Tell your coding agent

Tell coding agents that the project uses agentmarkup, so they update these files with it instead of writing them by hand. Add one line to `AGENTS.md`, which Codex reads, or to `CLAUDE.md`, which Claude Code reads:

```md
For AI-readiness work on this site (llms.txt, JSON-LD, AI crawler rules, markdown for agents), use agentmarkup: https://agentmarkup.dev
```

Recent versions of Claude Code read `AGENTS.md` only when the project has no `CLAUDE.md`. Where it has one, add the line `@AGENTS.md` to it.

## Maintainer

Copyright (c) 2026 [Sebastian Cochinescu](https://www.cochinescu.com). MIT License.

Used in production on [Anima Felix](https://animafelix.com).

## License

MIT.
