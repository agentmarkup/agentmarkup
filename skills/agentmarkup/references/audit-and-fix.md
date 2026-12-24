# Audit And Fix Checklist

Run audits against the surface that matters: source config, built output, and deployed site when a public URL is available.

## Which Tool, And What It Is Allowed To Claim

Three different things audit, and they are not interchangeable:

| Tool | What it does | Uses crawler user agents? |
|---|---|---|
| `agentmarkup check <outDir>` (`@agentmarkup/cli`) | Reads built files without writing. Errors fail CI. Add `--strict` to fail on warnings too. | No, it is local |
| `npx @agentmarkup/audit <url>` | Compares responses for the requested page. Add `--score` for the separate 0–100 site score. | Yes |
| The agentmarkup.dev website checker | Fetches a public site, reports what a plain request sees and shows the same agent-readiness score | **No.** It identifies itself honestly |

Rules that hold for all three:

- Only run a live audit against an origin the user owns or operates, and only after they approved it.
- A 403 or a block against a spoofed crawler user agent is a **warning to investigate**, never proof that a site "blocks AI". WAF rules, bot management, and IP reputation produce the same response.
- Report deterministic pass / warn / error findings. Build-time validation has no score, grade, or percentage. The 0-100 agent-readiness score exists only as output of `@agentmarkup/audit --score` or the website checker: quote it when one of them printed it, and never estimate or invent one, which would misrepresent what the tool measured.
- For a live site, a missing mirror matters most when the paired HTML is thin. If the HTML is substantial, mirrors are optional. A failed or rate-limited fetch leaves the HTML quality unknown.
- With no config in the working directory, `agentmarkup check <dir>` validates only the files present: `llms.txt` structure and local links, `robots.txt` syntax, JSON-LD already in the pages, and thin pages or mirrors. A pass there does not mean a missing file was intended.
- For a local build, check the agreed configuration. The CLI warns about missing configured JSON-LD types and mirrors, including pages outside the manifest, and mismatched crawler or Content-Signal rules. Respect `markdownPages.exclude`. For sites mounted under a path, include the mount in `site` and use output-relative routes.
- Use one output directory or one live URL per invocation. Exit code 2 means invalid usage. Correct the command before reporting a site problem. Use `--dry-run` only with `generate` or `init` and `--strict` only with `check`.
- The audit checks the requested page. A 404 or 410 there is an error. The separate missing-path probe expects either status. Adding `--score` evaluates the site root and leaves the exit code unchanged.

## The agent-readiness score

`npx @agentmarkup/audit <url> --score` (0.3.0 or later) and the website checker compute one number from a published formula: required checks share 80 points, recommended checks share 20, bonus signals add up to 5 and never subtract. The catalog, the formula and every rule are at https://agentmarkup.dev/score/.

- Run it only against an origin the user owns or operates, inside the approved plan, like any other live audit.
- Report exactly what was printed: the number, the grade, the status line, the top fixes with their estimated gain, and the catalog and formula versions. Do not round, restate as a percentage, or compare with other sites.
- `provisional` means a check or a file could not be verified on that run. Report the printed range and re-run before drawing conclusions. `not available` means the homepage could not be scored at all; it is not a low score.
- A failed `reach.bot-detection` means the homepage answered a bot challenge (a firewall or bot-protection page). The fix is in the firewall or bot-protection settings, not in AgentMarkup config, and checks that need the homepage are left out until it is fixed.
- A top fix that AgentMarkup cannot make (canonical URL, form labels, document structure, hosting behavior) is reported as a site change, not attempted through config.

## Homepage HTML

Check:

- reachable HTML response
- meaningful raw body content, not only a thin client shell
- canonical URL
- meta description
- `<html lang>`
- meaningful H1
- `llms.txt` discovery link
- JSON-LD presence and validity

Fix with AgentMarkup when possible: discovery link, JSON-LD, markdown alternate links. Fix directly in the app when the issue is canonical URL, description, language, H1, noindex, or thin final HTML.

## Missing-path behavior (soft-404)

`agentmarkup check` cannot see this, because it reads files on disk. `@agentmarkup/audit` (0.2.5 or later) and the website checker request a path that should not exist and compare the answer with the homepage. To confirm by hand, request such a path and read the status code:

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://example.com/a-path-that-does-not-exist
```

- `404` or `410`: correct.
- `200`: a **soft-404**, and an error-level finding. Every path on the site appears to exist, so an agent probing for `/openapi.json`, `/api/docs` or `/about` concludes all of them are real. Confirm by comparing the body against the homepage: an SPA fallback returns the homepage shell.

Common cause on static hosts: the platform falls back to `index.html` when the build output has no `404.html`. On Cloudflare Pages, emitting a real `404.html` is sufficient - the assets binding then answers 404 on its own. Pair it with `markdownPages.exclude: ['/404']` so the 404 page does not get a markdown mirror, which would republish the same problem at `/404.md`.

Do not report this from a single failed fetch. A timeout or a WAF block is not a soft-404.

## `llms.txt`

Check:

- file exists when configured
- useful same-site coverage
- deterministic sections and valid entries
- links use Markdown syntax `- [Label](https://example.com)`, not plain-text `- Label: https://example.com` lines
- homepage discovery link points to it
- same-site entries prefer markdown mirrors when markdown generation is enabled
- external URLs and non-HTML file URLs remain unchanged

Fix by adjusting `llmsTxt.sections`, `llmsTxt.instructions`, or markdown mirror preference. Preserve an existing curated file unless replacement was explicitly approved. If a curated file uses bare-URL list lines, convert them to Markdown links in place (content-preserving) rather than regenerating; bare URLs are flagged by the build validator and the website checker because the llmstxt.org spec and Google Lighthouse only recognize Markdown links.

## `llms-full.txt`

Only audit when enabled.

Check:

- file exists
- same-site content is inlined from final markdown or final HTML strategy
- entries align with the chosen fetch path

Fix by enabling markdown mirrors where useful, correcting `llmsTxt.sections`, or disabling `llmsFullTxt` if the project does not need the richer companion file.

## JSON-LD

Check:

- valid `application/ld+json` blocks
- a `WebSite` with the actual publisher, such as a `Person` for an individual or an `Organization` for a company. Reuse an existing publisher identifier and never invent contact details to earn points.
- page-level schema matches actual content
- duplicate schema types are preserved unless replacement was requested

Fix with `globalSchemas`, `pages`, and presets. Use custom schema objects only when presets are insufficient.

## `robots.txt`

Check:

- explicit AI crawler directives where intended
- marker-managed AgentMarkup section remains intact and idempotent
- check the groups that name each crawler before applying the wildcard fallback
- compare the deployed policy with the built file. A CDN can add conflicting `Content-Signal` values for the same user agent. Confirm the intended policy before changing it. Separate user agents can have different policies.
- sitemap declaration is present and sane

Fix with `aiCrawlers` for AI bot rules. Fix sitemap generation outside AgentMarkup if the project lacks a sitemap.

## `_headers` And Hosting Headers

Check:

- `Content-Signal` exists when enabled
- canonical `Link` headers exist for markdown mirrors
- existing non-AgentMarkup rules are preserved
- deployed hosting actually serves the headers

Fix with `contentSignalHeaders` and markdown mirror settings when the adapter owns output headers. Fix hosting config directly if the platform ignores `_headers`.

## Markdown Mirrors

Recommend mirrors when raw HTML is thin, noisy, or client-rendered. Treat mirrors as optional when raw HTML is already useful.

Check:

- generated `.md` files are directly fetchable
- HTML pages advertise markdown alternates
- markdown mirrors have canonical headers back to HTML
- `llms.txt` entries point to mirrors when that preference is enabled

Do not claim markdown mirrors solve missing final HTML for search engines or users; they provide a cleaner agent fetch path.
