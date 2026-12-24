# Contributing

Thanks for contributing to `agentmarkup`.

## Development Setup

Use the Node.js version in `.node-version` and the pnpm version pinned in `package.json`.

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm lint
pnpm build
pnpm -C website verify:seo
pnpm audit
```

CI checks production and development dependencies. When updating build tools, check whether their versions still need the overrides in `pnpm-workspace.yaml`.

ESLint 10 [looks up configuration for each file](https://eslint.org/docs/latest/use/migrate-to-10.0.0). The [root config](./eslint.config.mjs) covers packages, the Vite example, scripts and tests. The [website config](./website/eslint.config.js) applies React rules to TypeScript and uses separate globals for Node scripts and the Pages worker. Set `tsconfigRootDir` to `import.meta.dirname` in both configs so one command can check files from both projects.

Run `pnpm -C website lint` for the site alone. To check changes across both configs from the repository root, use a command like `pnpm exec eslint packages/cli/src/config.ts website/src/pages/Studio.tsx`. Run `pnpm lint` for the full check before pushing.

The Astro suite builds a real page with an optimized SVG and checks the emitted HTML, Markdown and both manifests. Run it with `pnpm -C packages/astro test`. For a minimal Vite build, run `pnpm -C examples/vite-react build`. Its client-rendered shell intentionally triggers the thin HTML warning.

## Repo Layout

- `packages/core` contains the framework-agnostic engine. Keep its main entry browser-safe. The Node-only `@agentmarkup/core/node` entry provides `processStaticOutput` for Astro, Nuxt and the CLI.
- `packages/vite` contains the publishable `@agentmarkup/vite` adapter.
- `packages/astro` contains the publishable `@agentmarkup/astro` adapter.
- `packages/next` contains the publishable `@agentmarkup/next` adapter.
- `packages/nuxt` contains the publishable `@agentmarkup/nuxt` module for prerendered / `nuxt generate` output.
- `packages/cli` contains the publishable `@agentmarkup/cli`, a framework-agnostic command for any built static output.
- `packages/audit` contains the publishable `@agentmarkup/audit`, a CLI that fetches a live URL as a browser and as several AI crawler user agents and diffs the results.
- `website` is the dogfooding site and consumes `@agentmarkup/vite` through the workspace package boundary.
- `examples/vite-react` is the minimal consumer example.
- `skills/agentmarkup` is the public Agent Skills / skills.sh skill, and is the canonical copy.
- `plugins/agentmarkup` is the Claude Code plugin. Its skill is a copy of the canonical one, kept honest by `pnpm sync:plugin` and asserted by `pnpm test:plugin`. Edit `skills/agentmarkup/`, never the copy.
- `.claude-plugin/marketplace.json` makes this repo a Claude Code marketplace pointing at `plugins/agentmarkup`.

## Contribution Expectations

- Keep public docs limited to shipped behavior.
- Add or update tests for behavior changes.
- When changing public exports, test the compiled package as a consumer. The Next test script builds both entries before checking that every core export reaches the public entry.
- Test repeated generation with existing assets, and check that validation and dry runs leave the output unchanged.
- For CLI changes, run the packaged binaries outside the workspace. Compare generated files against `@agentmarkup/core/node` and verify invalid arguments exit with code `2` before writing or fetching. Use local fixtures for Audit regressions and keep live site checks out of the test suite.
- For Next.js and Nuxt adapter changes, test packed packages in a separate app. Exercise both static and server builds at the site root and under a base path. Check the served HTML, mirrors, manifests, crawler rules and headers. Include hand-written files in `public/` and a dynamic route in the server build.
- Run `agentmarkup check out --strict` for Next.js exports or `agentmarkup check .output/public --strict` for Nuxt. Use the same config as the adapter. Verify that removing a content page's mirror fails the check.
- Prefer build-time, deterministic behavior over runtime heuristics.
- Keep root workspace checks green before opening a commit or PR.
- Pull requests run the same clean install, test, typecheck, lint, build, SEO, and dependency-audit gates in GitHub Actions.

## Public vs Internal Docs

- Public documentation lives in the root and package READMEs, this file and the website guides. Update the relevant examples together when behavior changes.
- Internal planning and tool-specific workflow notes stay out of git.

## Publishing Packages

Packages have independent patch versions. Check what changed in each published artifact before choosing a version bump.

1. Run the workspace checks above. Inspect the packed files and install the candidate in a clean consumer project. Include the package README, license and built entry points.
2. Push the verified commit to `main` and check CI. Publish affected packages from their own directories, starting with Core if it changed. Check that the packed adapter and CLI manifests resolve the intended Core release.
3. Confirm each version and its integrity on npm. Repeat the affected build or CLI checks using the public packages, then tag the verified commit and publish the release notes.

If a change only affects repository tooling or tests and the public package files are identical, no npm release is needed. A website change can ship independently.

## Website Deployment

- The website deploy is manual only.
- Build and publish with `./deploy/website-deploy.sh [cloudflare-project-name]`.
- The deploy script runs `pnpm install --frozen-lockfile`, builds the workspace package plus website, and uploads `website/dist` to Cloudflare Pages with the workspace-pinned `wrangler` CLI.
- `CLOUDFLARE_ACCOUNT_ID` must be set in the shell before running the deploy script.
- Cloudflare Pages security headers live in `website/public/_headers`; keep them aligned with any inline scripts or third-party origins used by the site.
- Before uploading, the script checks Wrangler authentication, compares the worker's security headers with `_headers` and verifies that `security.txt` has at least 30 days left.
- Check the deployed HTML, Markdown mirrors, canonical headers and manifests against the build. For a live page check and the site score, run `npx @agentmarkup/audit https://agentmarkup.dev/ --score`.
