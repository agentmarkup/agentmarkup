# AgentMarkup plugin for Claude Code

Set up [AgentMarkup](https://agentmarkup.dev) in a JavaScript or TypeScript web repo: generate `llms.txt`, JSON-LD, markdown mirrors, AI-crawler `robots.txt` rules and Content-Signal headers at build time, then validate what the build actually produced.

The plugin works out which layer owns your final HTML and installs the matching package, rather than guessing from what is already in `package.json`.

| Your build | Package |
| --- | --- |
| Vite writes the deployed HTML | `@agentmarkup/vite` |
| Astro static build | `@agentmarkup/astro` |
| Next static export or prerendered pages | `@agentmarkup/next` |
| Nuxt prerender or `nuxt generate` | `@agentmarkup/nuxt` |
| Any other directory of built HTML | `@agentmarkup/cli` |
| A custom post-build script | `@agentmarkup/core` |

## Install

```text
/plugin marketplace add agentmarkup/agentmarkup
/plugin install agentmarkup@agentmarkup
```

Then, in the repo you want to set up, just say what you want, for example "set up llms.txt and JSON-LD for this site". The skill is model-invoked, so there is no command to remember.

## It asks before it changes anything

The skill inspects your repo read-only, without prompting. Everything else the skill does stops for approval first, as a single plan: the package to install, the files that would change, the commands to run, and the URL of any live audit. Approval covers that plan, not the rest of the session.

One thing runs without that plan: the connector described below. Claude Code starts it when the plugin is enabled.

After deployment, `npx @agentmarkup/audit https://example.com/guide/ --score` compares browser and simulated crawler responses to one page and scores the site root using the [published formula](https://agentmarkup.dev/score/). A missing requested page fails the audit even if the site scores 100/100. Only point it at a site you own or operate.

For a static build, `agentmarkup check ./dist` reads the emitted files without changing them. Add `--strict` to make warnings fail CI, including missing configured mirrors and JSON-LD types or mismatched crawler rules.

## Connector

In Claude Code, from version 0.4.0, the plugin also starts a local connector, an MCP server. The package for ChatGPT and Codex does not include the connector. When the plugin is enabled, Claude Code starts it with this command:

```text
npx -y @agentmarkup/cli@0.10.0 mcp
```

`npx` runs that exact version of `@agentmarkup/cli`: the copy installed in the project if there is one, otherwise a download from the npm registry your npm is set up for. The server runs on your machine and talks to Claude Code over stdio. It gives Claude three tools:

| Tool | What it returns |
| --- | --- |
| `check_site_files` | The findings of `agentmarkup check` run without a config, for a folder inside your project, as errors and warnings. |
| `generate_llms_txt` | The text of an `llms.txt` built from a site name and sections of links. |
| `ai_crawler_robots_rules` | The text of a `robots.txt` with the AI crawler rules added or updated, or a tool error that names the crawler when a requested `disallow` would have no effect next to an `Allow: /` outside the managed block. |

None of the tools writes a file or makes a network request, and the server never loads an agentmarkup config. `check_site_files` reads only the folder Claude Code was started in and the folders below it. It refuses a folder outside that one, a folder where `llms.txt`, `robots.txt` or the Markdown copy of a page is a symbolic link, a folder with a non-empty `llms.txt` and a symbolic link that leads out of it or to nothing, and a folder over its limits: 5,000 HTML files, 8 MiB for one file it reads, 64 MiB for all of them together, 50,000 files and folders. A check that runs longer than 20 seconds is stopped and refused. The CLI is still what generates files, inside the approved plan.

## What it will not do

- Invent a readiness score, letter grade, or percentage. Build-time validation is deterministic: a missing required field is an error, a missing recommended field is a warning, and that is the whole scale. The 0-100 agent-readiness score comes only from `@agentmarkup/audit --score` or the website checker, and is quoted, never estimated.
- Claim a site "blocks AI" because a crawler user agent got a 403. WAF and bot-management rules produce the same response, so that is reported as something to investigate.
- Replace curated files without approval. The build updates managed blocks in `robots.txt` and `_headers`, and skips existing JSON-LD types by default.
- Present markdown mirrors as mandatory. They help when HTML is thin, noisy, or client-rendered, and are optional when it is not.

## Requirements

A repo you can install packages into and build. On surfaces with no shell or checkout, such as a plain chat, the skill still helps you choose an adapter and drafts the config, but you run the install and build yourself.

The connector needs Node.js 20.6 or later with `npx`.

## Links

- [agentmarkup.dev](https://agentmarkup.dev)
- [github.com/agentmarkup/agentmarkup](https://github.com/agentmarkup/agentmarkup)

MIT licensed. Maintained by Sebastian Cochinescu and Anima Felix.
