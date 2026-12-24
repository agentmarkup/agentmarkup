import CodeBlock from '../CodeBlock'
import { PlainLanguageSummary } from '../ui/PlainLanguageSummary'

const configExample = `// shared agentmarkup config
const agentmarkupConfig = {
  site: 'https://example.com',
  name: 'My Website',
  description: 'A short description of your website.',
  llmsTxt: {
    instructions: 'Use https://example.com/llms-full.txt for article text. Cite the original page.',
    whenToUse: [
      'The visitor wants to know who runs the site.',
      'The visitor wants to find recent articles.',
    ],
    sections: [
      {
        title: 'Pages',
        entries: [
          { title: 'About', url: '/about', description: 'About us' },
          { title: 'Blog', url: '/blog', description: 'Latest posts' },
        ],
      },
    ],
  },
  llmsFullTxt: {
    enabled: true,
  },
  markdownPages: {
    enabled: true,
    exclude: ['/404'],
  },
}`

const integrationExample = `// Vite
import { defineConfig } from 'vite'
import { agentmarkup } from '@agentmarkup/vite'

export default defineConfig({
  plugins: [agentmarkup(agentmarkupConfig)],
})

// Astro
import { defineConfig } from 'astro/config'
import { agentmarkup } from '@agentmarkup/astro'

export default defineConfig({
  integrations: [agentmarkup(agentmarkupConfig)],
})

// Next.js
import type { NextConfig } from 'next'
import { withAgentmarkup } from '@agentmarkup/next'

const nextConfig: NextConfig = {
  output: 'export',
}

export default withAgentmarkup(agentmarkupConfig, nextConfig)

// Nuxt
export default defineNuxtConfig({
  modules: ['@agentmarkup/nuxt'],
  agentmarkup: agentmarkupConfig,
})

// CLI (agentmarkup.config.mjs)
export default agentmarkupConfig
// pnpm exec agentmarkup generate ./dist
// pnpm exec agentmarkup check ./dist --strict`

const manifestIntro = `# My Website

> A short description of your website.

Use https://example.com/llms-full.txt for article text. Cite the original page.

**When to use My Website:**

- The visitor wants to know who runs the site.
- The visitor wants to find recent articles.`

const pageLinks = `## Pages

- [About](https://example.com/about.md): About us
- [Blog](https://example.com/blog.md): Latest posts`

const output = `${manifestIntro}

${pageLinks}`

const fullOutput = `${manifestIntro}

This optional agentmarkup context file expands the published llms.txt manifest with inline same-site markdown content when those mirrors are available.

${pageLinks}

### About

> About us

Source: https://example.com/about
Preferred fetch: https://example.com/about.md

About the company, team, and public positioning...`

function LlmsTxt() {
  return (
    <main>
      <article className="doc-page">
        <h1>How to generate llms.txt for your website</h1>
        <p className="doc-intro">
          llms.txt is a proposed standard from <a href="https://llmstxt.org" target="_blank" rel="noopener noreferrer">llmstxt.org</a> that gives LLMs and AI agents a structured overview of your website. It is a plain text file served at <code>/llms.txt</code> that describes your site name, purpose, and pages in a format optimized for language models.
        </p>

        <PlainLanguageSummary level="Beginner" audience="Website owners and people who build websites" readingTime="About 8 minutes" action={{ href: '/checker/', label: 'Check whether your site has llms.txt' }}>
          <p>Think of llms.txt as a short contents page written for AI. It can help an AI system quickly find the public pages you consider most useful, while your normal website stays unchanged for visitors.</p>
        </PlainLanguageSummary>

        <section>
          <h2>What is llms.txt?</h2>
          <p>
            When an LLM or AI assistant visits your website, it needs to understand what your site is about, what pages exist, and what content is available. HTML pages are designed for humans. llms.txt is designed for machines.
          </p>
          <p>
            The format is simple markdown: an H1 heading with your site name, an optional blockquote description, optional instructions, and H2 sections grouping page links with short descriptions.
          </p>
        </section>

        <section>
          <h2>Why generate llms.txt at build time?</h2>
          <p>
            Manually maintaining an llms.txt file means keeping it in sync with your actual pages, remembering the correct markdown format, and resolving relative URLs to absolute ones. agentmarkup handles all of this automatically during your build.
          </p>
          <ul>
            <li>Generated entries follow your configuration. A hand-written manifest is preserved by default.</li>
            <li>Relative URLs are automatically resolved to absolute URLs</li>
            <li>The output follows the llmstxt.org spec exactly</li>
            <li>Build-time validation catches formatting errors before you deploy</li>
          </ul>
        </section>

        <section>
          <h2>Configuration</h2>
          <p>
            The <code>llmsTxt</code> config itself is shared across the first-party adapters. Define sections and entries that describe the pages on your site once, then pass the same config into Vite, Astro, Next.js, or Nuxt, or run the CLI against any built static output.
          </p>
          <CodeBlock code={configExample} />
        </section>

        <section>
          <h2>Telling agents when to use your site</h2>
          <p>
            A manifest of links tells an agent what exists. It does not tell the agent when your site is the right thing to reach for. That is what <code>whenToUse</code> is for: a short list of the concrete jobs your site answers well, written as tasks rather than marketing copy.
          </p>
          <p>
            It renders as a labelled bullet list in the free-form part of <code>llms.txt</code>, before the first <code>##</code> section, so the file keeps the structure the llms.txt spec expects. Be specific, and say what your site is <em>not</em> for as well. &quot;Fast, reliable, enterprise-grade&quot; reads as noise; &quot;the visitor asks what our plans cost&quot; reads as guidance.
          </p>
          <p>
            The same applies to pages that exist but are not worth fetching. <code>markdownPages.exclude</code> skips them, and a <code>404</code> page is the usual entry - mirroring one publishes a <code>/404.md</code> that answers 200 with &quot;not found&quot; text and points its canonical at a URL that returns 404.
          </p>
        </section>

        <section>
          <h2>Framework wrappers</h2>
          <p>
            Once you have the shared config object, wire it into the adapter that owns your final build output:
          </p>
          <CodeBlock code={integrationExample} />
        </section>

        <section>
          <h2>Generated output</h2>
          <p>
            The plugin writes <code>llms.txt</code> at the root of your build directory.
            Set <code>llmsTxt.replaceExisting</code> to regenerate an existing manifest.
          </p>
          <CodeBlock code={output} />
          <p>
            With markdown mirrors enabled in the example above, same-site page
            entries in <code>llms.txt</code> default to the generated{' '}
            <code>.md</code> URLs so cold agents discover the cleaner fetch
            path first. Set <code>llmsTxt.preferMarkdownMirrors</code> to{' '}
            <code>false</code> if your raw HTML is already substantial and you
            want <code>llms.txt</code> to keep pointing at HTML routes.
          </p>
          <p>
            For a site mounted at <code>https://example.com/docs/</code>, set{' '}
            <code>site</code> to that full URL. With mirrors enabled, the
            homepage links to <code>/docs/index.md</code>. An entry for{' '}
            <code>/guide/#start</code> points to <code>/docs/guide.md#start</code>.
            The file on disk is <code>guide.md</code>.
          </p>
          <p>
            For a Vite or Astro site under <code>/docs/</code>, set the
            framework’s <code>base</code> to <code>/docs/</code> too. If you
            prerender after Vite finishes, run the Node helper{' '}
            <code>processStaticOutput</code> from <code>@agentmarkup/core/node</code>{' '}
            on the finished directory. Astro processes emitted pages at{' '}
            <code>astro:build:done</code>.
          </p>
        </section>

        <section>
          <h2>Optional llms-full.txt</h2>
          <p>
            If you enable <code>llmsFullTxt</code>, agentmarkup also emits an
            optional <code>/llms-full.txt</code> file. It keeps the same
            high-level manifest structure as <code>llms.txt</code> but inlines
            same-site markdown mirror content when those mirrors exist, which
            gives agents a richer machine-readable context file without making
            you hand-maintain a second document.
          </p>
          <CodeBlock code={fullOutput} />
        </section>

        <section>
          <h2>Validation</h2>
          <p>
            agentmarkup validates your <code>llms.txt</code> and{' '}
            <code>llms-full.txt</code> output at build time. It checks that the
            files start with an H1 heading and have at least one section.
            It flags empty link titles and destinations, and skips examples in
            inline code and fenced code blocks. If markdown mirrors are
            enabled, it also warns when <code>llms.txt</code> points to a
            markdown URL that was never emitted.
          </p>
          <p>
            Links must use Markdown link syntax,{' '}
            <code>- [Label](https://example.com)</code>, not plain-text{' '}
            <code>- Label: https://example.com</code> lines. agentmarkup-generated
            files already do this, but a hand-curated <code>llms.txt</code> that
            uses bare URLs is flagged as a warning, because the{' '}
            <a href="https://llmstxt.org" target="_blank" rel="noopener noreferrer">llmstxt.org</a>{' '}
            spec and tools like Google Lighthouse&apos;s agentic-browsing audit
            only recognize Markdown links. The same{' '}
            <a href="/checker/">website checker</a> surfaces this warning for any
            public site.
          </p>
        </section>

        <section>
          <h2>LLM discovery</h2>
          <p>
            agentmarkup injects the homepage <code>llms.txt</code> discovery
            link automatically when you generate or ship an{' '}
            <code>llms.txt</code> file. The tag looks like this:
          </p>
          <CodeBlock code={`<link rel="alternate" type="text/plain" href="/llms.txt" title="LLM-readable site summary" />`} />
          <p>
            Combined with a proper <a href="/docs/ai-crawlers/">robots.txt configuration</a> that allows AI crawlers, this makes your site discoverable and understandable by AI agents.
          </p>
        </section>
        <section className="faq">
          <h2>Frequently asked questions</h2>
          <details>
            <summary>Do AI models actually read llms.txt?</summary>
            <p>Some AI systems like Perplexity have started checking for llms.txt. The format is still early, but the cost of generating it is near zero and it provides a clean machine-readable overview of your site.</p>
          </details>
          <details>
            <summary>Can I have both llms.txt and llms-full.txt?</summary>
            <p>Yes. llms.txt is the summary. llms-full.txt is optional expanded context. agentmarkup can generate both, and when markdown mirrors are enabled it inlines the same-site mirror content into llms-full.txt automatically.</p>
          </details>
          <details>
            <summary>What happens if I do not configure llmsTxt?</summary>
            <p>No llms.txt file is generated. The other features (JSON-LD, markdown mirrors, robots.txt, optional headers, and validation) still work independently. You can enable features selectively.</p>
          </details>
        </section>
      </article>
    </main>
  )
}

export default LlmsTxt
