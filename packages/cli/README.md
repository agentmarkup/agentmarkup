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

## Static folder with no package.json

Nothing has to be installed. From the parent of the folder you publish:

```bash
# Write agentmarkup.config.mjs from the HTML already in ./site
npx @agentmarkup/cli init ./site --site https://example.com

# Write llms.txt, Markdown mirrors and discovery links into ./site
npx @agentmarkup/cli generate

# Validate the result
npx @agentmarkup/cli check ./site
```

`init` lists every HTML page in `llmsTxt`, homepage first, with titles and descriptions taken from the pages. It leaves out error pages such as `404.html`. The site name comes from `--name`, then the homepage `og:site_name`, its `<title>`, and finally the hostname. JSON-LD and AI crawler rules are not guessed: the file has comments showing where to add them. The config is a plain object with no imports. Run `init` from the parent folder so the config is not uploaded with the site; it prints a warning when the two are the same.

### Check hand-written files

To validate files you wrote yourself, run `check` where there is no config:

```bash
npx @agentmarkup/cli check ./site
```

The directory argument is required here. The command never writes, and it validates only what is present:

- `llms.txt` structure, plus a warning for each relative link with no matching file. Links starting with `/` resolve from the checked directory. Absolute URLs are not checked, because the site address is unknown.
- `robots.txt` syntax: rules before any `User-agent` line, empty `User-agent` values and lines that are not `field: value` records.
- JSON-LD already in each page: invalid JSON and missing fields for the supported types.
- Pages and Markdown mirrors with very little content.

A missing file is not a finding. Add a config to have `check` compare the output against the setup you intended.

## Tell coding agents about the setup

Tell coding agents that the project uses agentmarkup, so they update these files with it instead of writing them by hand. `init` prints the line to add, and `--agents-md` writes it:

```bash
npx @agentmarkup/cli init ./site --site https://example.com --agents-md
```

This adds a short block to `AGENTS.md` in the working directory, between `<!-- BEGIN agentmarkup -->` and `<!-- END agentmarkup -->`:

```md
For AI-readiness work on this site (llms.txt, JSON-LD, AI crawler rules, markdown for agents), use agentmarkup: https://agentmarkup.dev
The setup is in the agentmarkup config. After changing pages, run `npx @agentmarkup/cli generate`, then `npx @agentmarkup/cli check`.
```

The file is created when it is missing. Text outside the markers is kept, a later run refreshes only the block, and a file that already has the first line is left unchanged. `init` reads `AGENTS.md` before it writes anything: if the file cannot be read, or has the begin marker without the end marker, it exits with code `1` and writes no config.

Codex reads `AGENTS.md`. Recent versions of Claude Code read it only when the project has no `CLAUDE.md`. Where there is one, `init` says so, and you add the line `@AGENTS.md` to `CLAUDE.md` yourself. `init` never edits `CLAUDE.md`.

## Commands

| Command | What it does | Exit code |
|---|---|---|
| `generate [outDir]` | Injects discovery links + JSON-LD into HTML and writes `llms.txt`, `llms-full.txt`, markdown mirrors, `robots.txt`, `_headers`. | `0` |
| `generate [outDir] --dry-run` | Runs the full pass in memory and reports planned writes; mutates nothing. | `0` |
| `init [dir] --site <url>` | Writes `agentmarkup.config.mjs` in the working directory from the HTML in `dir` (default `.`). | `0`, or `1` if a config exists and `--force` is not set, `dir` is missing or has no HTML pages, or a file cannot be read or written. |
| `init [dir] --site <url> --agents-md` | Also adds the note for coding agents to `AGENTS.md` in the working directory. | As `init`, and `1` if `AGENTS.md` cannot be read or has a begin marker without an end marker. |
| `init [dir] --site <url> --dry-run` | Prints that config to stdout and writes nothing. | `0`, or `1` if `dir` is missing or has no HTML pages, or a file cannot be read. |
| `check [outDir]` | Reads the built files and reports validation findings without writing. | `1` on errors, or on warnings with `--strict`. Otherwise `0`. |

Run one command per output directory. Extra directories, unknown options and options that belong to another command (such as `generate --strict` or `check --dry-run`) exit with code `2` before the CLI loads your config or writes files. So do `init` without a valid `--site` and `check` with neither a config nor a directory.

With a config, `check` warns about missing configured manifests, Agent Cards, JSON-LD types and Markdown mirrors, including pages outside the manifest. It also checks the configured crawler rules in `robots.txt` and the `Content-Signal` path and directives in `_headers`. An empty `llms.txt`, `llms-full.txt` or Agent Card fails validation even without `--strict`.

For a site mounted at `https://example.com/docs/`, set `site` to that URL and point the CLI at the directory containing the site's `index.html`. With mirrors enabled, `index.md` sits alongside it and the homepage advertises `/docs/index.md`. The check accepts the configured Content-Signal path or its mounted equivalent, such as `/docs/*` for a Next.js export.

For framework exports, run `agentmarkup check out --strict` (Next.js) or `agentmarkup check .output/public --strict` (Nuxt) with the same config used in the build. Both `generate` and `check` recognize root Next.js error files (`404.html`, `500.html`, `_not-found.html`) and Nuxt client fallbacks (`200.html`, `404.html`) by their framework markup. They still validate existing JSON-LD there, but skip content, schema coverage and mirror requirements. Nested paths, ordinary HTML and paths listed in `pages` keep the full checks.

### Options

- `--config <path>` — path to an agentmarkup config (`.mjs` / `.js` / `.cjs`). Defaults to `agentmarkup.config.*` in the working directory.
- `--dry-run` — (generate) report planned writes without mutating files; (init) print the config without writing it.
- `--strict` — (check) treat warnings as failures.
- `--site <url>` - (init, required) absolute `http(s)` URL the site is published at.
- `--name <text>` - (init) site name.
- `--agents-md` - (init) also add a note for coding agents to `AGENTS.md`. With `--dry-run` nothing is written.
- `--force` - (init) overwrite an existing config. An older `agentmarkup.config.js` or `.cjs` is kept, and the new `.mjs` file takes precedence over it.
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
