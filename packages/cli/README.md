# @agentmarkup/cli

Run [agentmarkup](https://agentmarkup.dev) on **any** built static site — no framework adapter required. Point it at a directory of emitted HTML and it generates `llms.txt`, markdown mirrors, JSON-LD, AI-crawler `robots.txt`, and `_headers`, then validates the result. Works for Eleventy, Gatsby, Hugo, Jekyll, Docusaurus, plain static HTML, and CI pipelines.

## Install

```bash
npm install -D @agentmarkup/cli
```

## Usage

```bash
# Inject + write machine-readable assets into a build output directory
agentmarkup generate ./dist

# Validate what is already on disk (CI gate) — exits non-zero on errors
agentmarkup check ./dist

# Fail CI on warnings too, including a missing configured mirror
agentmarkup check ./dist --strict

# Preview without writing anything
agentmarkup generate ./dist --dry-run
```

Add a config file in your project root:

```js
// agentmarkup.config.mjs
export default {
  site: 'https://example.com',
  name: 'Example',
  outDir: 'dist', // optional CLI-only default; or pass the dir as an argument
  llmsTxt: {
    sections: [
      { title: 'Docs', entries: [{ title: 'Home', url: 'https://example.com/' }] },
    ],
  },
  markdownPages: { enabled: true },
  aiCrawlers: { GPTBot: 'disallow' },
};
```

## Commands

| Command | What it does | Exit code |
|---|---|---|
| `generate [outDir]` | Injects discovery links + JSON-LD into HTML and writes `llms.txt`, `llms-full.txt`, markdown mirrors, `robots.txt`, `_headers`. | `0` |
| `generate [outDir] --dry-run` | Runs the full pass in memory and reports planned writes; mutates nothing. | `0` |
| `check [outDir]` | Reads the built files and reports validation findings without writing. | `1` on errors, or on warnings with `--strict`. Otherwise `0`. |

Run one command per output directory. Extra directories, `generate --strict` and `check --dry-run` exit with code `2` before the CLI loads your config or writes files.

`check` warns about missing configured manifests, Agent Cards, JSON-LD types and Markdown mirrors, including pages outside the manifest. It also checks the configured crawler rules in `robots.txt` and the `Content-Signal` path and directives in `_headers`. An empty `llms.txt`, `llms-full.txt` or Agent Card fails validation even without `--strict`.

For a site mounted at `https://example.com/docs/`, set `site` to that URL and point the CLI at the directory containing the site's `index.html`. With mirrors enabled, `index.md` sits alongside it and the homepage advertises `/docs/index.md`. The check accepts the configured Content-Signal path or its mounted equivalent, such as `/docs/*` for a Next.js export.

For framework exports, run `agentmarkup check out --strict` (Next.js) or `agentmarkup check .output/public --strict` (Nuxt) with the same config used in the build. Both `generate` and `check` recognize root Next.js error files (`404.html`, `500.html`, `_not-found.html`) and Nuxt client fallbacks (`200.html`, `404.html`) by their framework markup. They still validate existing JSON-LD there, but skip content, schema coverage and mirror requirements. Nested paths, ordinary HTML and paths listed in `pages` keep the full checks.

### Options

- `--config <path>` — path to an agentmarkup config (`.mjs` / `.js` / `.cjs`). Defaults to `agentmarkup.config.*` in the working directory.
- `--dry-run` — (generate) report planned writes without mutating files.
- `--strict` — (check) treat warnings as failures.
- `-h, --help`, `-v, --version`.

### Output directory resolution

Explicit argument → config `outDir` → common build defaults (`dist`, `build`, `out`, `_site`). `public/` is **never** auto-guessed because it is a source asset directory in many frameworks; pass it explicitly if you really mean it.

## Coexistence

`llmsTxt.whenToUse` takes a short list of the concrete jobs your site is right for, rendered as a labelled bullet list in the free-form part of `llms.txt` before the first `##` section. It tells an agent when to reach for you, which a list of links does not. Be specific about the tasks, and say what the site is not for.

The build preserves curated `llms.txt` files, Markdown mirrors, crawler rules and page JSON-LD by default. Use `llmsTxt.replaceExisting` or `markdownPages.replaceExisting` to regenerate those files. Setting `jsonLd.replaceExistingTypes` adds configured schemas even when their types already exist, leaving the original scripts in place. Use `markdownPages.exclude` to skip pages such as a `404` page.

## Programmatic API

```ts
import { processStaticOutput, loadConfig, resolveOutDir } from '@agentmarkup/cli';
```

If importing the config module fails, `loadConfig({ cwd })` rejects with an error that names the file. Inspect `error.cause` for the original exception.

All `@agentmarkup/core` helpers are re-exported as well.

## License

MIT — Sebastian Cochinescu and Anima Felix.
