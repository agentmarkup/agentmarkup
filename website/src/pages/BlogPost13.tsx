import CodeBlock from '../CodeBlock'
import Byline from '../Byline'
import BlogFooter from '../BlogFooter'

const usageExample = `# Compare responses for a page you operate
npx @agentmarkup/audit https://example.com/guide/

# Include the site score in a JSON report
npx @agentmarkup/audit https://example.com/guide/ --score --json`

const reportExample = `✓ OpenAI gptbot can reach the page
✓ Anthropic claudebot can reach the page
✓ Content is present without JavaScript
⚠ llms.txt is missing
✓ robots.txt does not block the expected AI crawlers
✓ JSON-LD structured data present

9/10 checks passed`

function AuditGuide() {
  return (
    <main>
      <article className="doc-page blog-post">
        <Byline date="2026-07-02" readingTime="6 min read" slug="audit-ai-crawler-access" />
        <h1>See your website the way AI crawlers do</h1>
        <p className="doc-intro">
          When someone sends you a link to a page that looks fine in your browser,
          how can you tell what a crawler might receive?{' '}
          <code>@agentmarkup/audit</code> compares responses to the same URL
          using a browser user agent and five simulated crawler user agents.
        </p>

        <section>
          <h2>The blind spot</h2>
          <p>
            A page can look perfect in your browser and still be a poor citation
            target for AI. The homepage might be an empty JavaScript shell that
            only fills in after a framework hydrates, so a crawler that does not
            run JavaScript sees nothing. A CDN or WAF rule might treat a crawler
            user-agent differently than a browser. There might be no{' '}
            <code>llms.txt</code>, or a malformed one. The JSON-LD that powers
            rich results and AI summaries might be missing or broken. None of
            that is visible from a single browser fetch.
          </p>
        </section>

        <section>
          <h2>What the audit does</h2>
          <p>
            The command compares status codes and page content. It also checks
            the live <code>robots.txt</code>, Content-Signal, <code>llms.txt</code>,
            JSON-LD and whether the HTML is readable without JavaScript.
          </p>
          <CodeBlock code={usageExample} />
          <p>Here is an excerpt from an example text report.</p>
          <CodeBlock code={reportExample} />
          <p>
            The count shows how many audit checks passed. The optional{' '}
            <a href="/score/">site score</a> starts at the homepage and uses
            a separate set of checks. A 404 or 410 at the URL you requested
            fails the audit even if the homepage scores well.
          </p>
        </section>

        <section>
          <h2>Honest by design</h2>
          <p>
            Here is the part that makes the audit trustworthy rather than
            alarmist. It spoofs a crawler's <strong>user-agent</strong> from an
            ordinary IP, which is not what the real, verified bot does. So a{' '}
            <code>403</code> for a spoofed <code>GPTBot</code> user-agent is
            genuinely ambiguous: it could be a user-agent WAF rule that also
            blocks the real GPTBot, or it could be IP allowlisting where the
            verified GPTBot is let through just fine. The audit cannot tell those
            apart from a spoofed request, so it reports them as{' '}
            <strong>warnings with both explanations and the raw evidence</strong>,
            never as a bare "your site blocks AI" error.
          </p>
          <p>
            Error-level findings, the ones that fail CI, are reserved for things
            provable from the response itself: a <code>robots.txt</code> that
            literally disallows the crawler, an empty JavaScript shell, or invalid{' '}
            <code>llms.txt</code> / JSON-LD. That is why the exit code is safe to
            gate a build on.
          </p>
        </section>

        <section>
          <h2>Where it fits</h2>
          <p>
            The agentmarkup adapters and the{' '}
            <a href="https://www.npmjs.com/package/@agentmarkup/cli" target="_blank" rel="noopener noreferrer">CLI</a>{' '}
            <em>generate</em> machine-readable output at build time.{' '}
            <a href="https://www.npmjs.com/package/@agentmarkup/audit" target="_blank" rel="noopener noreferrer">@agentmarkup/audit</a>{' '}
            verifies the deployed page. The hosted{' '}
            <a href="/checker/">website checker</a> uses the same scoring
            formula and identifies itself on requests. Use the command line
            for crawler comparisons and CI.
          </p>
          <p>
            Read the <a href="/docs/audit/">audit guide</a> for the full check
            list, then use the <a href="/docs/llms-txt/">llms.txt</a>,{' '}
            <a href="/docs/json-ld/">JSON-LD</a>, and{' '}
            <a href="/docs/ai-crawlers/">AI crawlers</a> guides to fix whatever it
            surfaces.
          </p>
        </section>
      </article>
      <BlogFooter currentSlug="audit-ai-crawler-access" />
    </main>
  )
}

export default AuditGuide
