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

Inspecting your repo is read-only and happens without prompting. Everything else stops for approval first, as a single plan: the package to install, the files that would change, the commands to run, and the URL of any live audit. Approval covers that plan, not the rest of the session.

If you deploy and want to check the live site, `@agentmarkup/audit` fetches it under AI-crawler user agents and diffs against a normal browser request. Add `--score` (0.3.0 or later) for the deterministic 0-100 agent-readiness score, computed from a [published formula](https://agentmarkup.dev/score/); the plugin reports it as printed. Only point it at a site you own or operate.

For a static build, `agentmarkup check ./dist` reads the emitted files without changing them. Add `--strict` to make warnings fail CI, including missing configured mirrors and JSON-LD types or mismatched crawler rules.

## What it will not do

- Invent a readiness score, letter grade, or percentage. Build-time validation is deterministic: a missing required field is an error, a missing recommended field is a warning, and that is the whole scale. The 0-100 agent-readiness score comes only from `@agentmarkup/audit --score` or the website checker, and is quoted, never estimated.
- Claim a site "blocks AI" because a crawler user agent got a 403. WAF and bot-management rules produce the same response, so that is reported as something to investigate.
- Replace curated files without approval. The build updates managed blocks in `robots.txt` and `_headers`, and skips existing JSON-LD types by default.
- Present markdown mirrors as mandatory. They help when HTML is thin, noisy, or client-rendered, and are optional when it is not.

## Requirements

A repo you can install packages into and build. On surfaces with no shell or checkout, such as a plain chat, the skill still helps you choose an adapter and drafts the config, but you run the install and build yourself.

## Links

- [agentmarkup.dev](https://agentmarkup.dev)
- [github.com/agentmarkup/agentmarkup](https://github.com/agentmarkup/agentmarkup)

MIT licensed. Maintained by Sebastian Cochinescu and Anima Felix.
