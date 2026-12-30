# @agentmarkup/vite

Build-time `llms.txt`, optional `llms-full.txt`, optional A2A Agent Cards, JSON-LD, markdown mirrors, AI crawler controls, and validation for Vite websites.

`@agentmarkup/vite` is the Vite adapter in the `agentmarkup` package family. Framework-agnostic helpers live in `@agentmarkup/core`, Astro sites use `@agentmarkup/astro`, and Next.js sites use `@agentmarkup/next`.

## Install

```bash
pnpm add -D @agentmarkup/vite
```

## Usage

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
      description: 'Machine-readable metadata for an example site.',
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
    }),
  ],
});
```

## What It Does

- Generates optional `/.well-known/agent-card.json` for existing A2A services
- Generates `/llms.txt` from config
- Generates optional `/llms-full.txt` with inlined same-site markdown content
- Adds the `llms.txt` discovery link to HTML pages when a manifest is configured or available in the public directory
- Injects JSON-LD into built HTML pages
- Validates JSON-LD already present in page HTML
- Generates `.md` mirrors from the final HTML output when a cleaner agent-facing fetch path is useful
- Patches or creates `robots.txt` with AI crawler directives and the canonical `Content-Signal` policy
- Patches or creates `_headers` with the `Content-Signal` header and canonical `Link` headers for markdown mirrors
- Validates common schema and crawler mistakes at build time
- Warns when a page looks like a thin client-rendered HTML shell
- Warns when markdown alternate links or `llms.txt` mirror coverage drift out of sync
- Exposes the same generators and validators for custom prerender or post-build scripts

The build preserves curated `llms.txt` files and matching crawler rules by default. Set `llmsTxt.replaceExisting` to regenerate the manifest. The adapter skips schema types already present on a page. Setting `jsonLd.replaceExistingTypes` injects the configured schemas alongside the existing scripts, which can create duplicates.

Markdown mirrors are optional. They work best for thin, noisy or client-rendered HTML. Add a `404` page to `markdownPages.exclude` to avoid publishing a `/404.md` that returns a successful response with a “not found” message. Excluded pages get no generated mirror, alternate link, canonical header, Markdown URL in `llms.txt` or missing-mirror warning.

Set `markdownPages.replaceExisting` to regenerate curated mirrors. The Vite plugin writes one `_headers` file for Markdown canonicals and `Content-Signal`. It patches an asset supplied by an earlier plugin in place, falling back to `public/_headers` when the bundle has none. Rules outside the managed blocks are preserved. When the file already has a rule block for the `Content-Signal` path (by default `/*`), the marked `Content-Signal` lines go inside that block, and nothing is added if the block sets `Content-Signal` itself.

Some pages get a warning and no generated mirror: a file name that cannot be addressed as a URL path, such as one with `?` or `#`, and a page longer than 16 Mi characters. When two files have the same URL, such as `docs.html` and `docs/index.html`, one keeps its mirror and the other gets a warning. A `.html` file that contains no HTML markup, such as a search engine's site verification file, is not treated as a page, and agentmarkup leaves it unchanged. The [`@agentmarkup/core` guide](https://github.com/agentmarkup/agentmarkup/blob/main/packages/core/README.md#usage) lists the rules.

If your host serves `guide/index.html` only at `/docs/guide/`, set Vite's `base` to `/docs/` and agentmarkup's `site` to `https://example.com/docs/`. Add `<link rel="canonical" href="https://example.com/docs/guide/">` to the page so the Markdown source URL and canonical header keep the trailing slash. Use the same slash convention for HTML links in `llms.txt`, such as `/legal/` for an excluded page.

`llmsTxt.whenToUse` takes a short list of the concrete jobs your site is right for, rendered as a labelled bullet list in the free-form part of `llms.txt` before the first `##` section. It tells an agent when to reach for you, which a list of links does not. Be specific about the tasks, and say what the site is not for.

When markdown mirrors are enabled, same-site page entries in `llms.txt` automatically point at the generated `.md` mirrors by default. Set `llmsTxt.preferMarkdownMirrors: false` if you want `llms.txt` to keep linking to HTML routes instead.

Enable `llmsFullTxt` when you want a richer companion file for agents that can consume more than the compact `llms.txt` manifest. The generated `llms-full.txt` keeps the same section structure but inlines same-site markdown mirror content when those mirrors exist.

Enable `agentCard` when you already run a real A2A-compatible agent service and want this build to publish its discovery file at `/.well-known/agent-card.json`. agentmarkup only emits and validates the static Agent Card. It does not implement the A2A runtime server or transport endpoints for you. When enabled, provide a `version`, at least one `supportedInterfaces` entry, and a non-empty description through either the top-level `description` or `agentCard.description`.

If a later `writeBundle` hook replaces HTML, regenerate any affected mirrors there. Once the files are on disk, the adapter checks final HTML and mirror coverage and rebuilds a generated `llms-full.txt` from the final Markdown. It preserves a curated full manifest by default. With `build.write: false`, validation uses the in-memory bundle.

For a separate prerender step after Vite exits, use `@agentmarkup/core/node` in that final step or use the framework adapter that owns the HTML.

## Presets

- `webSite`
- `organization`
- `article`
- `faqPage`
- `product`
- `offer`

You can also pass custom schema objects with your own `@type`.

## Custom Pipelines

If your site already has a final prerender or post-build step, you can reuse the public helpers instead of maintaining a separate `llms.txt` or `robots.txt` implementation.

```ts
import {
  generateLlmsTxt,
  patchRobotsTxt,
  generateJsonLdTags,
  presetToJsonLd,
  validateLlmsTxt,
  validateRobotsTxt,
} from '@agentmarkup/vite';

const llms = generateLlmsTxt({
  site: 'https://example.com',
  name: 'Example',
  description: 'Machine-readable metadata for an example site.',
  llmsTxt: {
    sections: [
      {
        title: 'Public pages',
        entries: [{ title: 'Pricing', url: '/pricing', description: 'Plans and billing' }],
      },
    ],
  },
});

const existingRobotsTxt = 'User-agent: *\nAllow: /\n';
const robots = patchRobotsTxt(existingRobotsTxt, {
  GPTBot: 'allow',
  ClaudeBot: 'allow',
});

const jsonLd = generateJsonLdTags([
  presetToJsonLd({ preset: 'webSite', name: 'Example', url: 'https://example.com' }),
]);

const llmsIssues = validateLlmsTxt(llms ?? '');
const robotsIssues = validateRobotsTxt(robots, {
  GPTBot: 'allow',
  ClaudeBot: 'allow',
});
```

## Example Output

```text
  @agentmarkup/vite

  ✓ llms.txt generated (6 entries, 2 sections)
  ✓ llms-full.txt generated (6 inlined entries)
  ✓ JSON-LD injected into 1 page
  ✓ Markdown pages generated (6 files)
  ✓ _headers generated with markdown canonicals (6 files)
  ✓ robots.txt patched (5 AI crawlers configured)
  ✓ _headers generated with Content-Signal

  No issues found
```

See the example app in the GitHub repo at [`examples/vite-react`](https://github.com/agentmarkup/agentmarkup/tree/main/examples/vite-react).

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
