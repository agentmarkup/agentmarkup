import CodeBlock from '../CodeBlock'
import { ResponsiveTable } from '../ui/ResponsiveTable'
import { PlainLanguageSummary } from '../ui/PlainLanguageSummary'

const usageExample = `# Check a specific page
npx @agentmarkup/audit https://example.com/guide/

# Include the site score in a JSON report
npx @agentmarkup/audit https://example.com/guide/ --score --json

# Bare domains are normalized to https://
npx @agentmarkup/audit example.com --timeout 15000

# Raise the total time budget for a slow site
npx @agentmarkup/audit https://example.com --deadline 120000`

const ciExample = `# .github/workflows/ci.yml (excerpt)
- run: npx @agentmarkup/audit https://example.com`

const programmaticExample = `import { audit, renderText } from '@agentmarkup/audit'

const report = await audit('https://example.com', {
  fetchedAt: new Date().toISOString(),
  score: true,
})

console.log(report.summary.worst) // page and site findings
console.log(report.score?.score) // 0–100, or null if unavailable
process.stdout.write(renderText(report))`

function Audit() {
  return (
    <main>
      <article className="doc-page">
        <h1>Audit your site the way AI crawlers see it</h1>
        <p className="doc-intro">
          <code>@agentmarkup/audit</code> requests the same page with a browser
          user agent and five simulated crawler user agents. Compare the responses
          to spot missing content, a bot challenge or a hosting rule that changes
          what a client receives. Run it from your terminal or CI after deployment.
        </p>

        <PlainLanguageSummary level="Advanced" audience="People who build and maintain websites" readingTime="About 12 minutes" action={{ href: '/blog/website-checker/', label: 'Start with a plain-language overview' }}>
          <p>Use this command after deployment to check that a page is reachable and readable. Add <code>--score</code> to see the site assessment you get from the <a href="/checker/">website checker</a>.</p>
        </PlainLanguageSummary>

        <section>
          <h2>Usage</h2>
          <p>Pass one public HTTP or HTTPS URL per run. Use a page you own or have permission to test.</p>
          <CodeBlock code={usageExample} />
          <p>
            The page check keeps the path you supply. If <code>/guide/</code> returns
            a 404 or 410, the audit fails. A separate request to a deliberately
            missing path expects a 404 or 410. Returning the homepage with a 200
            there can hide broken links.
          </p>
          <p>
            <code>--score</code> starts a separate check at the site root. The{' '}
            <a href="/score/">published formula</a> uses the same checks as
            the hosted checker. Simulated crawler responses do not affect the
            score. A site can score 100/100 while the requested page returns a 404.
            If the result is provisional, check which requests failed and run it again.
          </p>
          <p>
            <code>--timeout &lt;ms&gt;</code> limits one resource, redirects
            included (default <code>10000</code>). <code>--deadline &lt;ms&gt;</code>{' '}
            is the total time budget for the page and resource requests of one
            run (default <code>60000</code>). When the budget runs out, the audit
            stops making requests and reports what it has. The text report says
            so and the JSON report has <code>"deadlineExceeded": true</code>. The
            separate <code>--score</code> check is not cut by{' '}
            <code>--deadline</code>: it has its own 25-second budget.
          </p>
        </section>

        <section>
          <h2>What it checks</h2>
          <ResponsiveTable label="Audit checks">
            <thead>
              <tr><th>Area</th><th>What it does</th></tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row"><strong>Crawler access</strong></th>
                <td>Compares responses to GPTBot, ClaudeBot, PerplexityBot, OAI-SearchBot and Google-Extended user-agent strings with the browser response. Reports challenges, rate limits, errors and substantial differences in content.</td>
              </tr>
              <tr>
                <th scope="row"><strong>JS dependence</strong></th>
                <td>Measures whether the raw, un-executed HTML actually contains content, or is an empty shell that only fills in after JavaScript runs.</td>
              </tr>
              <tr>
                <th scope="row"><strong>robots.txt</strong></th>
                <td>Checks access to <code>/</code> for each crawler, using the wildcard group when no named group matches. Warns if <code>Content-Signal</code> is missing or the same user agent receives conflicting values, such as <code>ai-train=yes</code> and <code>ai-train=no</code>.</td>
              </tr>
              <tr>
                <th scope="row"><strong>llms.txt</strong></th>
                <td>Checks that <code>/llms.txt</code> contains a valid manifest and looks for its discovery link in the requested page’s HTML.</td>
              </tr>
              <tr>
                <th scope="row"><strong>JSON-LD</strong></th>
                <td>Extracts the JSON-LD blocks and flags only unparseable or type-less ones; parseable structured data, including <code>@graph</code>, passes.</td>
              </tr>
              <tr>
                <th scope="row"><strong>Markdown mirror</strong></th>
                <td>Detects a fetchable markdown mirror or a <code>text/markdown</code> alternate link, the clean low-noise version agents prefer.</td>
              </tr>
              <tr>
                <th scope="row"><strong>Sitemap</strong></th>
                <td>Checks for <code>/sitemap.xml</code>, a <code>Sitemap:</code> directive in robots.txt, or common non-standard sitemap paths.</td>
              </tr>
              <tr>
                <th scope="row"><strong>Page metadata</strong></th>
                <td>Checks for a title, meta description, and canonical link that AI systems use to attribute the page.</td>
              </tr>
            </tbody>
          </ResponsiveTable>
        </section>

        <section>
          <h2>An honest note on "blocked" crawlers</h2>
          <p>
            The command sends a crawler’s <strong>user-agent</strong> from
            your own network. A <code>403</code> for a simulated{' '}
            <code>GPTBot</code> request has several possible explanations.
          </p>
          <ul>
            <li>A firewall rule may reject every request with that user agent.</li>
            <li>The site may allow only requests from verified crawler addresses.</li>
          </ul>
          <p>
            The audit reports a warning with the observed response. Check your
            hosting rules and verified crawler logs before changing access.
            A specific <code>robots.txt</code> rule that disallows the crawler
            at the root is a separate finding.
          </p>
        </section>

        <section>
          <h2>Use it as a CI gate</h2>
          <p>
            Run this step after deployment. The command exits with <code>0</code> for
            passes and warnings, <code>1</code> for errors, and <code>2</code> for
            invalid arguments such as multiple URLs. Adding <code>--score</code>{' '}
            leaves those exit codes unchanged. A run cut by{' '}
            <code>--deadline</code> has no exit code of its own, so a gate should
            also check <code>deadlineExceeded</code> in the <code>--json</code> report.
          </p>
          <CodeBlock code={ciExample} />
        </section>

        <section>
          <h2>Programmatic use</h2>
          <p>Pass <code>score: true</code> to include the site score alongside the audit findings.</p>
          <CodeBlock code={programmaticExample} />
          <p>
            The exported analyzers (<code>analyzeCrawlerAccess</code>,{' '}
            <code>analyzeRobots</code>, <code>analyzeJsDependence</code>,{' '}
            <code>analyzeMachineReadable</code>) and the guarded{' '}
            <code>safeFetch</code> are available for building custom pipelines.
          </p>
        </section>

        <section>
          <h2>How it relates to the rest of agentmarkup</h2>
          <p>
            The build-time adapters and the <a href="https://www.npmjs.com/package/@agentmarkup/cli" target="_blank" rel="noopener noreferrer">CLI</a>{' '}
            generate machine-readable output. Before deploying, run{' '}
            <code>agentmarkup check ./dist --strict</code> to catch missing
            files or policy changes. After deploying,{' '}
            <a href="https://www.npmjs.com/package/@agentmarkup/audit" target="_blank" rel="noopener noreferrer">@agentmarkup/audit</a>{' '}
            compares live responses. See the{' '}
            <a href="/docs/llms-txt/">llms.txt</a>,{' '}
            <a href="/docs/json-ld/">JSON-LD</a>, and{' '}
            <a href="/docs/ai-crawlers/">AI crawler</a> guides for common fixes.
          </p>
        </section>

        <section className="faq">
          <h2>Frequently asked questions</h2>
          <details>
            <summary>Does a 403 for GPTBot mean my site blocks AI?</summary>
            <p>Not necessarily. The audit spoofs the user-agent from a generic IP, so a 403 can be a user-agent WAF rule (which does block the real bot) or IP allowlisting (where the verified bot, from the vendor's published IP ranges, is fine). The audit reports this as a warning with both explanations, not as a definitive block.</p>
          </details>
          <details>
            <summary>Is it safe to point at any URL?</summary>
            <p>Requests go through a guarded fetch. Before every request, including each redirect hop, it refuses anything that is not http(s) on port 80 or 443, the names localhost, .localhost, .local, .internal and home.arpa, literal loopback, private, link-local, CGNAT, multicast, reserved and documentation addresses in IPv4 and in their IPv6 forms, and any hostname that the system resolver maps to one of those addresses or cannot resolve. Responses are size- and time-bounded. This is a check before the connection, not a pinned connection. The name is resolved again when the request is sent, so a DNS server that changes its answer between the two lookups (DNS rebinding) can still steer a request to a private address, and behind an HTTP proxy the proxy resolves the name. If you run the audit where private services are reachable and the URLs are untrusted, isolate it at the network level.</p>
          </details>
          <details>
            <summary>How is this different from the website checker?</summary>
            <p>The <a href="/checker/">checker</a> starts at the site root and identifies itself on requests. <code>@agentmarkup/audit</code> checks the URL you supply with browser and crawler user agents. Add <code>--score</code> to run the same site scoring checks from the command line.</p>
          </details>
        </section>
      </article>
    </main>
  )
}

export default Audit
