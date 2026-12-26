# @agentmarkup/audit

Audit any live URL the way AI crawlers actually see it.

Most SEO tools fetch a page once, as a browser, and grade the HTML. `@agentmarkup/audit` fetches the **same URL as GPTBot, ClaudeBot, PerplexityBot, OAI-SearchBot, and Google-Extended**, diffs each response against a normal browser, and reports where AI systems get a different - often worse - view than your human visitors. It also checks the machine-readable surface: `robots.txt` intent, Content-Signal, `llms.txt`, JSON-LD, and JavaScript-dependence.

It is deterministic (pass / warn / error) and CI-friendly. With `--score` it also prints the agentmarkup agent-readiness score: a deterministic 0-100 number from a published formula (catalog v1.1.0), where every point is traceable to a check you can see; no LLM, no heuristics, no off-site search.

## Usage

```bash
npx @agentmarkup/audit https://example.com
```

```bash
# JSON for CI / league tables
npx @agentmarkup/audit https://example.com --json

# custom timeout per resource
npx @agentmarkup/audit example.com --timeout 15000

# add the 0-100 agent-readiness score
npx @agentmarkup/audit https://example.com --score
```

| Option | What it does |
| --- | --- |
| `--json` | Output the full report as JSON (for CI / league tables) |
| `--score` | Add the deterministic 0-100 agent-readiness score ([published formula](https://agentmarkup.dev/score/)) |
| `--timeout <ms>` | Timeout for one resource, redirects included, in milliseconds (default `10000`) |
| `--deadline <ms>` | Total time budget for the page and resource requests in milliseconds (default `60000`) |
| `--version` | Print the version |
| `--help` | Show the help text |

Pass one public HTTP or HTTPS URL. Bare domains default to `https://`. The page audit checks the path you supply. The optional score starts at the site root.

The command exits with `0` for passes and warnings, `1` for any error-level finding, and `2` for usage errors. A page that could not be fetched is a warning, with two exceptions that are errors: a 404 or 410, and a host name that resolves to a non-public address. Invalid targets, extra URLs, unknown flags and invalid timeouts or deadlines stop the command before any requests.

When the `--deadline` budget runs out, the audit stops making requests and reports what it has. The text report says so, and `--json` adds `"deadlineExceeded": true`: findings that depend on the missing requests are not conclusive. The exit code still reflects error-level findings only, so a CI gate should also check that field. The `--score` pass has its own 25 s limit on top.

An HTTP 404 or 410 on the **requested page** is an error. The separate probe of a deliberately missing path expects a 404 or 410.

## What it checks

| Area | What it does |
| --- | --- |
| **Crawler access** | Fetches as each AI crawler user-agent and diffs against a browser control. Flags challenges, differential blocks, rate limits, origin errors, and when an *accessible* crawler gets materially less content than a browser (JS-gated or cloaked pages). |
| **JS dependence** | Measures whether the raw (un-executed) HTML actually contains content, or is an empty `#root`/`#app` shell that only fills in after JavaScript runs. |
| **robots.txt** | Checks the root rule for each expected crawler, including rules inside agentmarkup's managed block. Uses the wildcard group when the crawler has no matching group. Warns if Content-Signal is missing or the same user agent receives conflicting preferences. |
| **llms.txt** | Fetches `/llms.txt` (guarding against HTML soft-404s), validates it, and checks the homepage links it for discovery. |
| **JSON-LD** | Extracts JSON-LD and flags only unparseable or type-less blocks; parseable structured data (including `@graph`) passes. |
| **Markdown mirror** | Detects a fetchable markdown mirror or a `text/markdown` alternate link - the clean, low-noise version agents prefer. |
| **Sitemap** | Checks for `/sitemap.xml`, a `Sitemap:` directive in robots.txt, or common non-standard sitemap paths. |
| **Page metadata** | Checks for a title, meta description, and canonical link. |

The page checks read everything that was fetched, up to 5 MB per page.

A CDN and an origin can both add a wildcard `Content-Signal` policy. If one declares `ai-train=no` and the other declares `ai-train=yes`, the audit reports both values under `robots.content-signal-conflict`. Different policies for different user agents are allowed. The score checks for the presence of a policy independently of that warning.

## The agent-readiness score (`--score`)

`--score` runs a second, checker-shaped pass over the site (the same eight fetches the hosted checker at [agentmarkup.dev](https://agentmarkup.dev) makes: homepage, one sample page, their markdown mirrors, `llms.txt`, `robots.txt`, the sitemap and a not-found probe) and scores the recorded evidence with `@agentmarkup/core/score`. The report is the same one the website computes, from the same code:

- required checks share an 80-point pool at even weight, recommended checks share 20, bonus signals add 0.25 each up to +5 and never subtract;
- a check that does not apply to the site leaves the denominator; a check whose evidence could not be fetched in time is `unverified`, leaves the denominator, marks the reading provisional and is shown with a pessimistic/optimistic range instead of lowering the score;
- grades: A+ 95-100, A 86-94, B 70-85, C 48-69, D 28-47, F 0-27.

The score is computed from the checker-shaped pass only. The crawler user-agent probes above stay informational findings: a `403` for a spoofed user-agent is ambiguous (see below) and must never move a score. Methodology, the full check catalog and every divergence from other tools: [agentmarkup.dev/score/](https://agentmarkup.dev/score/).

The text report adds a score block (score, grade, tier totals, provisional range when applicable, top fixes with their estimated gain, catalog and formula versions); `--json` adds a `score` object (`ScoreReport`). The exit code is unchanged: it still reflects error-level findings only.

Politeness: the score pass keeps at most 4 requests in flight, waits at least 1 s between request starts to one hostname, stops after 25 s per site and 30 requests, and identifies itself as `agentmarkup-checker/<version> (+https://agentmarkup.dev; batch)`.

## An honest note on "blocked" crawlers

The robots check covers access to `/`. A rule for `/private/` alone does not block the homepage. When several groups name the same crawler, their rules apply together. On an equal match, the check prefers `Allow`, following [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309.html#section-2.2.2).

This tool spoofs a crawler's **user-agent** from an ordinary IP. That is exactly what a browser extension or a curious developer can do, and it is *not* what the real, verified bot does. So a `403` for a spoofed `GPTBot` user-agent is genuinely ambiguous:

- it can be a **user-agent WAF rule** - which also blocks the real GPTBot (a real problem), **or**
- it can be **IP allowlisting** - where the verified GPTBot, coming from OpenAI's published IP ranges, is let through just fine (no problem at all).

From a spoofed request we cannot tell these apart, so the audit reports them as **warnings with both explanations and the raw evidence**, never as a bare "your site blocks AI" error. Error-level findings are reserved for things that are provable from the response itself: a `robots.txt` that literally disallows the crawler, an empty JavaScript shell, or invalid `llms.txt` / JSON-LD.

## Programmatic use

```ts
import { audit, renderText } from '@agentmarkup/audit';

const report = await audit('https://example.com', {
  fetchedAt: new Date().toISOString(),
});
console.log(report.summary); // { pass, warn, error, checks, passed, worst }
process.stdout.write(renderText(report));
```

The exported analyzers (`analyzeCrawlerAccess`, `analyzeRobots`, `analyzeJsDependence`, `analyzeMachineReadable`) and `safeFetch`, the guarded fetch described under [Safety](#safety), are available for building custom pipelines.

For the score, `collectSiteEvidence(url, options)` records the checker-shaped `SiteEvidence` (bodies included) that `evaluateSiteChecks` and `scoreChecks` from `@agentmarkup/core/score` consume; `refetchUnverified` retries the resources that did not complete, and `stripEvidenceBodies` removes bodies before the evidence is written to disk:

```ts
import { collectSiteEvidence, refetchUnverified } from '@agentmarkup/audit';
import { evaluateSiteChecks, scoreChecks } from '@agentmarkup/core/score';

let evidence = await collectSiteEvidence('https://example.com');
if (evidence.fetchSummary.analysisStatus !== 'complete') {
  evidence = await refetchUnverified(evidence); // two retries, 20 s apart
}
const report = scoreChecks(evaluateSiteChecks(evidence));
console.log(report.score, report.grade, report.analysisStatus);
```

### Host names are always resolved

`audit`, `safeFetch`, `collectSiteEvidence`, `fetchResource`, `refetchUnverified` and `discoverAgencyClients` look up every host name before each request and refuse it when it does not resolve or resolves to a non-public address (see [Safety](#safety)). In `collectSiteEvidence`, `fetchResource`, `refetchUnverified` and `discoverAgencyClients` this also applies when you inject your own `fetchImpl`. To replay recorded pages or run offline, inject `resolveHost` as well:

```ts
const evidence = await collectSiteEvidence('https://example.com', {
  fetchImpl: replayFetch,
  resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
});
```

`resolveHost` receives the host name and returns every address it resolves to. Return real addresses when `fetchImpl` reaches the network: the check trusts what it is given.

### Behaviour changes

Since 0.4.0:

- `collectSiteEvidence`, `fetchResource`, `refetchUnverified` and `discoverAgencyClients` resolve host names even when you inject `fetchImpl`, and so does the `score` pass of `audit` with `collect.fetchImpl`. Code that replays recorded pages or runs offline must now inject `resolveHost` too, as shown above. Without it, no request is made and the resource has `status: 0` and the error `Host name could not be resolved.`
- A host name that resolves to a non-public address is refused. `audit` reports it as an error, so the command exits with `1`.

## Safety

Requests go through a guarded fetch. Before every request, including each redirect hop, it refuses anything that is not http(s) on port 80 or 443, the names `localhost`, `.localhost`, `.local`, `.internal` and `home.arpa`, literal loopback, private, link-local, CGNAT, multicast, reserved (including `192.0.0.0/24` and `198.18.0.0/15`) and documentation addresses in IPv4 and in their IPv6 forms, and any hostname that the system resolver maps to one of those addresses or cannot resolve. Responses are size- and time-bounded.

A staging host on a private address therefore cannot be audited from the command line. The same happens to every site when the local DNS resolver answers with reserved addresses, as VPN and proxy clients with "fake IP" DNS do (`198.18.0.0/15`). The report then says that the host resolves to a non-public address, and the exit code is `1`.

This is a check before the connection, not a pinned connection. The name is resolved again when the request is sent, so a DNS server that changes its answer between the two lookups (DNS rebinding) can still steer a request to a private address, and behind an HTTP proxy the proxy resolves the name. If you run the audit where private services are reachable and the URLs are untrusted, isolate it at the network level.

The text report shows control characters from the audited site as visible text (`\x1b`), so a page cannot recolour, rewrite or add report lines or send commands to your terminal. `--json` keeps the raw evidence: `JSON.stringify` escapes ESC and the other characters below U+0020, but leaves U+007F to U+009F, line separators and bidirectional controls as they are. If you print fields from the JSON yourself, pass them through the exported `sanitizeForTerminal` first.

## License

MIT © Sebastian Cochinescu and Anima Felix

Part of [agentmarkup](https://agentmarkup.dev) - build-time tooling to make websites machine-readable for LLMs and AI agents.
