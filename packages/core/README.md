# @agentmarkup/core

Framework-agnostic `llms.txt`, optional `llms-full.txt`, optional A2A Agent Cards, JSON-LD, markdown mirror, AI crawler `robots.txt`, header, and validation primitives for machine-readable websites.

## Install

```bash
pnpm add -D @agentmarkup/core
```

## Usage

`@agentmarkup/core` is for adapter authors and for sites that already own a custom prerender or post-build pipeline.

The package family also includes dedicated adapters for Vite, Astro, Next.js, and Nuxt when those frameworks own enough of the final build output.

The helpers are coexistence-friendly: `patchRobotsTxt()` leaves matching manual crawler rules untouched, and adapters built on core can preserve curated `llms.txt` files or existing JSON-LD by default.

`llmsTxt.whenToUse` takes a list of short, concrete statements describing the jobs the site is right for. They are rendered as a labelled bullet list in the free-form details block of `llms.txt` and `llms-full.txt`, before the first `##` section, so agents reading the manifest learn when to reach for the site instead of guessing from marketing copy.

When `markdownPages.enabled` is on, `generateLlmsTxt()` prefers same-site markdown mirror URLs for page entries by default so agents discover the cleaner fetch path first. This is usually most useful when the raw HTML is thin or noisy. Set `llmsTxt.preferMarkdownMirrors: false` to keep HTML URLs in `llms.txt`.

Markdown mirrors render HTML tables as GFM pipe tables. A cell that spans several columns is followed by empty cells, and `rowspan` is not handled. A page longer than 16 Mi characters gets a warning and no generated mirror, so nothing links to one.

In mirror prose, page text gets a backslash before `[`, `]`, a backtick and `<`, and before an `&` that starts a character reference, so text that a page shows as an escaped tag stays text. A backslash is doubled unless a letter or digit follows it. Code is delimited, not escaped. Elements with `aria-hidden="true"` are left out with everything inside them. A link with a `javascript:`, `vbscript:` or `data:` target keeps its label and loses the target, and other link targets are percent-encoded where needed. A mirror that would start with a `---` line starts with `***` instead, so it is not read as front matter.

The `Source:` line of a generated mirror and the canonical `Link` header of a mirror use the first canonical link of the page that is an absolute http(s) URL with an ordinary host name and no credentials. Without one they use the page URL built from `site`. When `llms-full.txt` inlines a mirror, it removes at most the title, description and `Source:` line that the generator writes at the top and keeps the rest of the mirror in full.

`markdownPages.exclude` takes page paths that should not get a mirror, matched the same way as `pages[].path`. Use it for pages that exist but are not content an agent should fetch - a `404` page is the common case, since mirroring one publishes a URL that answers 200 with "not found" text and canonicalises to a URL that 404s. Excluded pages are skipped everywhere consistently: no `.md` file, no `text/markdown` alternate link, no canonical `Link` header, no markdown URL in `llms.txt`, and no "missing mirror" validation warning.

Three kinds of page file names are handled with a warning. A page with `?`, `#`, a backslash, a control character or a `.` or `..` segment in its file name, or a file name that ends in `.html.html` or is only `.html`, gets no mirror, because its path would be read as the path of another page. When two files have the same URL, such as `a b.html` and `a%20b.html` or `docs.html` and `docs/index.html`, only one gets a mirror: a lower-case `index.html` before `INDEX.html`, then the name without percent-escapes, then the shorter one. Percent-escapes are compared decoded, so `do%63s.html` has the URL of `docs.html` and `docs/%69ndex.html` that of `docs/index.html`. A page with `*` or `:` in its mirror path keeps the mirror but gets no canonical `Link` rule in `_headers`, where those characters are wildcards and placeholders. In a custom pipeline, `mirrorPathIssue`, `findMirrorOwners` and `isPageTooLong` make the same decisions, and `mirrorPathWarning`, `mirrorOwnerWarning` and `missingMirrorWarning` return the matching findings.

```ts
import {
  generateAgentCard,
  generateContentSignalHeaders,
  generateLlmsTxt,
  generateMarkdownCanonicalHeaders,
  generatePageMarkdown,
  generateJsonLdTags,
  patchRobotsTxt,
  presetToJsonLd,
  validateAgentCardConfig,
  validateAgentCardJson,
  validateExistingJsonLd,
  validateLlmsTxt,
  validateRobotsTxt,
} from '@agentmarkup/core';

const builtHtml = '<html><head><title>Pricing</title></head><body><main><h1>Pricing</h1><p>Plans and billing.</p></main></body></html>';

const llms = generateLlmsTxt({
  site: 'https://example.com',
  name: 'Example',
  description: 'Machine-readable metadata for an example site.',
  llmsTxt: {
    whenToUse: [
      'The user asks what an Example plan costs or which plan fits their use case.',
      'The user needs current billing terms rather than a cached third-party summary.',
    ],
    sections: [
      {
        title: 'Public pages',
        entries: [{ title: 'Pricing', url: '/pricing', description: 'Plans and billing' }],
      },
    ],
  },
});

const agentCard = generateAgentCard({
  site: 'https://example.com',
  name: 'Example',
  description: 'Machine-readable metadata for an example site.',
  agentCard: {
    version: '1.0.0',
    supportedInterfaces: [
      {
        url: 'https://agent.example.com/a2a/v1',
        protocolBinding: 'HTTP+JSON',
        protocolVersion: '1.0',
      },
    ],
    skills: [],
  },
});

const jsonLd = generateJsonLdTags([
  presetToJsonLd({ preset: 'webSite', name: 'Example', url: 'https://example.com' }),
]);

const existingRobotsTxt = 'User-agent: *\nAllow: /\n';
const robots = patchRobotsTxt(existingRobotsTxt, {
  GPTBot: 'allow',
  ClaudeBot: 'allow',
});

const markdown = generatePageMarkdown({
  html: builtHtml,
  pagePath: '/pricing/',
  siteUrl: 'https://example.com',
});

const headers = generateContentSignalHeaders({
  aiTrain: 'yes',
  search: 'yes',
  aiInput: 'yes',
});

const markdownCanonicalHeaders = generateMarkdownCanonicalHeaders([
  {
    markdownPath: '/pricing.md',
    canonicalUrl: 'https://example.com/pricing',
  },
]);

const llmsIssues = validateLlmsTxt(llms ?? '');
const robotsIssues = validateRobotsTxt(robots, {
  GPTBot: 'allow',
  ClaudeBot: 'allow',
});
const agentCardIssues = agentCard ? validateAgentCardJson(agentCard) : [];
const schemaIssues = validateExistingJsonLd(builtHtml, '/pricing/');
```

When `agentCard` is enabled, provide a `version`, at least one `supportedInterfaces` entry, and a non-empty description through either the top-level `description` or `agentCard.description`. Use `validateAgentCardConfig()` if you want to preflight that config before generation.

`generateMarkdownCanonicalHeaders`, `patchMarkdownCanonicalHeaders` and `patchHeadersFile` throw for a `markdownPath` that does not start with `/` or contains `*` or `:`, for a `canonicalUrl` that is not an absolute http(s) URL, and for a path or value that contains a control character.

`patchHeadersFile` writes the `Content-Signal` rule as a marked block of its own. When the file already has a rule block for the same path (by default `/*`), the marked lines go inside that block instead of into a second block with that path, and a file patched in the older form is converted on the next run. If that block sets a `Content-Signal` header itself, nothing is added: the site's own line stays, and `check` warns when it differs from the config.

## Process a static directory

Astro, Nuxt and the CLI share the Node-only processor. Import it from `@agentmarkup/core/node` in a build script.

```ts
import { processStaticOutput } from '@agentmarkup/core/node';

const result = await processStaticOutput(
  { site: 'https://example.com/docs/', name: 'Docs', markdownPages: { enabled: true } },
  { outDir: 'dist', mode: 'generate' }
);
```

Use `dry-run` to preview generation without writing. Both generation modes can read an optional `publicDir` for curated assets missing from `outDir`. The `check` mode inspects only the files in `outDir` and never writes. All three return `validationResults`, `errorCount` and `warningCount`. `printReport` shows control characters in their paths and messages as visible text such as `\x1b`. The results keep the raw text, so pass a field through `sanitizeForTerminal` before you print it yourself.

Two more helpers on the same entry work without a config. `checkStaticOutputWithoutConfig(outDir)` validates the machine-readable files already in a directory and returns the same result shape. It never writes, and an absent file is not a finding. `listStaticPages(outDir)` returns each page's `file`, `pagePath`, `title`, `description` and `siteName`, sorted by file, without framework fallback files.

```ts
import { checkStaticOutputWithoutConfig, listStaticPages } from '@agentmarkup/core/node';

const report = await checkStaticOutputWithoutConfig('site');
const pages = await listStaticPages('site');
```

The processor leaves [recognized Next.js and Nuxt fallback files](https://github.com/agentmarkup/agentmarkup/blob/main/packages/cli/README.md#commands) at the output root unchanged and still validates any existing JSON-LD. To apply normal page processing to a fallback, list its path in `pages`.

A `.html` file that contains no tag, comment or doctype, such as a search engine's site verification file, is not a page. The processor leaves it byte-identical, reports nothing about it and does not count it, and `listStaticPages` leaves it out. `isHtmlDocument(html)` on the main entry is the same test.

For the example above, a built `guide/index.html` produces `guide.md` and a public link to `/docs/guide.md`. For a custom pipeline, use `getSiteBasePath(site)` with `generateLlmsTxtDiscoveryLink(basePath)` and `generateMarkdownAlternateLink(pagePath, basePath)`. Use `buildAbsoluteMarkdownUrl(site, pagePath)` as the key in `generateLlmsFullTxt`'s `contentByUrl` map. Query strings and fragments stay on links and do not change the file lookup.

`patchRobotsTxt` fills gaps in hand-written crawler rules and refreshes the managed block. For a served file, `findBlockedCrawlers(text, crawlers, { includeManaged: true })` includes the rules inside that block. The default skips managed rules when looking for conflicts before a patch.

## What It Includes

- `llms.txt` generators and validators
- optional `llms-full.txt` generator
- optional A2A Agent Card generator plus config and JSON validators
- `llms.txt` discovery-link generation
- JSON-LD serialization and HTML injection helpers
- existing JSON-LD inspection and validation
- HTML thin-shell validation
- markdown page generation helpers for cleaner agent-facing fetch paths
- markdown alternate-link and mirror-coverage validation
- schema.org preset builders
- AI crawler `robots.txt` generation and patching
- `Content-Signal` policy generation and patching in `robots.txt` (canonical) and the `_headers` header
- canonical `Link` header generation for markdown mirrors
- deterministic schema and crawler validation
- a deterministic agent-readiness score (`@agentmarkup/core/score`)

## Agent-readiness score

`@agentmarkup/core/score` (also re-exported from the main entry) turns a recorded set of
fetches (`SiteEvidence`: homepage, sample page, `llms.txt`, `robots.txt`, sitemap, markdown
mirrors and a missing-path probe) into a 0-100 score with a letter grade. It is DOM-free
and transport-free: it never fetches anything, uses no LLM and no heuristics, and the same
code runs in the browser and in Node.

```ts
import { evaluateSiteChecks, scoreChecks, renderClientSummary } from '@agentmarkup/core/score';

const report = scoreChecks(evaluateSiteChecks(evidence));
report.score; // 0-100 or null when the homepage could not be reached
report.grade; // 'A+' | 'A' | 'B' | 'C' | 'D' | 'F'
report.topFixes; // ranked by estimated gain
console.log(renderClientSummary(report, { siteName: 'example.com' }));
```

Formula v1.0.0 (`POOLS`, `GRADE_BANDS`, `SCORE_FORMULA_VERSION`): required checks share an
80-point pool at even weight, recommended checks share 20, bonus signals add 0.25 each up
to +5 and never subtract. Checks that do not apply, could not be verified in time, or are
not measured in this version leave the denominator; a run with an unverified check is
`partial` and carries a pessimistic/optimistic range. The catalog (`SCORE_CATALOG`,
`SCORE_CATALOG_VERSION`) lists every check with its rule, tier and plain-language client
copy; scores compare only within one catalog and formula major version.

## Maintainer

Copyright (c) 2026 [Sebastian Cochinescu](https://www.cochinescu.com). MIT License.

Used in production on [Anima Felix](https://animafelix.com).

## License

MIT.
