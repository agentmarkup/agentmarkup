# Preference Capture

Ask only for preferences that cannot be discovered from the repo. Use these defaults when the user does not answer and the choice is low risk.

## Required Or High Impact

- `site`: Prefer a production URL from existing config, README, sitemap, canonical tags, deployment config, or package metadata. Ask if multiple plausible public URLs exist.
- `name`: Prefer the product/site name already used in metadata or README.
- `description`: Prefer an existing meta description, README summary, or homepage copy.
- AI crawler policy: Ask when intent is unknown. Default to no crawler rules rather than assuming allow or disallow for all bots.

## Common Defaults

- `llmsTxt`: Enable when the user wants AgentMarkup installed. Include a small first section of important same-site public pages.
- `llmsTxt.whenToUse`: Add a short list of concrete jobs the site is right for, and how an agent should call it. Write specific tasks, not marketing copy, and include what the site is NOT for. Skip it only when the user cannot say what their site is for.
- `llmsFullTxt`: Leave disabled unless the user wants a richer agent companion file or the site has useful markdown mirrors to inline.
- `markdownPages`: Enable when raw HTML is thin, noisy, or client-rendered. Treat as optional when HTML is already substantial.
- `markdownPages.exclude`: List pages that exist but are not agent-fetchable content. A `404` page is the standard entry: mirroring one publishes a URL that answers 200 with "not found" text. Add it whenever the build emits a `404.html`.
- `contentSignalHeaders`: Confirm search, AI input and training preferences independently. Search visibility alone does not imply consent to training. Keep existing preferences unless the user approves a change.
- `globalSchemas`: Use a `WebSite` with the actual publisher. Choose a custom `Person` for an individual or the `organization` preset for a company. Reuse an existing `@id` and include only verified public details.
- `pages`: Add page-level schemas only for pages whose content supports the schema, such as `article`, `faqPage`, `product`, or `offer`.
- `validation.warnOnMissingSchema`: Enable when the user wants the build to surface missing structured-data coverage.

## Replacing existing content

Ask before using any of these flags to regenerate curated files.

- `llmsTxt.replaceExisting`
- `llmsFullTxt.replaceExisting`
- `markdownPages.replaceExisting`
- `agentCard.replaceExisting`

The build updates marked `_headers` blocks and preserves unmanaged rules. `contentSignalHeaders.replaceExisting` has no effect on that behavior. Ask before enabling `jsonLd.replaceExistingTypes`. It adds configured schemas alongside existing scripts and can produce duplicate types.

## A2A Agent Card

Enable `agentCard` only when the site already runs a real A2A-compatible agent service. Required details include:

- `version`
- at least one `supportedInterfaces` entry with `url`, `protocolBinding`, and `protocolVersion`
- a non-empty description through top-level `description` or `agentCard.description`
