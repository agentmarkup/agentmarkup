import CodeBlock from '../CodeBlock'
import { ResponsiveTable } from '../ui/ResponsiveTable'
import { PlainLanguageSummary } from '../ui/PlainLanguageSummary'
import { ContextualFaq } from '../ui/ContextualFaq'
import { installFaqs } from '../data/page-faqs'

const sharedConfig = `{
  site: 'https://example.com',
  name: 'Example',
  llmsTxt: {
    sections: [
      {
        title: 'Pages',
        entries: [{ title: 'Home', url: '/', description: 'What the site is about' }],
      },
    ],
  },
}`

const viteConfig = `// vite.config.ts
import { defineConfig } from 'vite'
import { agentmarkup } from '@agentmarkup/vite'

export default defineConfig({
  plugins: [
    agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      llmsTxt: {
        sections: [{ title: 'Pages', entries: [{ title: 'Home', url: '/' }] }],
      },
    }),
  ],
})`

const astroConfig = `// astro.config.mjs
import { defineConfig } from 'astro/config'
import { agentmarkup } from '@agentmarkup/astro'

export default defineConfig({
  integrations: [
    agentmarkup({
      site: 'https://example.com',
      name: 'Example',
      llmsTxt: {
        sections: [{ title: 'Pages', entries: [{ title: 'Home', url: '/' }] }],
      },
    }),
  ],
})`

const nextConfig = `// next.config.mjs
import { withAgentmarkup } from '@agentmarkup/next'

export default withAgentmarkup(
  {
    site: 'https://example.com',
    name: 'Example',
    llmsTxt: {
      sections: [{ title: 'Pages', entries: [{ title: 'Home', url: '/' }] }],
    },
  },
  { output: 'export' }
)`

const nuxtConfig = `// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@agentmarkup/nuxt'],
  agentmarkup: {
    site: 'https://example.com',
    name: 'Example',
    llmsTxt: {
      sections: [{ title: 'Pages', entries: [{ title: 'Home', url: '/' }] }],
    },
  },
})`

const cliConfig = `// agentmarkup.config.mjs
export default {
  site: 'https://example.com',
  name: 'Example',
  outDir: 'dist',
  llmsTxt: {
    sections: [{ title: 'Pages', entries: [{ title: 'Home', url: '/' }] }],
  },
}`

const cliCommands = `# After the site's own build
npx agentmarkup generate ./dist --dry-run
npx agentmarkup generate ./dist
npx agentmarkup check ./dist --strict`

const staticCommands = `# Write agentmarkup.config.mjs from the HTML already in ./site
npx @agentmarkup/cli init ./site --site https://example.com

# Write llms.txt, Markdown mirrors and discovery links into ./site
npx @agentmarkup/cli generate

# Validate the result
npx @agentmarkup/cli check ./site`

const agentNote = `For AI-readiness work on this site (llms.txt, JSON-LD, AI crawler rules, markdown for agents), use agentmarkup: https://agentmarkup.dev`

// The pinned version follows packages/cli/package.json. test/claude-plugin.test.mjs fails when it drifts.
const connectorConfig = `{
  "mcpServers": {
    "agentmarkup": {
      "command": "npx",
      "args": ["-y", "@agentmarkup/cli@0.10.0", "mcp"]
    }
  }
}`

const coreScript = `// scripts/agentmarkup.mjs
import { processStaticOutput } from '@agentmarkup/core/node'

const config = {
  site: 'https://example.com',
  name: 'Example',
  llmsTxt: {
    sections: [{ title: 'Pages', entries: [{ title: 'Home', url: '/' }] }],
  },
}

await processStaticOutput(config, { outDir: 'dist', mode: 'generate' })

const result = await processStaticOutput(config, { outDir: 'dist', mode: 'check' })
console.log(result.validationResults)
if (result.errorCount > 0) process.exitCode = 1`

function Install() {
  return (
    <main>
      <article className="doc-page">
        <h1>Install agentmarkup by framework</h1>
        <p className="doc-intro">
          Pick the package that owns your final HTML. Each section below has the
          install command, the smallest working config, where the files land and
          the command that verifies them.
        </p>

        <PlainLanguageSummary level="Intermediate" audience="Developers and coding agents" readingTime="About 6 minutes" action={{ href: '/checker/', label: 'Check a live site first' }}>
          <p>agentmarkup runs when your site is built and adds nothing to the browser bundle. If your site is a plain folder of HTML files, you can run it with <code>npx</code> and skip the install.</p>
        </PlainLanguageSummary>

        <section>
          <h2 id="choose">Choose your setup</h2>
          <ResponsiveTable label="Package and output directory by setup">
            <thead>
              <tr><th>Your site</th><th>Package</th><th>Output</th></tr>
            </thead>
            <tbody>
              <tr><th scope="row"><a href="#vite">Vite</a></th><td><code>@agentmarkup/vite</code></td><td><code>dist</code></td></tr>
              <tr><th scope="row"><a href="#astro">Astro</a></th><td><code>@agentmarkup/astro</code></td><td><code>dist</code></td></tr>
              <tr><th scope="row"><a href="#nextjs">Next.js</a></th><td><code>@agentmarkup/next</code></td><td><code>out</code> for a static export</td></tr>
              <tr><th scope="row"><a href="#nuxt">Nuxt</a></th><td><code>@agentmarkup/nuxt</code></td><td><code>.output/public</code></td></tr>
              <tr><th scope="row"><a href="#cli">Any other static build</a></th><td><code>@agentmarkup/cli</code></td><td>The directory you pass</td></tr>
              <tr><th scope="row"><a href="#static">Static folder, no package.json</a></th><td><code>@agentmarkup/cli</code> through <code>npx</code></td><td>The folder itself</td></tr>
              <tr><th scope="row"><a href="#core">Custom pipeline</a></th><td><code>@agentmarkup/core</code></td><td>Your script decides</td></tr>
            </tbody>
          </ResponsiveTable>
        </section>

        <section>
          <h2 id="config">The shared config</h2>
          <p>
            Every package takes the same options. Only <code>site</code> and{' '}
            <code>name</code> are required. <code>site</code> must be an absolute{' '}
            <code>http(s)</code> URL. This is enough to generate{' '}
            <code>llms.txt</code>:
          </p>
          <CodeBlock code={sharedConfig} />
          <p>
            Add <code>globalSchemas</code> and <code>pages</code> for{' '}
            <a href="/docs/json-ld/">JSON-LD</a>, <code>aiCrawlers</code> for{' '}
            <a href="/docs/ai-crawlers/">crawler rules</a>, and{' '}
            <code>markdownPages</code> for{' '}
            <a href="/blog/markdown-mirrors/">Markdown mirrors</a>. The{' '}
            <a href="/docs/llms-txt/">llms.txt guide</a> covers the manifest.
            Existing <code>llms.txt</code> files, crawler rules and JSON-LD types
            are preserved by default.
          </p>
          <p>
            The commands use npm. With pnpm, replace <code>npm install -D</code>{' '}
            with <code>pnpm add -D</code>.
          </p>
        </section>

        <section>
          <h2 id="vite">Vite</h2>
          <p>Use this when Vite writes the HTML you deploy.</p>
          <CodeBlock code="npm install -D @agentmarkup/vite" />
          <CodeBlock code={viteConfig} />
          <p>
            Keep your existing plugins and add <code>agentmarkup()</code> after
            them. Run your normal build. The files land in <code>dist</code>,
            or in <code>build.outDir</code> if you changed it. The package is
            ESM-only: if your <code>package.json</code> has no{' '}
            <code>"type": "module"</code>, name the file{' '}
            <code>vite.config.mts</code>. Then verify:
          </p>
          <CodeBlock code="npx @agentmarkup/cli check ./dist" />
        </section>

        <section>
          <h2 id="astro">Astro</h2>
          <CodeBlock code="npm install -D @agentmarkup/astro" />
          <CodeBlock code={astroConfig} />
          <p>
            Run <code>astro build</code>. The files land in <code>dist</code>.
            Pages rendered only on request have no built HTML to process, so add
            their markup in the route or layout. Then verify:
          </p>
          <CodeBlock code="npx @agentmarkup/cli check ./dist" />
        </section>

        <section>
          <h2 id="nextjs">Next.js</h2>
          <CodeBlock code="npm install -D @agentmarkup/next" />
          <CodeBlock code={nextConfig} />
          <p>
            Pass your existing Next.js config as the second argument. The package
            is ESM-only, so use <code>next.config.mjs</code> or{' '}
            <code>next.config.mts</code>. If a <code>next.config.ts</code> file
            fails with <code>No "exports" main defined</code>, rename it to{' '}
            <code>next.config.mts</code>.
          </p>
          <p>
            Run <code>next build</code>. With <code>output: 'export'</code>, the
            files land in <code>out</code>. Verify them:
          </p>
          <CodeBlock code="npx @agentmarkup/cli check ./out" />
          <p>
            For a server deployment, pass your config without{' '}
            <code>output: 'export'</code>.
            Generated root files such as <code>llms.txt</code> go into your
            app's <code>public</code> directory, and prerendered pages are
            processed during the build. After deploying, check a page you
            operate:
          </p>
          <CodeBlock code="npx @agentmarkup/audit https://example.com" />
          <p>
            <strong>Fully dynamic SSR routes are not patched.</strong> Next.js
            emits no HTML file for them at build time. Use the{' '}
            <a href="#core"><code>@agentmarkup/core</code></a> helpers in the
            layout or page code for those routes. The{' '}
            <a href="/blog/nextjs-llms-txt-json-ld/">Next.js guide</a> is the
            longer walkthrough.
          </p>
        </section>

        <section>
          <h2 id="nuxt">Nuxt</h2>
          <CodeBlock code="npm install -D @agentmarkup/nuxt" />
          <CodeBlock code={nuxtConfig} />
          <p>
            The module processes prerendered output: <code>nuxt generate</code>,
            or <code>nuxt build</code> with prerendered routes. The files land
            in <code>.output/public</code>. Then verify:
          </p>
          <CodeBlock code="npx @agentmarkup/cli check .output/public" />
          <p>
            Dynamic SSR routes with no built HTML are not patched. Use the{' '}
            <a href="#core"><code>@agentmarkup/core</code></a> helpers there. The{' '}
            <a href="/blog/nuxt-llms-txt-json-ld/">Nuxt guide</a> is the longer
            walkthrough.
          </p>
        </section>

        <section>
          <h2 id="cli">CLI for any built static output</h2>
          <p>
            Use the CLI for Eleventy, Hugo, Jekyll, Gatsby, Docusaurus or any
            other build that ends with a directory of HTML.
          </p>
          <CodeBlock code="npm install -D @agentmarkup/cli" />
          <CodeBlock code={cliConfig} />
          <CodeBlock code={cliCommands} />
          <p>
            <code>generate</code> writes into the directory you pass.{' '}
            <code>check</code> never writes. It exits with code 1 on errors, and{' '}
            <code>--strict</code> makes warnings fail too. The{' '}
            <a href="/blog/agentmarkup-cli-any-static-site/">CLI guide</a> is the
            longer walkthrough.
          </p>
        </section>

        <section>
          <h2 id="static">Static folder with no package.json</h2>
          <p>
            Nothing has to be installed. You need Node.js. Run these from the
            parent of the folder you publish, here <code>./site</code>:
          </p>
          <CodeBlock code={staticCommands} />
          <p>
            <code>init</code> writes a plain <code>agentmarkup.config.mjs</code>{' '}
            with no imports, listing your HTML pages with the titles and
            descriptions they already have. Review it before running{' '}
            <code>generate</code>. Add <code>--name</code> to set the site name,{' '}
            <code>--dry-run</code> to print the config without writing it, or{' '}
            <code>--force</code> to overwrite an existing one. The generated files
            land in <code>./site</code>. The config stays in the parent folder,
            so it is not uploaded with the site.
          </p>
          <h3 id="check">Check hand-written files without a config</h3>
          <p>
            If you wrote <code>llms.txt</code>, <code>robots.txt</code> or
            JSON-LD yourself, or another tool generated them, run{' '}
            <code>check</code> on its own:
          </p>
          <CodeBlock code="npx @agentmarkup/cli check ./site" />
          <p>
            With no config in the working directory, <code>check</code> validates
            only the files that are present, so a missing file is not a finding.
            With a config, it also compares the output against the setup you
            intended.
          </p>
        </section>

        <section>
          <h2 id="core">Core for custom pipelines</h2>
          <p>
            Use <code>@agentmarkup/core</code> when your own prerender or
            post-build script writes the final HTML.
          </p>
          <CodeBlock code="npm install -D @agentmarkup/core" />
          <CodeBlock code={coreScript} />
          <p>
            Run it with <code>node scripts/agentmarkup.mjs</code> after your
            build. The files land in the <code>outDir</code> you pass, and the
            second call verifies them. <code>@agentmarkup/core/node</code> is
            Node-only. The main <code>@agentmarkup/core</code> entry is
            browser-safe and exports the individual generators and validators,
            including <code>presetToJsonLd</code> and{' '}
            <code>generateJsonLdTags</code> for dynamic routes.
          </p>
        </section>

        <section>
          <h2 id="agents">Tell your coding agent</h2>
          <p>
            Tell coding agents that the project uses agentmarkup, so they update
            these files with it instead of writing them by hand. Add one line to{' '}
            <code>AGENTS.md</code>, which Codex reads, or to{' '}
            <code>CLAUDE.md</code>, which Claude Code reads:
          </p>
          <CodeBlock code={agentNote} />
          <p>
            For a static folder, <code>init</code> prints this line, and{' '}
            <code>init --agents-md</code> writes it into <code>AGENTS.md</code>{' '}
            in a marked block, keeping the text you already have there. Recent
            versions of Claude Code read <code>AGENTS.md</code> only when the
            project has no <code>CLAUDE.md</code>. Where it has one, add the line{' '}
            <code>@AGENTS.md</code> to it.
          </p>
        </section>

        <section>
          <h2 id="connector">Connector for coding agents</h2>
          <p>
            A coding agent that runs on your machine can call agentmarkup as
            tools. <code>agentmarkup mcp</code> starts a local MCP server with
            three of them: <code>check_site_files</code> checks a folder,{' '}
            <code>generate_llms_txt</code> returns the text of an{' '}
            <code>llms.txt</code>, and <code>ai_crawler_robots_rules</code>{' '}
            returns a <code>robots.txt</code> with AI crawler rules. None of
            them writes a file. The server never loads your config, so the
            check validates only the files that are present, and it reads only
            the folder it was started in or the one you pass with{' '}
            <code>--root</code>. It talks over stdin and stdout, so it works
            only for agents on the same machine as your files. The{' '}
            <a
              href="https://github.com/agentmarkup/agentmarkup/tree/main/packages/cli#connector-for-coding-agents-mcp"
              target="_blank"
              rel="noopener noreferrer"
            >
              CLI README
            </a>{' '}
            has the setup for Codex and Cursor. For Claude Code, put this in{' '}
            <code>.mcp.json</code> at the project root:
          </p>
          <CodeBlock code={connectorConfig} />
        </section>

        <section>
          <h2 id="after-deploy">After you deploy</h2>
          <p>
            Hosting rules can change what a client receives. Run{' '}
            <code>npx @agentmarkup/audit https://example.com</code> against a
            site you own or have permission to test, or use the{' '}
            <a href="/checker/">website checker</a>. The{' '}
            <a href="/docs/audit/">audit guide</a> explains the findings.
          </p>
        </section>

        <ContextualFaq items={installFaqs} />
      </article>
    </main>
  )
}

export default Install
