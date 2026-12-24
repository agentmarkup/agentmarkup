import CodeBlock from '../CodeBlock'
import Byline from '../Byline'
import BlogFooter from '../BlogFooter'

const installExample = `pnpm add -D @agentmarkup/cli`

const configExample = `// agentmarkup.config.mjs
export default {
  site: 'https://example.com',
  name: 'Example',
  outDir: 'dist', // optional default; or pass the directory as an argument
  llmsTxt: {
    sections: [
      {
        title: 'Docs',
        entries: [
          { title: 'Home', url: 'https://example.com/', description: 'Start here' },
        ],
      },
    ],
  },
  markdownPages: { enabled: true },
  aiCrawlers: { GPTBot: 'disallow' },
}`

const usageExample = `# Preview the planned writes
pnpm exec agentmarkup generate ./dist --dry-run

# Apply the configuration to the built files
pnpm exec agentmarkup generate ./dist

# Read the result without making changes
pnpm exec agentmarkup check ./dist`

const ciExample = `# .github/workflows/ci.yml (excerpt)
- run: pnpm build
- run: pnpm exec agentmarkup generate ./dist
- run: pnpm exec agentmarkup check ./dist --strict`

function CliGuide() {
  return (
    <main>
      <article className="doc-page blog-post">
        <Byline date="2026-06-21" readingTime="6 min read" slug="agentmarkup-cli-any-static-site" />
        <h1>Run agentmarkup on any static site with the CLI</h1>
        <p className="doc-intro">
          Not every site uses a framework with a dedicated adapter. <code>@agentmarkup/cli</code> runs
          the same machine-readable pipeline over <strong>any</strong> built static output directory,
          and adds a CI <code>check</code> command that fails the build when machine-readability is
          broken.
        </p>

        <section>
          <h2>Why a CLI</h2>
          <p>
            The Vite, Astro, Next.js, and Nuxt adapters each hook a specific build. The CLI has zero
            framework coupling: point it at a directory of emitted HTML and it generates{' '}
            <code>llms.txt</code>, markdown mirrors, JSON-LD, AI-crawler <code>robots.txt</code>, and{' '}
            <code>_headers</code>, then validates the result. That makes it the right tool for Eleventy,
            Gatsby, Hugo, Jekyll, Docusaurus, plain static HTML, and any pipeline without a dedicated
            adapter.
          </p>
        </section>

        <section>
          <h2>Setup</h2>
          <p>Install the CLI:</p>
          <CodeBlock code={installExample} />
          <p>Add a config file in your project root:</p>
          <CodeBlock code={configExample} />
          <p>
            The config is the same <code>AgentMarkupConfig</code> the adapters use, plus an optional
            CLI-only <code>outDir</code> for path resolution.
          </p>
        </section>

        <section>
          <h2>Three modes</h2>
          <CodeBlock code={usageExample} />
          <ul>
            <li><strong><code>generate</code></strong> adds the configured links, JSON-LD and files to your build. Enable <code>llmsFullTxt</code> to include the full-text manifest.</li>
            <li><strong><code>generate --dry-run</code></strong> reports every planned write without touching any files.</li>
            <li><strong><code>check</code></strong> validates the files exactly as they are on disk and never writes. It exits non-zero on any error, and warns when a configured artifact is missing.</li>
          </ul>
          <p>
            Pass one output directory per run. Use <code>--dry-run</code> with{' '}
            <code>generate</code> and <code>--strict</code> with <code>check</code>.
            Mixing those flags or passing a second directory exits with code 2
            before loading the config.
          </p>
        </section>

        <section>
          <h2>A real CI gate</h2>
          <p>
            For a static site without an adapter, build the HTML, generate the
            configured files and check the result before deploying.
          </p>
          <CodeBlock code={ciExample} />
          <p>
            If an adapter already generated the files, skip <code>generate</code>.
            Load the same config and run <code>check</code> on the actual output
            directory. For Next.js static exports use <code>out</code>. For Nuxt
            use <code>.output/public</code>. The CLI recognizes framework fallback
            pages by their markup and skips mirror requirements for those pages.
          </p>
          <p>
            Use <code>--strict</code> to fail on warnings too. For example, if
            the build drops a configured JSON-LD type, omits a mirror for an
            unlisted page or changes a crawler rule, the check reports the
            mismatch and exits with code 1. Excluded pages need no mirror.
          </p>
        </section>

        <section>
          <h2>Coexistence by default</h2>
          <p>
            Existing curated <code>llms.txt</code>, existing <code>robots.txt</code> rules, and existing
            page JSON-LD are preserved by default; the CLI only fills gaps. Opt into replacement per
            feature in the config when you want the CLI to take over an output.
          </p>
          <p>
            One safety note worth knowing: the CLI never auto-guesses <code>public/</code> as an output
            directory, because it is a source asset directory in many frameworks. Pass it explicitly if
            you really mean it.
          </p>
        </section>

        <section>
          <h2>The bottom line</h2>
          <p>
            If your site emits static HTML,{' '}
            <a href="https://www.npmjs.com/package/@agentmarkup/cli" target="_blank" rel="noopener noreferrer">@agentmarkup/cli</a>{' '}
            gives you the full agentmarkup pipeline without an adapter, plus a CI gate to keep your
            machine-readable output honest over time.
          </p>
          <p>
            For more on the underlying pieces, read the{' '}
            <a href="/docs/llms-txt/">llms.txt guide</a>, the{' '}
            <a href="/docs/json-ld/">JSON-LD guide</a>, and the{' '}
            <a href="/docs/ai-crawlers/">AI crawlers guide</a>.
          </p>
        </section>
      </article>
      <BlogFooter currentSlug="agentmarkup-cli-any-static-site" />
    </main>
  )
}

export default CliGuide
