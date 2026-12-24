# Deploy

Manual deployment only. Git pushes do not publish the website.

## Website Deploy (`website-deploy.sh`)

Runs from the repository root:
1. `pnpm install --frozen-lockfile`
2. `pnpm -C website build`
3. `CI=true pnpm exec wrangler whoami`
4. Compare the five shared security headers in `website/public/_headers` and `website/public/_worker.js`. Verify that `website/public/.well-known/security.txt` remains valid for at least 30 days.
5. `CI=true pnpm exec wrangler pages deploy website/dist --project-name=agentmarkup` for the default project.

Usage: `./deploy/website-deploy.sh [cloudflare-project-name]`

Requirements:
- `CLOUDFLARE_ACCOUNT_ID` must be set in the shell
- Prefer `CLOUDFLARE_API_TOKEN` for deploys; otherwise Wrangler must already be authenticated on the machine that runs the deploy
- The deploy uses the workspace-pinned Wrangler version, serves the response headers defined in `website/public/_headers`, and uploads the Pages worker in `website/public/_worker.js` alongside the static assets
- If you want checked URLs saved, create a Cloudflare D1 database, bind it to the Pages project as `CHECKS_DB`, and apply the schema in `deploy/cloudflare/checker-checks.sql`
- `website-deploy.sh` now runs Wrangler in non-interactive mode so missing auth fails fast instead of appearing to hang after the build output

Run `pnpm -C website verify:seo` against the candidate build before release. After deployment, verify the production commit and compare changed routes, their Markdown mirrors and the two manifests with the build. Check the HTML canonical and the mirror's HTTP `Link` header. Use `npx @agentmarkup/audit https://agentmarkup.dev/ --score` to verify the live site.
