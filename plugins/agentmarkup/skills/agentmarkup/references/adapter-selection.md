# Adapter Selection

Choose the package that can affect the final deployed output.

Install commands and smallest configs for every setup: https://agentmarkup.dev/docs/install/

## Vite

Use `@agentmarkup/vite` when Vite writes the final HTML files that are deployed.

Typical fit:

- plain Vite apps
- Vite static sites where `dist/*.html` is the deploy artifact
- Vite builds without a later prerender, SSR, worker rewrite, or framework output step

Do not rely on the Vite adapter for JSON-LD if another system creates or rewrites the final HTML after Vite finishes.

When another plugin emits `_headers`, run it before AgentMarkup. Verify that the final file keeps the earlier rules alongside the generated Markdown canonicals and Content-Signal policy.

## Astro

Use `@agentmarkup/astro` when Astro owns the built HTML in the final output directory.

Typical fit:

- Astro static builds
- Astro sites where the `astro:build:done` output is the deployed artifact

Check the emitted HTML for prerendered routes. For pages rendered only on request, add page-specific markup in the route or layout. Keep curated files in Astro's configured `publicDir`.

## Next.js

Use `@agentmarkup/next` when Next owns the final build output.

Typical fit:

- static export with `output: 'export'`
- prerendered pages where Next emits build-time HTML
- server deployments that can use merged `headers()` output for Content-Signal and markdown canonical headers

For fully dynamic SSR routes where Next does not emit build-time HTML, use the re-exported `@agentmarkup/core` helpers directly in the route, page, or layout that owns the response.

For a mount at `/docs`, set Next's `basePath` to `/docs` and AgentMarkup's `site` to `https://example.com/docs/`. Keep page paths relative to the output. Check that the deployed headers match `/docs/guide.md` with the mount applied once.

## Nuxt

Use `@agentmarkup/nuxt` when Nuxt prerenders the HTML that gets deployed.

Typical fit:

- `nuxt generate`
- routes configured with `prerender: true`
- any build where `.output/public` is the deploy artifact

The module waits for prerendering and the `nitro:build:public-assets` hook so it can preserve hand-written files from `public/`. Use the re-exported `@agentmarkup/core` helpers for fully dynamic SSR routes that never emit build-time HTML.

For a mount at `/docs/`, use Nuxt's `app.baseURL` and include the same path in `site`. Confirm that the host serves the generated headers. Node deployments may need equivalent server rules.

Config lives under an `agentmarkup` key in `nuxt.config.ts`, alongside `modules: ['@agentmarkup/nuxt']`. It is not a function call.

## CLI

Use `@agentmarkup/cli` when the site is already built and no first-party adapter fits.

Typical fit:

- Eleventy, Hugo, Jekyll, Gatsby, Docusaurus, plain static HTML
- any pipeline that ends with a directory of emitted HTML
- CI gating, via `agentmarkup check`

Run `agentmarkup generate <outDir>` after the site's own build if no adapter generated the files. The CLI uses the explicit directory first, then `outDir` in the config, then `dist`, `build`, `out` or `_site`. It never guesses `public/` because many frameworks use it for source assets.

For a Next.js export, validate with `agentmarkup check out --strict`. For Nuxt, use `agentmarkup check .output/public --strict`. Supply the adapter's options in the CLI config.

For a static folder with no `package.json`, run `npx @agentmarkup/cli init ./site --site <url>` from the parent folder, then `npx @agentmarkup/cli generate`, then `npx @agentmarkup/cli check ./site`. `init` writes a config with no imports, so nothing has to be installed.

Without a config, `agentmarkup check <dir>` validates only the files present. Use it for hand-written files and for output from other tools.

Config is a plain object exported from `agentmarkup.config.mjs` (or `.js` / `.cjs`) in the project root, or a path passed with `--config`.

## Audit

`@agentmarkup/audit` is not an integration point; it is a check against a live URL.

Use it after deploying, when hosting headers or edge rewrites might differ from local output. It compares responses to the requested URL with browser and simulated crawler user agents. Pass one URL per command. The optional `--score` check starts at the site root.

Two things to keep straight:

- `@agentmarkup/audit` is the tool that uses crawler user agents. The agentmarkup.dev website checker does not; it identifies itself honestly and reports what a plain fetch sees.
- A 403 to a spoofed crawler user agent is a warning, not proof that a site blocks AI. WAF and bot-management rules produce the same response.

Only run it against origins the user owns or operates.

## Core

Use `@agentmarkup/core` when a custom pipeline owns final output.

Use the browser-safe main entry for generators and validators. Import `processStaticOutput` from `@agentmarkup/core/node` to process a directory in Node.js. The `@agentmarkup/core/score` entry evaluates recorded evidence without fetching URLs.

Typical fit:

- custom prerender or post-build scripts
- frameworks that render final HTML after Vite or another bundler finishes
- server, edge, or worker steps that rewrite HTML
- projects that already curate `llms.txt`, `robots.txt`, or JSON-LD and only need shared generators or validators

## Anti-Patterns

- Do not choose an adapter based only on the package already installed; choose based on final-output ownership.
- Do not use markdown mirrors as a substitute for meaningful final HTML.
- Do not clobber curated metadata unless the user explicitly requests replacement.
- Do not enable A2A Agent Card output unless an actual A2A-compatible service exists.
