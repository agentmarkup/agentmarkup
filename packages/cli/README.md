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

## Connector for coding agents (MCP)

`agentmarkup mcp` starts a local MCP server that gives a coding agent the check and two generators as tools it can call. It talks over stdin and stdout, so it works only for agents that run on the same machine as your files, such as Claude Code, Codex or Cursor. There is no hosted or remote version.

```bash
npx -y @agentmarkup/cli@0.10.0 mcp
```

You do not normally run this yourself: the agent's client starts it from the setup below. Started by hand in a terminal, it prints one line on stderr that says what it is, then waits for protocol messages on stdin. It exits with code `0` when stdin closes, and Ctrl+C stops it.

### Tools

| Tool | What it returns | Writes files |
|---|---|---|
| `check_site_files` | The findings of `check` without a config for one folder: one line per error or warning, then a status line such as `FAILED: 1 page(s), 3 error(s), 4 warning(s)`. | Never |
| `generate_llms_txt` | The text of an `llms.txt` built from `site`, `name`, an optional `description` and `sections` of links. | Never |
| `ai_crawler_robots_rules` | The text of a `robots.txt` with the given AI crawler rules in the managed block. Rules already in `existing_robots_txt` are kept. Crawler names are written as given. | Never |

The two generators return text and read no files. Saving that text is up to the agent, and `generate` is still the command that writes files. No tool makes a network request. Arguments a tool cannot use come back as a tool error with a one-line reason.

`check_site_files` lists at most 200 findings and counts the rest, with errors listed first when it has to cut. A finding longer than 500 characters is cut. A page finding ends with the page path in brackets, such as `(/guide)` for `guide/index.html`. Findings about `llms.txt` and `robots.txt` name the file in their text.

`generate_llms_txt` accepts 1 to 50 sections of up to 500 entries each. Every section and every entry needs a title, and `site` is a URL without a query or fragment.

`ai_crawler_robots_rules` returns a tool error instead of a file when a requested `disallow` would have no effect. That is the case when the file already has `Allow: /` for the same crawler outside the managed block, because an `Allow` wins over an equal `Disallow`. The error names the crawler. Remove or change that rule in `existing_robots_txt` and call the tool again. Without `existing_robots_txt` the file starts with `User-agent: *` and `Allow: /`, so a `disallow` for `*` needs a `robots.txt` of your own.

### What the server may read

- `check_site_files` takes one argument, `directory`: an absolute path, or a path relative to the root. The root is the folder given with `--root <dir>`. Without `--root` it is the working directory the server was started in.
- A folder outside the root is refused, also when a symbolic link inside the root points to it.
- The tool passes over linked folders and linked HTML files. It refuses the folder when `llms.txt`, `robots.txt` or the Markdown copy of a page is a symbolic link or lies behind one, wherever the link points. A folder with a non-empty `llms.txt` is also refused when a symbolic link in it leads outside the folder or to nothing. The refusal names the link.
- A refusal for a path outside the root says the same whether a folder, a file or nothing is at that path.
- One call is limited to 5,000 HTML files, to 8 MiB for one file it reads and 64 MiB for all of them together, and to a folder of 50,000 files and folders. A folder over a limit is refused, not checked in part, so point the tool at the build output folder and not at a project root.
- A check that runs longer than 20 seconds is stopped and refused.
- The server never loads an agentmarkup config. A config is a JavaScript file, and here the agent chooses the folder. So the tool runs the same check as `check <dir>` where there is no config: it validates only the files that are present. To compare the output against your config, run `agentmarkup check` in a terminal, or have the agent run it.

### Setup

Each snippet names an exact CLI version. `npx` runs that version from the project if the project already has it installed, and otherwise downloads it from the npm registry your npm is set up for. To run a copy that does not depend on the project folder, install it once with `npm install -g @agentmarkup/cli@0.10.0` and use the command `agentmarkup` with the argument `mcp` in place of `npx` and its arguments. `check_site_files` needs Node.js 20.6 or later.

**Claude Code.** For one project, put this in `.mcp.json` at the project root:

```json
{
  "mcpServers": {
    "agentmarkup": {
      "command": "npx",
      "args": ["-y", "@agentmarkup/cli@0.10.0", "mcp"]
    }
  }
}
```

Or let Claude Code write that file:

```bash
claude mcp add --scope project agentmarkup -- npx -y @agentmarkup/cli@0.10.0 mcp
```

Without `--scope project`, the server is added for you alone in the current project and no file in the project changes. The [agentmarkup plugin for Claude Code](https://github.com/agentmarkup/agentmarkup/tree/main/plugins/agentmarkup) bundles the same server, so with the plugin installed you can skip this step.

**Codex.**

```bash
codex mcp add agentmarkup -- npx -y @agentmarkup/cli@0.10.0 mcp
```

This adds the server to `config.toml` in your Codex home folder:

```toml
[mcp_servers.agentmarkup]
command = "npx"
args = ["-y", "@agentmarkup/cli@0.10.0", "mcp"]
```

**Cursor.** Put the same JSON as for Claude Code in `.cursor/mcp.json` in the project.

None of these snippets sets `--root`, so the root is the folder the client starts the server in. If a check of your project is refused as outside the root, add `--root` and the path of the project to the arguments, for example `"args": ["-y", "@agentmarkup/cli@0.10.0", "mcp", "--root", "/path/to/project"]`.

## Commands

| Command | What it does | Exit code |
|---|---|---|
| `generate [outDir]` | Injects discovery links + JSON-LD into HTML and writes `llms.txt`, `llms-full.txt`, markdown mirrors, `robots.txt`, `_headers`. | `0` |
| `generate [outDir] --dry-run` | Runs the full pass in memory and reports planned writes; mutates nothing. | `0` |
| `init [dir] --site <url>` | Writes `agentmarkup.config.mjs` in the working directory from the HTML in `dir` (default `.`). | `0`, or `1` if a config exists and `--force` is not set, `dir` is missing or has no HTML pages, or a file cannot be read or written. |
| `init [dir] --site <url> --agents-md` | Also adds the note for coding agents to `AGENTS.md` in the working directory. | As `init`, and `1` if `AGENTS.md` cannot be read or has a begin marker without an end marker. |
| `init [dir] --site <url> --dry-run` | Prints that config to stdout and writes nothing. | `0`, or `1` if `dir` is missing or has no HTML pages, or a file cannot be read. |
| `check [outDir]` | Reads the built files and reports validation findings without writing. | `1` on errors, or on warnings with `--strict`. Otherwise `0`. |
| `mcp [--root <dir>]` | Serves `check_site_files`, `generate_llms_txt` and `ai_crawler_robots_rules` to a coding agent as a local MCP server on stdin and stdout. Writes no files and loads no config. | `0` when stdin closes, or `1` if the root is not an existing directory. |

Run one command per output directory. Extra directories, unknown options and options that belong to another command (such as `generate --strict` or `check --dry-run`) exit with code `2` before the CLI loads your config or writes files. So do `init` without a valid `--site`, `check` with neither a config nor a directory, and `mcp` with a directory argument.

With a config, `check` warns about missing configured manifests, Agent Cards, JSON-LD types and Markdown mirrors, including pages outside the manifest. It also checks the configured crawler rules in `robots.txt` and the `Content-Signal` path and directives in `_headers`. An empty `llms.txt`, `llms-full.txt` or Agent Card fails validation even without `--strict`.

With `markdownPages` enabled, `generate` and `check` also warn about a page whose file name cannot be addressed as a URL path, such as one with `?` or `#`, about a page that has the same URL as another file, such as `docs.html` and `docs/index.html`, and about a page longer than 16 Mi characters that has no mirror. `check --strict` fails on these warnings. The [`@agentmarkup/core` guide](https://github.com/agentmarkup/agentmarkup/blob/main/packages/core/README.md#usage) lists the rules. Findings and error messages show control characters as visible text such as `\x1b`.

For a site mounted at `https://example.com/docs/`, set `site` to that URL and point the CLI at the directory containing the site's `index.html`. With mirrors enabled, `index.md` sits alongside it and the homepage advertises `/docs/index.md`. The check accepts the configured Content-Signal path or its mounted equivalent, such as `/docs/*` for a Next.js export.

For framework exports, run `agentmarkup check out --strict` (Next.js) or `agentmarkup check .output/public --strict` (Nuxt) with the same config used in the build. Both `generate` and `check` recognize root Next.js error files (`404.html`, `500.html`, `_not-found.html`) and Nuxt client fallbacks (`200.html`, `404.html`) by their framework markup. They still validate existing JSON-LD there, but skip content, schema coverage and mirror requirements. Nested paths, ordinary HTML and paths listed in `pages` keep the full checks.

A `.html` file that contains no HTML markup, such as a search engine's site verification file, is not a page. `generate` leaves it byte-identical, `check` reports nothing about it and does not count it, and `init` does not list it.

### Options

- `--config <path>` — path to an agentmarkup config (`.mjs` / `.js` / `.cjs`). Defaults to `agentmarkup.config.*` in the working directory.
- `--dry-run` — (generate) report planned writes without mutating files; (init) print the config without writing it.
- `--strict` — (check) treat warnings as failures.
- `--site <url>` - (init, required) absolute `http(s)` URL the site is published at.
- `--name <text>` - (init) site name.
- `--agents-md` - (init) also add a note for coding agents to `AGENTS.md`. With `--dry-run` nothing is written.
- `--force` - (init) overwrite an existing config. An older `agentmarkup.config.js` or `.cjs` is kept, and the new `.mjs` file takes precedence over it.
- `--root <dir>` - (mcp) the only folder the server may check. Defaults to the working directory.
- `-h, --help`, `-v, --version`.

### Output directory resolution

Explicit argument → config `outDir` → common build defaults (`dist`, `build`, `out`, `_site`). `public/` is **never** auto-guessed because it is a source asset directory in many frameworks; pass it explicitly if you really mean it.

## Coexistence

`llmsTxt.whenToUse` takes a short list of the concrete jobs your site is right for, rendered as a labelled bullet list in the free-form part of `llms.txt` before the first `##` section. It tells an agent when to reach for you, which a list of links does not. Be specific about the tasks, and say what the site is not for.

The build preserves curated `llms.txt` files, Markdown mirrors, crawler rules and page JSON-LD by default. Use `llmsTxt.replaceExisting` or `markdownPages.replaceExisting` to regenerate those files. Setting `jsonLd.replaceExistingTypes` adds configured schemas even when their types already exist, leaving the original scripts in place. Use `markdownPages.exclude` to skip pages such as a `404` page.

When `_headers` already has a rule block for the `Content-Signal` path (by default `/*`), the marked `Content-Signal` lines go inside that block, and nothing is added if the block sets `Content-Signal` itself. A file without such a block gets a marked block of its own.

## Programmatic API

```ts
import { processStaticOutput, loadConfig, resolveOutDir } from '@agentmarkup/cli';
```

If importing the config module fails, `loadConfig({ cwd })` rejects with an error that names the file. Inspect `error.cause` for the original exception.

All `@agentmarkup/core` helpers are re-exported as well.

## License

MIT — Sebastian Cochinescu and Anima Felix.
