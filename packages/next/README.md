# @agentmarkup/next

Build-time `llms.txt`, optional `llms-full.txt`, optional A2A Agent Cards, JSON-LD, markdown mirrors, AI crawler controls, headers, and validation for Next.js websites.

`@agentmarkup/next` is the Next.js adapter in the `agentmarkup` package family. It uses Next's config and build-adapter hooks for server deployments, and it post-processes final exported HTML when `output: 'export'` is enabled.

## Install

```bash
pnpm add -D @agentmarkup/next
```

## Usage

```ts
import type { NextConfig } from 'next';
import { withAgentmarkup } from '@agentmarkup/next';

const nextConfig: NextConfig = {
  output: 'export',
};

export default withAgentmarkup(
  {
    site: 'https://example.com',
    name: 'Example',
    description: 'Machine-readable metadata for a Next.js site.',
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
      CCBot: 'disallow',
    },
    validation: {
      warnOnMissingSchema: true,
    },
  },
  nextConfig
);
```

## What It Does

- Generates optional `/.well-known/agent-card.json` for existing A2A services
- Generates `/llms.txt` from config
- Generates optional `/llms-full.txt` with inlined same-site markdown content
- Adds a discovery link to emitted HTML pages when `llms.txt` is configured or already present
- Injects JSON-LD into emitted HTML pages
- Validates JSON-LD already present in emitted HTML
- Generates `.md` mirrors from the final exported or prerendered HTML output when a cleaner agent-facing fetch path is useful
- Configures `Content-Signal` and markdown-canonical headers for server deployments through `next.config` headers
- Generates `_headers` with `Content-Signal` and markdown-canonical `Link` headers for static export output
- Generates or patches `robots.txt` with AI crawler directives and the canonical `Content-Signal` policy
- Validates common schema and crawler mistakes at build time
- Warns when emitted HTML looks like a thin client-rendered shell
- Warns when markdown alternate links or `llms.txt` mirror coverage drift out of sync
- Re-exports `@agentmarkup/core` helpers for custom pipeline steps or dynamic-route integration

By default the build keeps an existing `llms.txt`, `llms-full.txt`, Markdown mirror or Agent Card, as well as matching crawler rules; set `llmsTxt.replaceExisting`, `llmsFullTxt.replaceExisting`, `markdownPages.replaceExisting` or `agentCard.replaceExisting` to regenerate the corresponding file. Static export keeps the copies you have in `public/`, while server mode writes these files into `public/`, so a later build also keeps what an earlier one generated: to refresh `llms-full.txt` after a page edit there, set both `markdownPages.replaceExisting` and `llmsFullTxt.replaceExisting`. The adapter skips schema types already present on a page, and setting `jsonLd.replaceExistingTypes` injects the configured schemas alongside the existing scripts, which can create duplicates.

Important: `@agentmarkup/next` is a final-output adapter. It works best where Next emits build-time HTML that can be patched or post-processed. If a route is fully dynamic SSR and Next does not emit an HTML file for it during build, use the re-exported `@agentmarkup/core` helpers directly inside your layout or page code for that route.

Markdown mirrors are optional. They are usually most useful for thin, noisy, or client-rendered HTML where the raw page is a weak fetch target for agents. Use `markdownPages.exclude` for pages that exist but are not content an agent should fetch: mirroring a `404` page publishes a `/404.md` that answers 200 with "not found" text and canonicalises to a URL that 404s. Excluded pages get no `.md` file, no `text/markdown` alternate link, no canonical `Link` header, no markdown URL in `llms.txt`, and no "missing mirror" warning. The generated `.md` files stay directly fetchable for agents, while their server headers or `_headers` entries point search engines back at the HTML page as canonical.

Some pages get a warning and no generated mirror: a file name that cannot be addressed as a URL path, such as one with `?` or `#`, and a page longer than 16 Mi characters. When two file names stand for the same URL, such as `a b.html` and `a%20b.html`, one keeps its mirror and the other gets a warning. A `.html` file that contains no HTML markup, such as a search engine's site verification file, is not treated as a page, and agentmarkup leaves it unchanged. The [`@agentmarkup/core` guide](https://github.com/agentmarkup/agentmarkup/blob/main/packages/core/README.md#usage) lists the rules.

`llmsTxt.whenToUse` takes a short list of the concrete jobs your site is right for, rendered as a labelled bullet list in the free-form part of `llms.txt` before the first `##` section. It tells an agent when to reach for you, which a list of links does not. Be specific about the tasks, and say what the site is not for.

When markdown mirrors are enabled, same-site page entries in `llms.txt` automatically point at the generated `.md` mirrors by default. Set `llmsTxt.preferMarkdownMirrors: false` if you want `llms.txt` to keep linking to HTML routes instead.

Enable `llmsFullTxt` when you want a richer companion file for agents that can consume more than the compact `llms.txt` manifest. The generated `llms-full.txt` keeps the same section structure but inlines same-site markdown mirror content when those mirrors exist.

Enable `agentCard` when you already run a real A2A-compatible agent service and want Next builds to publish its discovery file at `/.well-known/agent-card.json`. agentmarkup only emits and validates the static Agent Card. It does not implement the A2A runtime server or transport endpoints for you. When enabled, provide a `version`, at least one `supportedInterfaces` entry, and a non-empty description through either the top-level `description` or `agentCard.description`.

## Scope Notes

For a site served under `/docs`, set Next's `basePath` to `/docs` and the agentmarkup `site` to `https://example.com/docs/`. Use output-relative page paths such as `/guide`. Static export advertises `/docs/llms.txt` and, with mirrors enabled, `/docs/guide.md`. The default Content-Signal rule for this export applies to `/docs/*`.

On a Next server, the generated header rules already include the mount. The adapter sets `basePath: false` on those rules so Next applies the prefix only once. Your own `headers()` entries keep their original behavior. For example, `/docs/guide.md` returns a canonical `Link` to `https://example.com/docs/guide`.

The package entry re-exports core helpers such as `generateJsonLdTags` and the Next adapter types, including `NextAdapterLike`. For client-side code import browser-safe helpers directly from `@agentmarkup/core`.

- Static export gets the full file-emission flow: HTML patching, markdown mirrors, `llms.txt`, `llms-full.txt`, `robots.txt`, and `_headers`.
- When `_headers` already has a rule block for the `Content-Signal` path, the marked `Content-Signal` lines go inside that block, and nothing is added if the block sets `Content-Signal` itself.
- Server deployments still get generated root assets plus merged `headers()` rules for `Content-Signal` and markdown canonicals.
- On server deployments, generated root assets are written into your app's `public/` directory so Next can serve them. Keep that in mind if you are comparing builds with different configs or checking generated files into source control.
- JSON-LD, discovery-link, and markdown-alternate injection only apply where Next emits HTML files at build time. Fully dynamic server-rendered routes should use the re-exported `@agentmarkup/core` helpers directly inside their own layout or page code.
- If the adapter hook is misconfigured, for example because a serialized config cannot be decoded or a chained adapter import fails, `@agentmarkup/next` now emits an explicit warning instead of silently no-oping.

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
